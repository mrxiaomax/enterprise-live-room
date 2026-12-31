<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Hls from 'hls.js';
import mpegts from 'mpegts.js';

import { formatDuration } from '../api/client';
import type { DanmakuConfig } from '../types';
import DanmakuOverlay from './DanmakuOverlay.vue';

const props = defineProps<{
  videoUrl: string;
  flvUrl?: string;
  hlsUrl?: string;
  httpRelayUrl?: string;
  webrtcStream?: MediaStream | null;
  pushDelaySeconds?: number;
  posterUrl?: string | null;
  mode: 'live' | 'replay';
  streamMode?: 'recorded' | 'rtmp';
  pushStatus?: 'idle' | 'pushing' | 'interrupted' | 'ended';
  layoutMode: 'landscape' | 'portrait';
  initialOffsetSeconds: number;
  serverNowMs: number;
  danmakuConfig: DanmakuConfig;
  viewerDanmakuEnabled: boolean;
  defaultMuted?: boolean;
  compact?: boolean;
}>();

const emit = defineEmits<{
  (e: 'toggle-danmaku'): void;
  (e: 'ended'): void;
  (e: 'stage-like', payload: { clientX: number; clientY: number }): void;
}>();

const stageRef = ref<HTMLDivElement | null>(null);
const videoRef = ref<HTMLVideoElement | null>(null);
const danmakuRef = ref<InstanceType<typeof DanmakuOverlay> | null>(null);

const PLAYER_VOL_KEY = 'live_live_player_vol';

function loadStoredPlayerVolume(): number {
  try {
    const raw = window.localStorage.getItem(PLAYER_VOL_KEY);
    if (raw != null) {
      const n = Number(raw);
      if (Number.isFinite(n)) return Math.max(0, Math.min(1, n));
    }
  } catch {
    // ignore
  }
  return 0.85;
}

function persistPlayerVolume(val: number) {
  try {
    window.localStorage.setItem(PLAYER_VOL_KEY, String(Math.round(val * 100) / 100));
  } catch {
    // ignore
  }
}

const isPlaying = ref(false);
const isMuted = ref(Boolean(props.defaultMuted));
const volume = ref(loadStoredPlayerVolume());
const lastNonZeroVolume = ref(volume.value > 0 ? volume.value : 0.85);
const volPopoverOpen = ref(false);
let volCloseTimer: ReturnType<typeof setTimeout> | null = null;
const currentTime = ref(0);
const duration = ref(0);
const playbackRate = ref(1);
const autoplayBlocked = ref(false);
const mutedAutoplayNotice = ref(false);
const videoError = ref('');
const isFullscreen = ref(false);
const isPseudoFullscreen = ref(false);
const activeProtocol = ref<'webrtc' | 'mse' | 'flv' | 'hls' | 'mp4' | 'none'>('none');
const videoResolution = ref('');

let hls: Hls | null = null;
let flvPlayer: mpegts.Player | null = null;
let mseAbort: AbortController | null = null;
let mseRetryTimer: ReturnType<typeof setTimeout> | null = null;
let liveRetryTimer: ReturnType<typeof setTimeout> | null = null;
let liveRetryCount = 0;
let mseObjectUrl: string | null = null;
let lastAttachedKey = '';
let liveStartWallMs = Date.now();
let liveBaseOffset = props.initialOffsetSeconds;
let programmaticSeek = false;
let syncTimer: ReturnType<typeof setInterval> | null = null;

const speedOptions = [0.75, 1, 1.25, 1.5, 2];

const isRtmpLive = computed(() => props.streamMode === 'rtmp' && props.mode === 'live');
const isInterrupted = computed(() => isRtmpLive.value && props.pushStatus === 'interrupted');

const resolvedSource = computed(() => {
  if (isRtmpLive.value) {
    if (props.webrtcStream) return { url: 'webrtc://local', kind: 'webrtc' as const };
    const flv = (props.flvUrl || '').trim();
    const hlsSrc = (props.hlsUrl || '').trim();
    const relay = (props.httpRelayUrl || '').trim();
    const fallback = (props.videoUrl || '').trim();
    if (flv && mpegts.isSupported()) return { url: flv, kind: 'flv' as const };
    if (hlsSrc) return { url: hlsSrc, kind: 'hls' as const };
    if (relay && typeof MediaSource !== 'undefined') return { url: relay, kind: 'mse' as const };
    if (fallback) {
      if (/\.flv(\?.*)?$/i.test(fallback) && mpegts.isSupported()) return { url: fallback, kind: 'flv' as const };
      if (/\.m3u8(\?.*)?$/i.test(fallback)) return { url: fallback, kind: 'hls' as const };
      return { url: fallback, kind: 'mp4' as const };
    }
    return { url: '', kind: 'none' as const };
  }
  const url = (props.videoUrl || '').trim();
  if (!url) return { url: '', kind: 'none' as const };
  if (/\.m3u8(\?.*)?$/i.test(url)) return { url, kind: 'hls' as const };
  return { url, kind: 'mp4' as const };
});

const progressPercent = computed(() => {
  if (!duration.value || duration.value <= 0) return 0;
  return Math.min(100, Math.max(0, (currentTime.value / duration.value) * 100));
});

