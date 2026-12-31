export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export const API_BASE = '/v1/private-content';

export async function apiRequest<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
    body?: unknown;
    headers?: Record<string, string>;
  } = {},
): Promise<T> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${API_BASE}${path}`, {
    method: options.method ?? 'GET',
    credentials: 'include',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const text = await res.text();
  let json: Record<string, unknown> = {};
  if (text) {
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = {};
    }
  }
  if (!res.ok) {
    const errObj = (json.error as { code?: string; message?: string } | undefined) ?? {};
    throw new ApiError(
      res.status,
      errObj.code ?? 'REQUEST_FAILED',
      errObj.message ?? `请求失败（${res.status}）`,
    );
  }
  return json as T;
}

export interface UploadProgressInfo {
  percent: number;
  loaded: number;
  total: number;
}

/**
 * 优先走阿里云 OSS 直传（带精确上传进度条）；若服务端未启用 OSS（返回 404 LIVE_OSS_NOT_ENABLED），
 * 自动无缝降级到本地服务端直传，同样支持实时进度条。
 */
export async function uploadLiveVideo(
  file: File,
  onProgress: (info: UploadProgressInfo) => void,
  durationSeconds?: number,
): Promise<{
  source_type: 'oss' | 'local';
  media_id: string;
  media_url: string;
  oss_key?: string | null;
}> {
  let ticket: {
    media_id: string;
    upload: { url: string; fields: Record<string, string> };
  } | null = null;

  try {
    ticket = await apiRequest('/live/admin/media/oss-ticket', {
      method: 'POST',
      body: { filename: file.name, size_bytes: file.size },
    });
  } catch (err) {
    if (err instanceof ApiError && err.code === 'LIVE_OSS_NOT_ENABLED') {
      ticket = null;
    } else {
      throw err;
    }
  }

  if (ticket) {
    const form = new FormData();
    for (const [k, v] of Object.entries(ticket.upload.fields)) {
      form.append(k, v);
    }
    form.append('file', file);
    await xhrUpload(ticket.upload.url, form, false, onProgress);
    const completed = await apiRequest<{
      media_id: string;
      media_url: string;
      oss_key?: string | null;
    }>('/live/admin/media/oss-complete', {
      method: 'POST',
      body: {
        media_id: ticket.media_id,
        ...(durationSeconds && durationSeconds > 0 ? { duration_seconds: Math.round(durationSeconds) } : {}),
      },
    });
    return {
      source_type: 'oss',
      media_id: completed.media_id,
      media_url: completed.media_url,
      oss_key: completed.oss_key ?? null,
    };
  }

  // 回退本地上传（带进度条）
  const form = new FormData();
  form.append('file', file);
  const resText = await xhrUpload(`${API_BASE}/live/admin/media/upload`, form, true, onProgress);
  const parsed = JSON.parse(resText) as { media_id: string; media_url: string };
  return {
    source_type: 'local',
    media_id: parsed.media_id,
    media_url: parsed.media_url,
    oss_key: null,
  };
}

export async function uploadLiveImage(
  file: File,
  onProgress?: (info: UploadProgressInfo) => void,
): Promise<{ media_id: string; media_url: string }> {
  const form = new FormData();
  form.append('file', file);
  const resText = await xhrUpload(
    `${API_BASE}/live/admin/media/upload`,
    form,
    true,
    onProgress ?? (() => {}),
  );
  return JSON.parse(resText) as { media_id: string; media_url: string };
}

function xhrUpload(
  url: string,
  formData: FormData,
  withCredentials: boolean,
  onProgress: (info: UploadProgressInfo) => void,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url, true);
    xhr.withCredentials = withCredentials;
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        onProgress({
          percent: Math.min(99, Math.round((ev.loaded / ev.total) * 100)),
          loaded: ev.loaded,
          total: ev.total,
        });
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress({ percent: 100, loaded: 1, total: 1 });
        resolve(xhr.responseText);
      } else {
        let message = `上传失败（HTTP ${xhr.status}）`;
        try {
          const parsed = JSON.parse(xhr.responseText) as { error?: { message?: string } };
          if (parsed.error?.message) message = parsed.error.message;
        } catch {
          // ignore
        }
        reject(new ApiError(xhr.status, 'UPLOAD_FAILED', message));
      }
    };
    xhr.onerror = () => reject(new ApiError(0, 'NETWORK_ERROR', '网络异常，上传中断'));
    xhr.send(formData);
  });
}

/** 从本地视频 File 自动读取时长（秒），便于自动填充录播时长 */
export function probeLocalVideoDuration(file: File, timeoutMs = 10000): Promise<number> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    let settled = false;
    const finish = (sec: number) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      video.onloadedmetadata = null;
      video.onerror = null;
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
      resolve(sec);
    };
    const timer = window.setTimeout(() => finish(0), timeoutMs);
    video.onloadedmetadata = () => {
      const duration = Number.isFinite(video.duration) && video.duration > 0 ? Math.round(video.duration) : 0;
      finish(duration);
    };
    video.onerror = () => finish(0);
    video.src = url;
  });
}

/** 从已有 MP4 / OSS / M3U8 视频链接自动探测时长（秒），受跨域或防盗链限制无法读取时返回 0 */
export async function probeRemoteVideoDuration(rawUrl: string, timeoutMs = 8000): Promise<number> {
  const url = rawUrl.trim();
  if (!url) return 0;

  const isHls = /\.m3u8(\?|#|$)/i.test(url);
  if (isHls) {
    try {
      const { default: Hls } = await import('hls.js');
      if (Hls.isSupported()) {
        return await new Promise<number>((resolve) => {
          const video = document.createElement('video');
          video.preload = 'metadata';
          video.muted = true;
          const hls = new Hls({ enableWorker: true, autoStartLoad: true });
          let settled = false;
          const finish = (sec: number) => {
            if (settled) return;
            settled = true;
            window.clearTimeout(timer);
            video.onloadedmetadata = null;
            video.onerror = null;
            hls.destroy();
            video.removeAttribute('src');
            video.load();
            resolve(sec);
          };
          const timer = window.setTimeout(() => finish(0), timeoutMs);
          hls.on(Hls.Events.LEVEL_LOADED, (_ev, data) => {
            const total = data?.details?.totalduration;
            if (Number.isFinite(total) && total > 0) {
              finish(Math.round(total));
            }
          });
          hls.on(Hls.Events.ERROR, (_ev, data) => {
            if (data?.fatal) finish(0);
          });
          video.onloadedmetadata = () => {
            if (Number.isFinite(video.duration) && video.duration > 0) {
              finish(Math.round(video.duration));
            }
          };
          video.onerror = () => finish(0);
          hls.loadSource(url);
          hls.attachMedia(video);
        });
      }
    } catch {
      // 退回原生 <video> 探测
    }
  }

  return await new Promise<number>((resolve) => {
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    let settled = false;
    const finish = (sec: number) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      video.onloadedmetadata = null;
      video.onerror = null;
      video.removeAttribute('src');
      video.load();
      resolve(sec);
    };
    const timer = window.setTimeout(() => finish(0), timeoutMs);
    video.onloadedmetadata = () => {
      const duration = Number.isFinite(video.duration) && video.duration > 0 ? Math.round(video.duration) : 0;
      finish(duration);
    };
    video.onerror = () => finish(0);
    video.src = url;
  });
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '--';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
}

export function formatWatchMinutes(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds || 0));
  if (s < 60) return `${s}秒`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (m < 60) return rem > 0 ? `${m}分${rem}秒` : `${m}分钟`;
  const h = Math.floor(m / 60);
  return `${h}小时${m % 60}分`;
}

export function resolveInviteClosingLine(visibilityMode?: string | null): string {
  if (visibilityMode === 'public') {
    return '点击链接在微信中或使用系统账号进入观看，期待您的参与！';
  }
  if (visibilityMode === 'companies') {
    return '本场为指定企业专享直播，请使用受邀企业系统账号登录观看，期待您的参与！';
  }
  return '请使用系统账号登录观看，期待您的参与！';
}

export function buildInviteNoticeText(
  room: {
    title: string;
    speaker_name?: string;
    scheduled_start_at?: string;
    room_code: string;
    visibility_mode?: string;
  },
  siteName: string,
  customUrl?: string,
): string {
  const url = customUrl || `${window.location.origin}/room/${room.room_code}`;
  const timeText = room.scheduled_start_at ? formatDateTime(room.scheduled_start_at) : '';
  const lines = [
    `【${siteName}】诚邀您参加线上直播`,
    `主题：${room.title}`,
    room.speaker_name?.trim() ? `主讲：${room.speaker_name.trim()}` : '',
    timeText && timeText !== '-' ? `时间：${timeText}` : '',
    `房间号：${room.room_code}`,
    `观看链接：${url}`,
    resolveInviteClosingLine(room.visibility_mode),
  ].filter(Boolean);
  return lines.join('\n');
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const el = document.createElement('textarea');
    el.value = text;
    el.style.position = 'fixed';
    el.style.opacity = '0';
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(el);
    return ok;
  }
}
