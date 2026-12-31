import { spawn, type ChildProcess } from 'node:child_process';

export interface LiveRtmpBridgeLogger {
  info?: (obj: Record<string, unknown>, msg?: string) => void;
  warn?: (obj: Record<string, unknown>, msg?: string) => void;
}

export interface LiveRtmpBridgeOptions {
  ffmpegPath?: string;
  idleTimeoutMs?: number;
  log?: LiveRtmpBridgeLogger;
  spawnImpl?: typeof spawn;
}

interface BridgeSession {
  roomId: string;
  safeUrl: string;
  mimeType: string;
  proc: ChildProcess;
  idleTimer: ReturnType<typeof setTimeout> | null;
  closing: boolean;
  recentStderr: string[];
}

/** 脱敏推流地址中的 auth_key，确保日志不泄露鉴权密钥 */
export function sanitizeRtmpUrl(rtmpUrl: string): string {
  return rtmpUrl.replace(/([?&]auth_key=)[^&\s]+/gi, '$1***');
}

/**
 * 按浏览器 MediaRecorder 编码格式生成 FFmpeg 转推阿里云 RTMP 参数：
 * - Chrome/Edge 原生录制的 H.264 WebM 直接 `-c:v copy`（几乎 0 CPU、1:1 保留电脑屏幕文字锐度），仅将 Opus 音频转 AAC；
 * - Firefox 等退回 VP8/VP9 时自动用 `libx264 -preset veryfast -tune zerolatency` 实时转码为高清晰度 H.264。
 */
export function buildRtmpBridgeFfmpegArgs(mimeType: string, rtmpPushUrl: string): string[] {
  const isH264 = /h264|avc1/i.test(mimeType);
  const videoArgs = isH264
    ? ['-c:v', 'copy']
    : [
        '-c:v', 'libx264',
        '-preset', 'veryfast',
        '-tune', 'zerolatency',
        '-pix_fmt', 'yuv420p',
        '-g', '60',
        '-b:v', '4000k',
        '-maxrate', '6000k',
        '-bufsize', '8000k',
      ];

  return [
    '-hide_banner',
    '-loglevel', 'warning',
    '-fflags', '+genpts',
    '-f', 'webm',
    '-i', 'pipe:0',
    '-map', '0:v:0',
    '-map', '0:a:0?',
    ...videoArgs,
    '-c:a', 'aac',
    '-b:a', '128k',
    '-ar', '44100',
    '-ac', '2',
    '-f', 'flv',
    '-flvflags', 'no_duration_filesize',
    rtmpPushUrl,
  ];
}

/**
 * 网页录屏开播台 → 阿里云视频直播 RTMP 单路桥接器：
 * - 每个直播间最多维护 1 个常驻 FFmpeg 子进程，只消耗 1 路入 + 1 路出带宽，观众侧全走阿里云 CDN；
 * - 带空闲看门狗（默认 60 秒无分片自动优雅收尾），防止讲师直接关网页或断网残留僵尸进程。
 */
export class LiveRtmpBridge {
  private readonly ffmpegPath: string;
  private readonly idleTimeoutMs: number;
  private readonly log?: LiveRtmpBridgeLogger;
  private readonly spawnImpl: typeof spawn;
  private readonly sessions = new Map<string, BridgeSession>();

  constructor(options: LiveRtmpBridgeOptions = {}) {
    this.ffmpegPath = (options.ffmpegPath ?? process.env.LIVE_FFMPEG_PATH ?? '').trim() || 'ffmpeg';
    this.idleTimeoutMs = Math.max(5_000, options.idleTimeoutMs ?? 60_000);
    this.log = options.log;
    this.spawnImpl = options.spawnImpl ?? spawn;
  }

  private resetIdleTimer(session: BridgeSession): void {
    if (session.idleTimer) clearTimeout(session.idleTimer);
    session.idleTimer = setTimeout(() => {
      if (this.sessions.get(session.roomId) === session) {
        this.log?.warn?.(
          { roomId: session.roomId, target: session.safeUrl },
          'live-rtmp-bridge idle timeout, closing ffmpeg',
        );
        this.stop(session.roomId);
      }
    }, this.idleTimeoutMs);
    session.idleTimer.unref?.();
  }