const liveBadgeLabel = computed(() => {
  if (isInterrupted.value) return '信号重连中';
  const delaySuffix = props.pushDelaySeconds && props.pushDelaySeconds > 0
    ? ` · 延迟 ${props.pushDelaySeconds}s`
    : '';
  if (isRtmpLive.value) {
    if (activeProtocol.value === 'webrtc') return `WebRTC 极速直播${delaySuffix}`;
    if (activeProtocol.value === 'mse') return `HTTP 1:1 实时直播${delaySuffix}`;
    if (activeProtocol.value === 'flv') return `FLV 低延迟直播${delaySuffix}`;
    if (activeProtocol.value === 'hls') return `HLS 实时直播${delaySuffix}`;
    return `真人实时直播${delaySuffix}`;
  }
  return '直播同步中';
});

function destroyStreams() {
  if (mseRetryTimer) {
    clearTimeout(mseRetryTimer);
    mseRetryTimer = null;
  }
  if (liveRetryTimer) {
    clearTimeout(liveRetryTimer);
    liveRetryTimer = null;
  }
  if (mseAbort) {
    mseAbort.abort();
    mseAbort = null;
  }
  if (mseObjectUrl) {
    URL.revokeObjectURL(mseObjectUrl);
    mseObjectUrl = null;
  }
  if (hls) {
    hls.destroy();
    hls = null;
  }
  if (flvPlayer) {
    try {
      flvPlayer.pause();
      flvPlayer.unload();
      flvPlayer.detachMediaElement();
      flvPlayer.destroy();
    } catch {
      // ignore teardown errors
    }
    flvPlayer = null;
  }
}

function expectedLiveOffset(): number {
  const deltaSec = Math.max(0, (Date.now() - liveStartWallMs) / 1000);
  const target = liveBaseOffset + deltaSec;
  if (duration.value > 0) return Math.min(duration.value, target);
  return target;
}

function snapToLiveOffset() {
  const el = videoRef.value;
  if (!el || props.mode !== 'live' || isRtmpLive.value) return;
  const target = expectedLiveOffset();
  if (Number.isFinite(target) && Math.abs(el.currentTime - target) > 1.8) {
    programmaticSeek = true;
    try {
      el.currentTime = target;
    } catch {
      // metadata not ready yet
    }
    setTimeout(() => {
      programmaticSeek = false;
    }, 300);
  }
}

function attachSource(force = false) {
  const el = videoRef.value;
  if (!el) return;
  const src = resolvedSource.value;
  const attachKey = `${src.kind}|${src.url}|${props.webrtcStream ? 'rtc' : ''}|${props.mode}|${isInterrupted.value ? 'int' : 'ok'}`;
  if (!force && attachKey === lastAttachedKey && !videoError.value) {
    return;
  }
  lastAttachedKey = attachKey;

  videoError.value = '';
  autoplayBlocked.value = false;
  mutedAutoplayNotice.value = false;
  videoResolution.value = '';
  currentTime.value = 0;
  duration.value = 0;
  isPlaying.value = false;
  el.loop = false;
  destroyStreams();

  activeProtocol.value = src.kind;
  el.srcObject = null;
  if (!src.url || isInterrupted.value) {
    el.removeAttribute('src');
    el.load();
    return;
  }

  if (src.kind === 'webrtc' && props.webrtcStream) {
    el.removeAttribute('src');
    el.srcObject = props.webrtcStream;
    void attemptPlay();
    return;
  }

  if (src.kind === 'mse') {
    void attachMseRelay(el, src.url, 0);
    return;
  }

  if (src.kind === 'flv' && mpegts.isSupported()) {
    attachFlv(el, src.url);
    return;
  }

  if (src.kind === 'hls') {
    attachHls(el, src.url);
    return;
  }

  // MP4（录播定时开播 / 本地模拟真人推流循环 / 回放）
  el.loop = isRtmpLive.value;
  el.src = src.url;
  el.load();
}

