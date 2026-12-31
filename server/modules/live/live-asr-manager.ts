import { randomBytes, randomUUID } from 'node:crypto';
import { request as httpsRequest } from 'node:https';
import type { Duplex } from 'node:stream';

import type { LiveAiWarmupFrequency } from './live-types.js';

const DASHSCOPE_WS_HOST = 'dashscope.aliyuncs.com';
const DASHSCOPE_WS_PATH = '/api-ws/v1/inference';

interface TranscriptSegment {
  text: string;
  atMs: number;
}

interface RoomAsrState {
  roomId: string;
  ws: MinimalTlsWebSocket | null;
  taskId: string | null;
  taskReady: boolean;
  connecting: boolean;
  lastAudioAtMs: number;
  segments: TranscriptSegment[];
  partialText: string;
  lastError: string | null;
  recentViewerMsgTimes: number[];
  nextWarmupDueMs: number;
  warmupGenerating: boolean;
  lastWarmupAtMs: number;
  warmupSentCount: number;
}

/**
 * 零外部依赖的 RFC 6455 TLS WebSocket 客户端（仅用于连接阿里云百炼 paraformer-realtime-v2）。
 * 支持自定义 Authorization 请求头、Text/Binary 帧发送、Masked 编码与服务端帧解析。
 */
class MinimalTlsWebSocket {
  private socket: Duplex | null = null;
  private buffer = Buffer.alloc(0);
  private closed = false;

  constructor(
    private readonly host: string,
    private readonly path: string,
    private readonly headers: Record<string, string>,
    private readonly handlers: {
      onOpen: () => void;
      onMessage: (text: string) => void;
      onClose: (reason?: string) => void;
      onError: (err: Error) => void;
    },
  ) {}

  connect(): void {
    const key = randomBytes(16).toString('base64');
    const req = httpsRequest({
      host: this.host,
      port: 443,
      path: this.path,
      method: 'GET',
      headers: {
        ...this.headers,
        Upgrade: 'websocket',
        Connection: 'Upgrade',
        'Sec-WebSocket-Key': key,
        'Sec-WebSocket-Version': '13',
      },
    });

    req.on('upgrade', (_res, socket, head) => {
      this.socket = socket;
      if (head && head.length > 0) {
        this.onRawData(head);
      }
      socket.on('data', (chunk: Buffer) => this.onRawData(chunk));
      socket.on('close', () => {
        if (!this.closed) {
          this.closed = true;
          this.handlers.onClose('socket_closed');
        }
      });
      socket.on('error', (err) => {
        if (!this.closed) {
          this.handlers.onError(err);
        }
      });
      this.handlers.onOpen();
    });

    req.on('response', (res) => {
      this.closed = true;
      this.handlers.onError(new Error(`WebSocket handshake failed: HTTP ${res.statusCode}`));
      res.resume();
    });

    req.on('error', (err) => {
      if (!this.closed) {
        this.closed = true;
        this.handlers.onError(err);
      }
    });

    req.end();
  }

  sendText(text: string): void {
    this.sendFrame(0x1, Buffer.from(text, 'utf8'));
  }

  sendBinary(data: Buffer): void {
    this.sendFrame(0x2, data);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.sendFrame(0x8, Buffer.alloc(0));
    } catch {
      // ignore
    }
    try {
      this.socket?.destroy();
    } catch {
      // ignore
    }
    this.socket = null;
  }

  private sendFrame(opcode: number, payload: Buffer): void {
    if (this.closed || !this.socket || this.socket.destroyed) return;
    const len = payload.length;
    const maskKey = randomBytes(4);
    let header: Buffer;
    if (len < 126) {
      header = Buffer.alloc(2);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | len;
    } else if (len < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 127;
      header.writeBigUInt64BE(BigInt(len), 2);
    }
    const masked = Buffer.allocUnsafe(len);
    for (let i = 0; i < len; i += 1) {
      masked[i] = payload[i]! ^ maskKey[i & 3]!;
    }
    this.socket.write(Buffer.concat([header, maskKey, masked]));
  }

  private onRawData(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 2) {
      const b0 = this.buffer[0]!;
      const b1 = this.buffer[1]!;
      const opcode = b0 & 0x0f;
      const isMasked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.buffer.length < 4) return;
        payloadLen = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.buffer.length < 10) return;
        payloadLen = Number(this.buffer.readBigUInt64BE(2));
        offset = 10;
      }

      const maskLen = isMasked ? 4 : 0;
      if (this.buffer.length < offset + maskLen + payloadLen) return;

      let payload = this.buffer.subarray(offset + maskLen, offset + maskLen + payloadLen);
      if (isMasked) {
        const mask = this.buffer.subarray(offset, offset + 4);
        const unmasked = Buffer.allocUnsafe(payloadLen);
        for (let i = 0; i < payloadLen; i += 1) {
          unmasked[i] = payload[i]! ^ mask[i & 3]!;
        }
        payload = unmasked;
      }
      this.buffer = this.buffer.subarray(offset + maskLen + payloadLen);

      if (opcode === 0x1) {
        this.handlers.onMessage(payload.toString('utf8'));
      } else if (opcode === 0x9) {
        // Ping -> Pong
        this.sendFrame(0xA, payload);
      } else if (opcode === 0x8) {
        this.close();
        this.handlers.onClose('server_close');
        return;
      }
    }
  }
}