  start(roomId: string, rtmpPushUrl: string, mimeType: string, initChunk?: Buffer | null): boolean {
    if (!rtmpPushUrl.trim()) return false;
    this.stop(roomId);

    const safeUrl = sanitizeRtmpUrl(rtmpPushUrl);
    const args = buildRtmpBridgeFfmpegArgs(mimeType, rtmpPushUrl);

    let proc: ChildProcess;
    try {
      proc = this.spawnImpl(this.ffmpegPath, args, {
        stdio: ['pipe', 'ignore', 'pipe'],
      });
    } catch (err) {
      this.log?.warn?.(
        { roomId, target: safeUrl, err: err instanceof Error ? err.message : String(err) },
        'live-rtmp-bridge failed to spawn ffmpeg',
      );
      return false;
    }

    const session: BridgeSession = {
      roomId,
      safeUrl,
      mimeType,
      proc,
      idleTimer: null,
      closing: false,
      recentStderr: [],
    };
    this.sessions.set(roomId, session);
    this.resetIdleTimer(session);

    this.log?.info?.(
      { roomId, target: safeUrl, mimeType, pid: proc.pid },
      'live-rtmp-bridge started ffmpeg push',
    );

    proc.stdin?.on('error', () => {
      // 忽略下游提前断开时的 EPIPE，交由 close 事件统一清理
    });

    proc.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8').trim();
      if (!text) return;
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        session.recentStderr.push(sanitizeRtmpUrl(line.trim()));
        if (session.recentStderr.length > 10) session.recentStderr.shift();
      }
    });

    proc.on('error', (err) => {
      if (this.sessions.get(roomId) === session) {
        if (session.idleTimer) clearTimeout(session.idleTimer);
        this.sessions.delete(roomId);
      }
      this.log?.warn?.(
        { roomId, target: safeUrl, err: err.message },
        'live-rtmp-bridge ffmpeg process error',
      );
    });

    proc.on('close', (code, signal) => {
      if (this.sessions.get(roomId) === session) {
        if (session.idleTimer) clearTimeout(session.idleTimer);
        this.sessions.delete(roomId);
      }
      if (!session.closing && code !== 0) {
        this.log?.warn?.(
          { roomId, target: safeUrl, code, signal, stderr: session.recentStderr.slice(-4) },
          'live-rtmp-bridge ffmpeg exited unexpectedly',
        );
      } else {
        this.log?.info?.(
          { roomId, target: safeUrl, code, signal },
          'live-rtmp-bridge ffmpeg closed',
        );
      }
    });

    if (initChunk && initChunk.length > 0) {
      this.writeChunk(roomId, initChunk);
    }
    return true;
  }

  writeChunk(roomId: string, data: Buffer): boolean {
    const session = this.sessions.get(roomId);
    if (!session || session.closing || !data.length) return false;
    const stdin = session.proc.stdin;
    if (!stdin || stdin.destroyed || stdin.writableEnded) return false;
    this.resetIdleTimer(session);
    try {
      stdin.write(data);
      return true;
    } catch {
      return false;
    }
  }

  isActive(roomId: string): boolean {
    const session = this.sessions.get(roomId);
    return Boolean(session && !session.closing && !session.proc.killed);
  }

  stop(roomId: string): void {
    const session = this.sessions.get(roomId);
    if (!session) return;
    session.closing = true;
    if (session.idleTimer) {
      clearTimeout(session.idleTimer);
      session.idleTimer = null;
    }
    this.sessions.delete(roomId);

    try {
      if (session.proc.stdin && !session.proc.stdin.destroyed && !session.proc.stdin.writableEnded) {
        session.proc.stdin.end();
      }
    } catch {
      // ignore
    }

    const killTimer = setTimeout(() => {
      if (!session.proc.killed && session.proc.exitCode === null) {
        try {
          session.proc.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
    }, 2500);
    killTimer.unref?.();
  }

  closeAll(): void {
    for (const roomId of [...this.sessions.keys()]) {
      this.stop(roomId);
    }
  }
}