async function attachMseRelay(el: HTMLVideoElement, url: string, attempt = 0) {
  destroyStreams();
  activeProtocol.value = 'mse';
  const controller = new AbortController();
  mseAbort = controller;

  let response: Response;
  try {
    response = await fetch(url, { credentials: 'include', signal: controller.signal });
  } catch {
    if (!controller.signal.aborted) {
      videoError.value = '无法连接到实时直播流，请点击「刷新视频流」重试';
    }
    return;
  }
  if (!response.ok || !response.body) {
    if (attempt < 6) {
      mseRetryTimer = setTimeout(() => {
        mseRetryTimer = null;
        if (mseAbort === controller && !controller.signal.aborted) {
          void attachMseRelay(el, url, attempt + 1);
        }
      }, 1000);
    } else if (!controller.signal.aborted) {
      videoError.value = '等待直播流超时，请点击「刷新视频流」重试';
    }
    return;
  }

  const rawMime = response.headers.get('X-Live-Mime') || response.headers.get('Content-Type') || 'video/webm;codecs=vp9,opus';
  const mimeCandidates = [
    rawMime,
    'video/webm;codecs=h264,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=h264',
    'video/webm;codecs=vp8',
    'video/webm;codecs=vp9',
    'video/webm',
  ];
  const chosenMime = mimeCandidates.find((m) => MediaSource.isTypeSupported(m));
  if (!chosenMime) {
    videoError.value = '当前浏览器不支持 WebM 实时流解码，请使用最新版 Chrome 或 Edge';
    return;
  }

  const ms = new MediaSource();
  const objUrl = URL.createObjectURL(ms);
  mseObjectUrl = objUrl;
  el.srcObject = null;
  el.src = objUrl;

  const reader = response.body.getReader();
  const queue: Uint8Array[] = [];
  let sb: SourceBuffer | null = null;
  let startedPlay = false;

  const pump = () => {
    if (!sb || sb.updating || ms.readyState !== 'open' || queue.length === 0) return;
    const next = queue[0]!;
    try {
      sb.appendBuffer(next as BufferSource);
      queue.shift();
    } catch {
      // 缓冲满时先清理旧数据，保留当前关键分片等待 updateend 重试；队列过长再丢旧
      if (sb.buffered.length > 0) {
        const end = sb.buffered.end(sb.buffered.length - 1);
        if (end > 8) {
          try {
            sb.remove(0, end - 5);
            return;
          } catch {
            /* ignore */
          }
        }
      }
      queue.shift();
    }
  };

  ms.addEventListener('sourceopen', () => {
    if (controller.signal.aborted || ms.readyState !== 'open') return;
    try {
      sb = ms.addSourceBuffer(chosenMime);
    } catch {
      videoError.value = '初始化实时流解码器失败，请刷新重试';
      return;
    }
    sb.addEventListener('updateend', () => {
      if (!sb || controller.signal.aborted) return;
      if (sb.buffered.length > 0) {
        const start = sb.buffered.start(sb.buffered.length - 1);
        const end = sb.buffered.end(sb.buffered.length - 1);
        if (el.currentTime < start || end - el.currentTime > 1.2) {
          try {
            el.currentTime = Math.max(start, end - 0.3);
          } catch {
            // ignore
          }
        }
        if (!sb.updating && end - sb.buffered.start(0) > 25) {
          try {
            sb.remove(0, end - 18);
          } catch {
            // ignore
          }
        }
        if (!startedPlay && end - start > 0.2) {
          startedPlay = true;
          void attemptPlay();
        }
      }
      pump();
    });
    pump();
  }, { once: true });

  try {
    while (!controller.signal.aborted) {
      const { value, done } = await reader.read();
      if (done) {
        if (!controller.signal.aborted && isRtmpLive.value && !isInterrupted.value) {
          isPlaying.value = false;
          // 服务端中继流重置（如主播切屏重建流）时自动尝试重连
          mseRetryTimer = setTimeout(() => {
            mseRetryTimer = null;
            if (mseAbort === controller && !controller.signal.aborted) {
              void attachMseRelay(el, url, 0);
            }
          }, 800);
        }
        break;
      }
      if (value && value.byteLength > 0) {
        queue.push(value);
        pump();
      }
    }
  } catch {
    if (!controller.signal.aborted && isRtmpLive.value && !isInterrupted.value) {
      isPlaying.value = false;
      videoError.value = '实时视频流已断开，请点击「刷新视频流」重连';
    }
  }
}

function attachFlv(el: HTMLVideoElement, url: string) {
  destroyStreams();
  activeProtocol.value = 'flv';
  flvPlayer = mpegts.createPlayer(
    { type: 'flv', isLive: true, url, cors: true },
    {
      enableWorker: true,
      enableStashBuffer: false,
      stashInitialSize: 128,
      liveBufferLatencyChasing: true,
      liveBufferLatencyMaxLatency: 3.5,
      liveBufferLatencyMinRemain: 0.6,
    },
  );
  flvPlayer.attachMediaElement(el);
  flvPlayer.load();
  flvPlayer.on(mpegts.Events.ERROR, () => {
    destroyStreams();
    if (isRtmpLive.value && !isInterrupted.value && liveRetryCount < 4) {
      liveRetryCount += 1;
      liveRetryTimer = setTimeout(() => {
        liveRetryTimer = null;
        if (videoRef.value && isRtmpLive.value && !isInterrupted.value) {
          attachFlv(videoRef.value, url);
        }
      }, 1500);
      return;
    }
    const fallbackHls = (props.hlsUrl || '').trim();
    if (fallbackHls && fallbackHls !== url) {
      liveRetryCount = 0;
      attachHls(el, fallbackHls);
    } else {
      videoError.value = '实时拉流中断，请点击「刷新流」重试或等待主播恢复信号';
    }
  });
  void attemptPlay();
}

function attachHls(el: HTMLVideoElement, url: string) {
  destroyStreams();
  activeProtocol.value = 'hls';
  if (Hls.isSupported()) {
    hls = new Hls({
      enableWorker: true,
      lowLatencyMode: isRtmpLive.value,
    });
    hls.loadSource(url);
    hls.attachMedia(el);
    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      liveRetryCount = 0;
      if (props.mode === 'live' && !isRtmpLive.value) snapToLiveOffset();
      void attemptPlay();
    });
    hls.on(Hls.Events.ERROR, (_ev, data) => {
      if (data.fatal) {
        destroyStreams();
        if (isRtmpLive.value && !isInterrupted.value && liveRetryCount < 6) {
          liveRetryCount += 1;
          liveRetryTimer = setTimeout(() => {
            liveRetryTimer = null;
            if (videoRef.value && isRtmpLive.value && !isInterrupted.value) {
              attachHls(videoRef.value, url);
            }
          }, 2000);
          return;
        }
        videoError.value = 'HLS 直播流加载失败，请稍后点击刷新重试';
      }
    });
  } else {
    el.src = url;
    el.load();
  }
}