export function computeWarmupIntervalMs(frequency: LiveAiWarmupFrequency): number {
  const ranges: Record<LiveAiWarmupFrequency, [number, number]> = {
    low: [45_000, 75_000],
    medium: [25_000, 45_000],
    high: [15_000, 25_000],
  };
  const [minMs, maxMs] = ranges[frequency] ?? ranges.medium;
  return minMs + Math.floor(Math.random() * (maxMs - minMs));
}

export class LiveAsrManager {
  private readonly rooms = new Map<string, RoomAsrState>();
  private readonly apiKey: string;

  constructor(options: { apiKey?: string } = {}) {
    this.apiKey = (options.apiKey ?? process.env.DASHSCOPE_API_KEY ?? '').trim();
  }

  private getOrCreate(roomId: string): RoomAsrState {
    let state = this.rooms.get(roomId);
    if (!state) {
      state = {
        roomId,
        ws: null,
        taskId: null,
        taskReady: false,
        connecting: false,
        lastAudioAtMs: 0,
        segments: [],
        partialText: '',
        lastError: null,
        recentViewerMsgTimes: [],
        nextWarmupDueMs: 0,
        warmupGenerating: false,
        lastWarmupAtMs: 0,
        warmupSentCount: 0,
      };
      this.rooms.set(roomId, state);
    }
    return state;
  }

  /** 将前端采集的 16kHz 16-bit 单声道 PCM 音频送入百炼 paraformer-realtime-v2 */
  pushAudioChunk(roomId: string, pcmBuffer: Buffer, nowMs = Date.now()): void {
    if (!this.apiKey || pcmBuffer.length === 0) return;
    const state = this.getOrCreate(roomId);
    state.lastAudioAtMs = nowMs;

    if (!state.ws && !state.connecting) {
      this.openAsrConnection(state);
    }

    if (state.ws && state.taskReady) {
      state.ws.sendBinary(pcmBuffer);
    }
  }

  /** 手动注入转写片段（便于单测或字幕兜底） */
  appendTranscript(roomId: string, text: string, nowMs = Date.now()): void {
    const trimmed = text.trim();
    if (!trimmed) return;
    const state = this.getOrCreate(roomId);
    state.segments.push({ text: trimmed, atMs: nowMs });
    this.pruneSegments(state, nowMs);
  }

  /** 记录一条真实观众发言，用于「观众活跃时自动退让」开关判定 */
  recordRealViewerMessage(roomId: string, nowMs = Date.now()): void {
    const state = this.getOrCreate(roomId);
    state.recentViewerMsgTimes.push(nowMs);
    state.recentViewerMsgTimes = state.recentViewerMsgTimes.filter((t) => nowMs - t <= 30_000);
  }

  getRecentViewerMessageCount(roomId: string, nowMs = Date.now()): number {
    const state = this.rooms.get(roomId);
    if (!state) return 0;
    state.recentViewerMsgTimes = state.recentViewerMsgTimes.filter((t) => nowMs - t <= 30_000);
    return state.recentViewerMsgTimes.length;
  }

  getTranscriptWindow(roomId: string, nowMs = Date.now()): string {
    const state = this.rooms.get(roomId);
    if (!state) return '';
    this.pruneSegments(state, nowMs);
    const parts = state.segments.map((s) => s.text);
    if (state.partialText.trim()) parts.push(state.partialText.trim());
    return parts.join(' ').trim();
  }

  getRoomStatus(roomId: string, nowMs = Date.now()) {
    const state = this.rooms.get(roomId);
    const transcript = this.getTranscriptWindow(roomId, nowMs);
    const recentViewerCount = this.getRecentViewerMessageCount(roomId, nowMs);
    return {
      asr_connected: Boolean(state?.taskReady && nowMs - (state?.lastAudioAtMs ?? 0) < 15_000),
      transcript_preview: transcript.slice(-260),
      recent_viewer_messages_30s: recentViewerCount,
      warmup_sent_count: state?.warmupSentCount ?? 0,
      last_warmup_at: state?.lastWarmupAtMs ? new Date(state.lastWarmupAtMs).toISOString() : null,
      last_error: state?.lastError ?? null,
    };
  }