async function attemptPlay() {
  const el = videoRef.value;
  if (!el || !resolvedSource.value.url || isInterrupted.value) return;
  el.volume = volume.value;
  el.muted = isMuted.value;
  el.playbackRate = props.mode === 'replay' ? playbackRate.value : 1;
  try {
    await el.play();
    isPlaying.value = true;
    autoplayBlocked.value = false;
    mutedAutoplayNotice.value = false;
  } catch {
    // 桌面浏览器拦截有声自动播放时：先自动静音出画面，避免黑屏，并提示一键开声
    try {
      el.muted = true;
      isMuted.value = true;
      await el.play();
      isPlaying.value = true;
      autoplayBlocked.value = false;
      mutedAutoplayNotice.value = true;
    } catch {
      autoplayBlocked.value = true;
      isPlaying.value = false;
    }
  }
}

function onLoadedMetadata() {
  const el = videoRef.value;
  if (!el) return;
  duration.value = Number.isFinite(el.duration) ? el.duration : 0;
  if (el.videoWidth && el.videoHeight) {
    videoResolution.value = `${el.videoWidth}×${el.videoHeight}`;
  }
  if (props.mode === 'live' && !isRtmpLive.value) {
    snapToLiveOffset();
  }
  void attemptPlay();
}

function onVideoResize() {
  const el = videoRef.value;
  if (el && el.videoWidth && el.videoHeight) {
    videoResolution.value = `${el.videoWidth}×${el.videoHeight}`;
  }
}

function onTimeUpdate() {
  const el = videoRef.value;
  if (!el) return;
  currentTime.value = el.currentTime;
}

function onSeeking() {
  if (props.mode === 'live' && !isRtmpLive.value && !programmaticSeek) {
    snapToLiveOffset();
  }
}

function onEnded() {
  if (isRtmpLive.value) return;
  isPlaying.value = false;
  emit('ended');
}

function onPlay() {
  isPlaying.value = true;
  liveRetryCount = 0;
  videoError.value = '';
}

function onPause() {
  isPlaying.value = false;
}

function onVideoError() {
  if (resolvedSource.value.url && !isInterrupted.value) {
    videoError.value = '当前视频暂无法播放，请检查直播流地址或网络状态';
  }
}

function togglePlay() {
  const el = videoRef.value;
  if (!el) return;
  if (el.paused) {
    if (props.mode === 'live' && !isRtmpLive.value) snapToLiveOffset();
    void attemptPlay();
  } else {
    el.pause();
    isPlaying.value = false;
  }
}

let lastStageTapAt = 0;
let stageLikeComboUntil = 0;

function onVideoSurfaceClick(ev: MouseEvent) {
  // 直播状态下禁止点击画面直接暂停，防止观众误触误以为直播卡顿；
  // 若当前被浏览器静音或尚未起播，点击画面只触发开声或恢复播放；
  // 双击画面触发抖音风原地爆心点赞，并在短连击窗口内支持连续点击狂赞。
  if (props.mode === 'live') {
    if (mutedAutoplayNotice.value) {
      unmuteFromBanner();
    } else if (videoRef.value?.paused) {
      if (!isRtmpLive.value) snapToLiveOffset();
      void attemptPlay();
    }
    const nowMs = Date.now();
    if (nowMs <= stageLikeComboUntil || nowMs - lastStageTapAt <= 360) {
      stageLikeComboUntil = nowMs + 950;
      lastStageTapAt = nowMs;
      emit('stage-like', { clientX: ev.clientX, clientY: ev.clientY });
    } else {
      lastStageTapAt = nowMs;
    }
    return;
  }
  togglePlay();
}

function startFromOverlay() {
  isMuted.value = false;
  if (props.mode === 'live' && !isRtmpLive.value) snapToLiveOffset();
  void attemptPlay();
}

const effectiveVolumePct = computed(() => (isMuted.value ? 0 : Math.round(volume.value * 100)));

function applyPlayerVolume(val: number) {
  const clamped = Math.max(0, Math.min(1, Math.round(val * 100) / 100));
  volume.value = clamped;
  if (clamped > 0) {
    lastNonZeroVolume.value = clamped;
    isMuted.value = false;
    mutedAutoplayNotice.value = false;
  } else {
    isMuted.value = true;
  }
  persistPlayerVolume(clamped);
  if (videoRef.value) {
    videoRef.value.volume = clamped;
    videoRef.value.muted = isMuted.value;
  }
}

function openVolPopover() {
  if (volCloseTimer) {
    clearTimeout(volCloseTimer);
    volCloseTimer = null;
  }
  volPopoverOpen.value = true;
}

function scheduleCloseVolPopover() {
  if (volCloseTimer) clearTimeout(volCloseTimer);
  volCloseTimer = setTimeout(() => {
    volPopoverOpen.value = false;
    volCloseTimer = null;
  }, 160);
}

function unmuteFromBanner() {
  const target = volume.value > 0 ? volume.value : lastNonZeroVolume.value > 0 ? lastNonZeroVolume.value : 0.85;
  applyPlayerVolume(target);
}

function toggleMute() {
  const el = videoRef.value;
  if (!el) return;
  if (isMuted.value || volume.value === 0) {
    const restore = volume.value > 0 ? volume.value : lastNonZeroVolume.value > 0 ? lastNonZeroVolume.value : 0.85;
    applyPlayerVolume(restore);
  } else {
    lastNonZeroVolume.value = volume.value;
    isMuted.value = true;
    el.muted = true;
  }
}

function onVolumeChange(ev: Event) {
  applyPlayerVolume(Number((ev.target as HTMLInputElement).value));
}

function onVolumeWheel(ev: WheelEvent) {
  ev.preventDefault();
  const step = ev.deltaY < 0 ? 0.05 : -0.05;
  const base = isMuted.value ? 0 : volume.value;
  applyPlayerVolume(base + step);
}

function onReplaySeek(ev: Event) {
  if (props.mode !== 'replay') return;
  const el = videoRef.value;
  if (!el || !duration.value) return;
  const pct = Number((ev.target as HTMLInputElement).value);
  el.currentTime = (pct / 100) * duration.value;
  currentTime.value = el.currentTime;
}

function setSpeed(rate: number) {
  if (props.mode !== 'replay') return;
  playbackRate.value = rate;
  if (videoRef.value) {
    videoRef.value.playbackRate = rate;
  }
}

function getFullscreenElement(): Element | null {
  const doc = document as Document & { webkitFullscreenElement?: Element | null };
  return doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
}

async function toggleFullscreen() {
  const container = stageRef.value as (HTMLDivElement & {
    webkitRequestFullscreen?: () => Promise<void> | void;
  }) | null;
  const video = videoRef.value as (HTMLVideoElement & {
    webkitEnterFullscreen?: () => void;
    webkitExitFullscreen?: () => void;
    webkitDisplayingFullscreen?: boolean;
  }) | null;
  if (!container) return;

  // 1. 已处于网页伪全屏（iOS 微信 / 受限 WebView 横屏全屏）→ 直接退出
  if (isPseudoFullscreen.value) {
    isPseudoFullscreen.value = false;
    isFullscreen.value = false;
    return;
  }

  // 2. 已处于系统全屏 → 退出
  if (getFullscreenElement()) {
    const doc = document as Document & { webkitExitFullscreen?: () => Promise<void> | void };
    try {
      await (doc.exitFullscreen?.() ?? doc.webkitExitFullscreen?.());
    } catch {
      // ignore
    }
    return;
  }
  if (video?.webkitDisplayingFullscreen) {
    try {
      video.webkitExitFullscreen?.();
    } catch {
      // ignore
    }
    return;
  }

  // 3. 优先尝试标准 / WebKit 容器全屏（PC 桌面端与安卓浏览器/微信）
  const req = container.requestFullscreen?.bind(container) ?? container.webkitRequestFullscreen?.bind(container);
  if (req) {
    try {
      await req();
      if (getFullscreenElement()) return;
    } catch {
      // 某些移动端 WebView 会拒绝容器全屏，继续走下方兜底
    }
  }

  // 4. iPhone / 微信内置 WebView 终极兜底：网页全屏（竖屏看横屏直播时自动 90° 横屏铺满，保留弹幕与控制条）
  isPseudoFullscreen.value = true;
  isFullscreen.value = true;
}

function handleFullscreenChange() {
  const active = Boolean(getFullscreenElement());
  if (!active && !isPseudoFullscreen.value) {
    isFullscreen.value = false;
  } else if (active) {
    isPseudoFullscreen.value = false;
    isFullscreen.value = true;
  }
}

function handleFullscreenKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && isPseudoFullscreen.value) {
    isPseudoFullscreen.value = false;
    isFullscreen.value = false;
  }
}

function pushDanmaku(text: string, badge?: string | null) {
  danmakuRef.value?.push(text, badge);
}

defineExpose({ pushDanmaku });

watch(
  () => props.initialOffsetSeconds,
  (offset) => {
    liveBaseOffset = Number(offset || 0);
    liveStartWallMs = Date.now();
    if (props.mode === 'live' && !isRtmpLive.value) {
      snapToLiveOffset();
    }
  },
);

watch(
  () => [props.videoUrl, props.flvUrl, props.hlsUrl, props.httpRelayUrl, props.webrtcStream, props.mode, props.streamMode, props.pushStatus],
  () => {
    if (props.mode === 'live') {
      playbackRate.value = 1;
    }
    attachSource(false);
  },
);

onMounted(() => {
  attachSource(true);
  document.addEventListener('fullscreenchange', handleFullscreenChange);
  document.addEventListener('webkitfullscreenchange', handleFullscreenChange);
  document.addEventListener('keydown', handleFullscreenKeydown);
  syncTimer = setInterval(() => {
    if (props.mode === 'live' && !isRtmpLive.value && isPlaying.value) {
      snapToLiveOffset();
    }
  }, 6000);
});

onBeforeUnmount(() => {
  destroyStreams();
  if (syncTimer) clearInterval(syncTimer);
  if (volCloseTimer) clearTimeout(volCloseTimer);
  document.removeEventListener('fullscreenchange', handleFullscreenChange);
  document.removeEventListener('webkitfullscreenchange', handleFullscreenChange);
  document.removeEventListener('keydown', handleFullscreenKeydown);
});
</script>