  /** 判断当前 tick 是否应当触发一条 AI 实时暖场评论 */
  tryAcquireWarmupSlot(
    roomId: string,
    frequency: LiveAiWarmupFrequency,
    yieldActive: boolean,
    nowMs = Date.now(),
  ): { shouldRun: boolean; yielded: boolean } {
    const state = this.getOrCreate(roomId);
    if (state.warmupGenerating) return { shouldRun: false, yielded: false };
    if (state.nextWarmupDueMs === 0) {
      // 首次开启后稍等 8-15 秒再发第一条，给讲师留出开场时间
      state.nextWarmupDueMs = nowMs + 8_000 + Math.floor(Math.random() * 7_000);
      return { shouldRun: false, yielded: false };
    }
    if (nowMs < state.nextWarmupDueMs) {
      return { shouldRun: false, yielded: false };
    }

    // 检查「真实观众活跃时自动退让」开关
    if (yieldActive) {
      const activeCount = this.getRecentViewerMessageCount(roomId, nowMs);
      if (activeCount >= 3) {
        // 退让一轮，顺延下一个窗口
        state.nextWarmupDueMs = nowMs + computeWarmupIntervalMs(frequency);
        return { shouldRun: false, yielded: true };
      }
    }

    state.warmupGenerating = true;
    return { shouldRun: true, yielded: false };
  }

  releaseWarmupSlot(roomId: string, frequency: LiveAiWarmupFrequency, sent: boolean, nowMs = Date.now()): void {
    const state = this.getOrCreate(roomId);
    state.warmupGenerating = false;
    state.nextWarmupDueMs = nowMs + computeWarmupIntervalMs(frequency);
    if (sent) {
      state.lastWarmupAtMs = nowMs;
      state.warmupSentCount += 1;
    }
  }

  resetSchedule(roomId: string): void {
    const state = this.rooms.get(roomId);
    if (state) {
      state.nextWarmupDueMs = 0;
    }
  }

  /** 清理空闲超 30 秒的实时语音连接，避免长挂计费 */
  cleanupIdleConnections(nowMs = Date.now()): void {
    for (const state of this.rooms.values()) {
      if (state.ws && nowMs - state.lastAudioAtMs > 30_000) {
        this.closeWsOnly(state);
      }
    }
  }

  closeRoom(roomId: string): void {
    const state = this.rooms.get(roomId);
    if (!state) return;
    this.closeWsOnly(state);
    this.rooms.delete(roomId);
  }

  closeAll(): void {
    for (const state of this.rooms.values()) {
      this.closeWsOnly(state);
    }
    this.rooms.clear();
  }

  private pruneSegments(state: RoomAsrState, nowMs: number): void {
    // 保留最近 90 秒口播窗口
    state.segments = state.segments.filter((s) => nowMs - s.atMs <= 90_000);
    if (state.segments.length > 40) {
      state.segments = state.segments.slice(-40);
    }
  }

  private closeWsOnly(state: RoomAsrState): void {
    if (state.ws) {
      try {
        if (state.taskId && state.taskReady) {
          state.ws.sendText(JSON.stringify({
            header: { action: 'finish-task', task_id: state.taskId, streaming: 'duplex' },
            payload: { input: {} },
          }));
        }
      } catch {
        // ignore
      }
      state.ws.close();
      state.ws = null;
    }
    state.taskId = null;
    state.taskReady = false;
    state.connecting = false;
    state.partialText = '';
  }

  private openAsrConnection(state: RoomAsrState): void {
    state.connecting = true;
    state.lastError = null;
    const taskId = randomUUID();
    state.taskId = taskId;

    const ws = new MinimalTlsWebSocket(
      DASHSCOPE_WS_HOST,
      DASHSCOPE_WS_PATH,
      { Authorization: `Bearer ${this.apiKey}` },
      {
        onOpen: () => {
          ws.sendText(JSON.stringify({
            header: {
              action: 'run-task',
              task_id: taskId,
              streaming: 'duplex',
            },
            payload: {
              task_group: 'audio',
              task: 'asr',
              function: 'recognition',
              model: 'paraformer-realtime-v2',
              input: {},
              parameters: {
                format: 'pcm',
                sample_rate: 16000,
                language_hints: ['zh', 'en'],
                semantic_punctuation_enabled: true,
              },
            },
          }));
        },
        onMessage: (raw) => {
          try {
            const msg = JSON.parse(raw) as {
              header?: { event?: string; error_message?: string };
              payload?: { output?: { sentence?: { text?: string; sentence_end?: boolean } } };
            };
            const event = msg.header?.event;
            if (event === 'task-started') {
              state.connecting = false;
              state.taskReady = true;
              state.lastError = null;
            } else if (event === 'result-generated') {
              const sentence = msg.payload?.output?.sentence;
              const text = (sentence?.text ?? '').trim();
              if (text) {
                if (sentence?.sentence_end) {
                  state.partialText = '';
                  this.appendTranscript(state.roomId, text);
                } else {
                  state.partialText = text;
                }
              }
            } else if (event === 'task-failed') {
              state.lastError = msg.header?.error_message || '实时语音识别异常';
              this.closeWsOnly(state);
            } else if (event === 'task-finished') {
              this.closeWsOnly(state);
            }
          } catch {
            // ignore malformed frame
          }
        },
        onClose: () => {
          state.ws = null;
          state.taskReady = false;
          state.connecting = false;
        },
        onError: (err) => {
          state.lastError = err.message;
          state.ws = null;
          state.taskReady = false;
          state.connecting = false;
        },
      },
    );

    state.ws = ws;
    ws.connect();
  }
}