<template>
  <div
    ref="stageRef"
    class="player-stage"
    :class="[
      layoutMode === 'portrait' ? 'stage-portrait' : 'stage-landscape',
      { 'stage-compact': compact, 'stage-pseudo-fullscreen': isPseudoFullscreen },
    ]"
  >
    <div class="video-frame">
      <video
        ref="videoRef"
        class="video-el"
        :class="{ 'is-live-surface': mode === 'live' }"
        :poster="posterUrl || undefined"
        playsinline
        webkit-playsinline
        x5-playsinline="true"
        x5-video-player-type="h5-page"
        x5-video-player-fullscreen="true"
        preload="auto"
        @loadedmetadata="onLoadedMetadata"
        @resize="onVideoResize"
        @timeupdate="onTimeUpdate"
        @play="onPlay"
        @pause="onPause"
        @seeking="onSeeking"
        @ended="onEnded"
        @error="onVideoError"
        @click="onVideoSurfaceClick"
        @dblclick.prevent
      />

      <DanmakuOverlay
        ref="danmakuRef"
        :config="danmakuConfig"
        :viewer-enabled="viewerDanmakuEnabled"
      />

      <!-- 共享屏幕直播信号中断重连蒙层 -->
      <div v-if="isInterrupted" class="stage-overlay">
        <div class="overlay-card reconnect-card">
          <div class="reconnect-ring" />
          <div class="overlay-title">主播信号暂时中断</div>
          <p class="overlay-desc">正在等待主播网络恢复并自动重连画面，您无需刷新页面。</p>
        </div>
      </div>

      <!-- 无视频流提示 -->
      <div v-else-if="!resolvedSource.url" class="stage-overlay">
        <div class="overlay-card">
          <div class="overlay-title">{{ isRtmpLive ? '等待主播共享画面' : '视频信号准备中' }}</div>
          <p class="overlay-desc">
            {{ isRtmpLive ? '等待主播开启屏幕共享，信号接入后将自动呈现画面。' : '管理员尚未配置本场直播视频地址，请稍候。' }}
          </p>
        </div>
      </div>

      <!-- 播放错误 -->
      <div v-else-if="videoError" class="stage-overlay">
        <div class="overlay-card">
          <div class="overlay-title">播放异常</div>
          <p class="overlay-desc">{{ videoError }}</p>
          <button class="btn btn-primary btn-sm" @click="attachSource(true)">刷新视频流</button>
        </div>
      </div>

      <!-- 浏览器拦截自动带声播放时的一键进入蒙层 -->
      <div v-else-if="autoplayBlocked" class="stage-overlay clickable" @click="startFromOverlay">
        <div class="play-cta">
          <div class="play-icon">▶</div>
          <div>{{ mode === 'live' ? '点击进入直播画面' : '点击播放精彩回放' }}</div>
        </div>
      </div>

      <!-- 自动静音出画时的悬浮一键开声提示 -->
      <button
        v-if="mutedAutoplayNotice && !autoplayBlocked && !isInterrupted"
        class="unmute-floating-btn"
        @click.stop="unmuteFromBanner"
      >
        🔇 已静音播放画面，点击开启声音
      </button>

      <!-- 底部影院控制栏 -->
      <div class="control-bar" @click.stop>
        <div v-if="mode === 'replay'" class="replay-progress-wrap">
          <input
            type="range"
            min="0"
            max="100"
            step="0.1"
            :value="progressPercent"
            class="replay-slider"
            aria-label="回放进度条"
            @input="onReplaySeek"
          />
        </div>

        <div class="controls-row">
          <div class="controls-left">
            <button class="ctrl-btn" :title="isPlaying ? '暂停' : '播放'" @click="togglePlay">
              {{ isPlaying ? '❚❚' : '▶' }}
            </button>
            <button v-if="isRtmpLive" class="ctrl-btn" title="刷新实时流" @click="attachSource(true)">
              ↻
            </button>
            <div
              class="vol-control-wrap"
              :class="{ open: volPopoverOpen }"
              @mouseenter="openVolPopover"
              @mouseleave="scheduleCloseVolPopover"
              @wheel="onVolumeWheel"
            >
              <button
                type="button"
                class="ctrl-btn vol-icon-btn"
                :title="isMuted || volume === 0 ? '取消静音（滚轮可调音量）' : `静音 · 当前音量 ${effectiveVolumePct}%（滚轮可调音量）`"
                :aria-label="isMuted || volume === 0 ? '取消静音' : '静音'"
                @click="toggleMute"
              >
                <!-- 静音 -->
                <svg v-if="isMuted || volume === 0" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                  <line x1="22" y1="9" x2="16" y2="15" />
                  <line x1="16" y1="9" x2="22" y2="15" />
                </svg>
                <!-- 低音量 -->
                <svg v-else-if="volume <= 0.5" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                  <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                </svg>
                <!-- 高音量 -->
                <svg v-else viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                  <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                  <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
                </svg>
              </button>

              <!-- B站/抖音网页版风格：向上弹出的竖向音量浮层 -->
              <div
                v-if="volPopoverOpen"
                class="vol-popover"
                @mouseenter="openVolPopover"
                @mouseleave="scheduleCloseVolPopover"
              >
                <span class="vol-pct tabular-nums">{{ effectiveVolumePct }}%</span>
                <div class="vol-v-wrap">
                  <div class="vol-v-track">
                    <div class="vol-v-fill" :style="{ height: `${effectiveVolumePct}%` }" />
                    <div class="vol-v-thumb" :style="{ bottom: `calc(${effectiveVolumePct}% - 6px)` }" />
                  </div>
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.01"
                    :value="isMuted ? 0 : volume"
                    class="vol-v-input"
                    aria-label="播放音量"
                    @input="onVolumeChange"
                  />
                </div>
              </div>
            </div>
            <span v-if="mode === 'live'" class="live-sync-tag" :class="{ interrupted: isInterrupted }">
              <span class="live-dot" /> {{ liveBadgeLabel }}
              <span v-if="videoResolution" class="res-tag tabular-nums">{{ videoResolution }}</span>
            </span>
            <span v-else class="time-readout tabular-nums">
              {{ formatDuration(currentTime) }} / {{ formatDuration(duration) }}
            </span>
          </div>

          <div class="controls-right">
            <div v-if="mode === 'replay'" class="speed-group">
              <button
                v-for="r in speedOptions"
                :key="r"
                class="speed-btn"
                :class="{ active: playbackRate === r }"
                @click="setSpeed(r)"
              >
                {{ r }}x
              </button>
            </div>
            <button
              v-if="danmakuConfig.enabled"
              class="ctrl-pill"
              :class="{ active: viewerDanmakuEnabled }"
              @click="emit('toggle-danmaku')"
            >
              弹幕 {{ viewerDanmakuEnabled ? '开' : '关' }}
            </button>
            <button class="ctrl-btn" :title="isFullscreen ? '退出全屏' : '全屏'" @click="toggleFullscreen">
              {{ isFullscreen ? '⤢' : '⛶' }}
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.player-stage {
  position: relative;
  width: 100%;
  height: 100%;
  background: radial-gradient(circle at center, #141c2f 0%, #050810 100%);
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}
.player-stage.stage-pseudo-fullscreen {
  position: fixed !important;
  inset: 0 !important;
  width: 100vw !important;
  height: 100dvh !important;
  z-index: 9999 !important;
  background: #000 !important;
}
/* 竖屏手机看横屏直播点全屏时，自动旋转 90° 横屏铺满整个屏幕 */
@media (orientation: portrait) {
  .player-stage.stage-landscape.stage-pseudo-fullscreen {
    inset: auto !important;
    top: 50% !important;
    left: 50% !important;
    width: 100dvh !important;
    height: 100vw !important;
    transform: translate(-50%, -50%) rotate(90deg);
    transform-origin: center center;
  }
}
.video-frame {
  position: relative;
  width: 100%;
  height: 100%;
  background: #000;
  display: flex;
  align-items: center;
  justify-content: center;
}
.stage-portrait .video-frame {
  width: auto;
  max-width: 100%;
  aspect-ratio: 9 / 16;
  height: 100%;
  box-shadow: 0 0 60px rgba(0, 0, 0, 0.75);
}
.video-el {
  width: 100%;
  height: 100%;
  object-fit: contain;
  background: #000;
  cursor: pointer;
}
.video-el.is-live-surface {
  cursor: default;
}
.stage-overlay {
  position: absolute;
  inset: 0;
  z-index: 10;
  background: rgba(6, 10, 18, 0.68);
  backdrop-filter: blur(5px);
  display: flex;
  align-items: center;
  justify-content: center;
}
.stage-overlay.clickable {
  cursor: pointer;
}
.overlay-card {
  text-align: center;
  padding: 20px 24px;
  margin: 0 12px;
  border-radius: 14px;
  background: rgba(17, 23, 38, 0.94);
  border: 1px solid rgba(255, 255, 255, 0.14);
  max-width: min(380px, calc(100% - 24px));
}
.reconnect-card {
  border-color: rgba(245, 158, 11, 0.45);
}
.reconnect-ring {
  width: 34px;
  height: 34px;
  border-radius: 50%;
  border: 3px solid rgba(245, 158, 11, 0.25);
  border-top-color: #f59e0b;
  margin: 0 auto 12px;
  animation: spin 1s linear infinite;
}
@keyframes spin {
  to { transform: rotate(360deg); }
}
.overlay-title {
  font-size: 16px;
  font-weight: 600;
  margin-bottom: 8px;
}
.overlay-desc {
  margin: 0 0 14px;
  color: var(--text-secondary);
  font-size: 13px;
}
.play-cta {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  color: #fff;
  font-weight: 600;
  font-size: 15px;
}
.play-icon {
  width: 64px;
  height: 64px;
  border-radius: 50%;
  background: linear-gradient(135deg, #ff5a1f, #e84412);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 24px;
  padding-left: 4px;
  box-shadow: 0 12px 32px rgba(255, 90, 31, 0.45);
}
.unmute-floating-btn {
  position: absolute;
  top: 16px;
  right: 16px;
  z-index: 15;
  padding: 7px 14px;
  border-radius: 999px;
  border: 1px solid rgba(255, 90, 31, 0.65);
  background: rgba(9, 13, 22, 0.88);
  color: #fff;
  font-size: 12px;
  font-weight: 600;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
}
.unmute-floating-btn:hover {
  background: var(--accent);
}
.control-bar {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 12;
  padding: 26px 16px 12px;
  background: linear-gradient(to top, rgba(4, 7, 15, 0.92) 0%, rgba(4, 7, 15, 0.5) 60%, transparent 100%);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.replay-progress-wrap {
  width: 100%;
  display: flex;
  align-items: center;
}
.replay-slider {
  width: 100%;
  accent-color: #ff5a1f;
  height: 4px;
  cursor: pointer;
}
.controls-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.controls-left,
.controls-right {
  display: flex;
  align-items: center;
  gap: 10px;
}
.ctrl-btn {
  background: rgba(255, 255, 255, 0.1);
  border: 1px solid rgba(255, 255, 255, 0.12);
  color: #fff;
  width: 32px;
  height: 32px;
  border-radius: 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
}
.ctrl-btn:hover {
  background: rgba(255, 255, 255, 0.18);
}
.vol-control-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
}
.vol-popover {
  position: absolute;
  left: 50%;
  bottom: calc(100% + 10px);
  transform: translateX(-50%);
  width: 40px;
  padding: 10px 0 12px;
  border-radius: 10px;
  background: rgba(15, 20, 32, 0.92);
  border: 1px solid rgba(255, 255, 255, 0.14);
  backdrop-filter: blur(12px);
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.5);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  z-index: 25;
}
.vol-popover::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  top: 100%;
  height: 12px;
}
.vol-pct {
  font-size: 11px;
  font-weight: 600;
  color: #f8fafc;
  line-height: 1;
}
.vol-v-wrap {
  position: relative;
  width: 24px;
  height: 92px;
  display: flex;
  align-items: center;
  justify-content: center;
}
.vol-v-track {
  position: relative;
  width: 4px;
  height: 92px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.22);
}
.vol-v-fill {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  border-radius: 999px;
  background: #ff5a1f;
}
.vol-v-thumb {
  position: absolute;
  left: 50%;
  width: 12px;
  height: 12px;
  transform: translateX(-50%);
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 1px 6px rgba(0, 0, 0, 0.45);
  pointer-events: none;
}
.vol-v-input {
  position: absolute;
  width: 92px;
  height: 24px;
  transform: rotate(-90deg);
  margin: 0;
  opacity: 0;
  cursor: pointer;
  z-index: 2;
}
.live-sync-tag {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: #fca5a5;
  font-weight: 600;
}
.live-sync-tag.interrupted {
  color: #fcd34d;
}
.res-tag {
  padding: 1px 6px;
  border-radius: 4px;
  background: rgba(255, 255, 255, 0.12);
  color: #e2e8f0;
  font-size: 11px;
  font-weight: 500;
}
.time-readout {
  font-size: 12px;
  color: #cbd5e1;
}
.speed-group {
  display: inline-flex;
  background: rgba(255, 255, 255, 0.08);
  border-radius: 8px;
  padding: 2px;
  gap: 2px;
}
.speed-btn {
  border: none;
  background: transparent;
  color: #cbd5e1;
  padding: 3px 7px;
  border-radius: 6px;
  font-size: 11px;
  font-weight: 600;
}
.speed-btn.active {
  background: var(--accent);
  color: #fff;
}
.ctrl-pill {
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(255, 255, 255, 0.08);
  color: #cbd5e1;
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 500;
}
.ctrl-pill.active {
  border-color: rgba(255, 90, 31, 0.65);
  background: rgba(255, 90, 31, 0.22);
  color: #fff;
}
.stage-portrait .control-bar {
  padding: 18px 10px 8px;
}
.stage-portrait .vol-slider,
.stage-portrait .res-tag {
  display: none;
}
.stage-portrait .controls-row {
  gap: 6px;
}
.stage-portrait .controls-left,
.stage-portrait .controls-right {
  gap: 6px;
}
.stage-portrait .ctrl-btn {
  width: 28px;
  height: 28px;
  font-size: 12px;
}
.stage-portrait .live-sync-tag {
  font-size: 11px;
}
.stage-compact .control-bar {
  padding: 16px 10px 8px;
}
.stage-compact .vol-slider {
  display: none;
}
.stage-compact .controls-row {
  gap: 6px;
}
.stage-compact .controls-left,
.stage-compact .controls-right {
  gap: 6px;
}
.stage-compact .ctrl-btn {
  width: 28px;
  height: 28px;
  font-size: 12px;
}
.stage-compact .ctrl-pill {
  padding: 3px 8px;
  font-size: 11px;
}
.stage-compact .live-sync-tag,
.stage-compact .time-readout {
  font-size: 11px;
}
.stage-compact .overlay-card {
  padding: 12px 16px;
}
.stage-compact .overlay-title {
  font-size: 14px;
  margin-bottom: 4px;
}
.stage-compact .overlay-desc {
  font-size: 12px;
  margin-bottom: 10px;
}
@media (max-width: 768px) {
  .vol-slider,
  .res-tag {
    display: none;
  }
  .control-bar {
    padding: 18px 10px 8px;
  }
  .controls-row {
    gap: 6px;
  }
  .controls-left,
  .controls-right {
    gap: 6px;
  }
}
</style>
