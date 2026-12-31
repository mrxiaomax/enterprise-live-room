<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { onBeforeRouteLeave, useRoute } from 'vue-router';

import {
  API_BASE,
  ApiError,
  apiRequest,
  buildInviteNoticeText,
  copyToClipboard,
  formatDuration,
} from '../api/client';
import BrandLogo from '../components/BrandLogo.vue';
import StudioFloatingChat from '../components/StudioFloatingChat.vue';
import ThemeToggleBtn from '../components/ThemeToggleBtn.vue';
import UserAvatar from '../components/UserAvatar.vue';
import { resolveBackTarget, withFromQuery } from '../composables/useBackNavigation';
import { useSiteBrand } from '../composables/useSiteBrand';
import { useToast } from '../composables/useToast';
import type { ActiveBroadcasterInfo, AdminLiveRoom, LiveMessageItem } from '../types';

const route = useRoute();
const toast = useToast();
const { siteBrand, loadSiteBrand } = useSiteBrand();

const roomCode = computed(() => String(route.params.roomCode || ''));
const guestToken = computed(() => (typeof route.query.token === 'string' ? route.query.token.trim() : ''));
const studioBackTarget = computed(() =>
  resolveBackTarget(route.query.from, {
    path: room.value ? `/admin/console/${room.value.id}` : '/admin/console',
    label: '← 返回控场台',
    title: '返回实时控场台',
  }),
);

const loading = ref(true);
const authError = ref('');
const actor = ref<{ kind: 'super' | 'operator' | 'guest'; id?: string; display_name: string; badge_label: '主持人' | '助教' } | null>(null);
const room = ref<AdminLiveRoom | null>(null);
const activeBroadcaster = ref<ActiveBroadcasterInfo | null>(null);
const canForceTakeover = ref(false);
const studioSessionId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
  ? `st_${crypto.randomUUID()}`
  : `st_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

const isLockedByOther = computed(() => {
  if (isLive.value || !activeBroadcaster.value || !actor.value) return false;
  if (actor.value.id && activeBroadcaster.value.actor_id) {
    return !(
      activeBroadcaster.value.actor_kind === actor.value.kind &&
      activeBroadcaster.value.actor_id === actor.value.id
    );
  }
  return activeBroadcaster.value.display_name !== actor.value.display_name;
});
const transportMode = ref<'aliyun_rtmp_bridge' | 'aliyun_rts' | 'local_webrtc'>('local_webrtc');
const whipPushUrl = ref('');
const messages = ref<LiveMessageItem[]>([]);
const chatInput = ref('');
const displayOnline = ref<number | null>(null);
const displayLike = ref<number | null>(null);
const floatingChatRef = ref<InstanceType<typeof StudioFloatingChat> | null>(null);
const floatingChatOpen = ref(false);

// 采集与合成状态
const STUDIO_SYS_VOL_KEY = 'live_live_studio_sys_vol';
const STUDIO_MIC_VOL_KEY = 'live_live_studio_mic_vol';

function readStoredVolume(key: string, fallback: number, max: number): number {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw != null) {
      const n = Number(raw);
      if (Number.isFinite(n)) return Math.max(0, Math.min(max, Math.round(n)));
    }
  } catch {
    // ignore
  }
  return fallback;
}

function saveStoredVolume(key: string, val: number) {
  try {
    window.localStorage.setItem(key, String(Math.round(val)));
  } catch {
    // ignore
  }
}

const shareSystemAudio = ref(true);
const hasSystemAudio = ref(false);
const systemAudioMuted = ref(false);
const systemAudioVolume = ref(readStoredVolume(STUDIO_SYS_VOL_KEY, 80, 100));
const lastSysVolume = ref(systemAudioVolume.value > 0 ? systemAudioVolume.value : 80);
const sysAudioLevel = ref(0);
const audioWarningDismissed = ref(false);
const micEnabled = ref(true);
const hasMicTrack = ref(false);
const micMuted = ref(false);
const micVolume = ref(readStoredVolume(STUDIO_MIC_VOL_KEY, 100, 150));
const lastMicVolume = ref(micVolume.value > 0 ? micVolume.value : 100);
const micAudioLevel = ref(0);
const openMixerChannel = ref<'sys' | 'mic' | null>(null);
const showMoreSettings = ref(false);
let mixerCloseTimer: ReturnType<typeof setTimeout> | null = null;
const pipPosition = ref<'off' | 'bottom-right' | 'top-right'>('off');
const qualityMode = ref<'original' | 'hd1080'>('original');
const pushDelaySeconds = ref(0);
const customDelayInput = ref(0);
const actualResolution = ref('');

const hasNonDefaultSettings = computed(
  () => qualityMode.value !== 'original' || pipPosition.value !== 'off' || pushDelaySeconds.value > 0,
);

const hasScreen = ref(false);
const isLive = ref(false);
const isPaused = ref(false);
const recordEnabled = ref(true);
const isRecording = ref(false);
const startingBroadcast = ref(false);
const endingBroadcast = ref(false);
const sendingChat = ref(false);
const uploadingRecording = ref(false);
const liveSeconds = ref(0);
const connectedViewerPeers = ref(0);

const previewVideoRef = ref<HTMLVideoElement | null>(null);
const chatListRef = ref<HTMLDivElement | null>(null);

let screenStream: MediaStream | null = null;
let micStream: MediaStream | null = null;
let camStream: MediaStream | null = null;
let outgoingStream: MediaStream | null = null;

// Canvas 合成器（仅开启画中画时启用，用 setInterval 驱动确保切到 PPT 等后台窗口不掉帧）
let compCanvas: HTMLCanvasElement | null = null;
let compTimer: ReturnType<typeof setInterval> | null = null;
let screenHiddenVideo: HTMLVideoElement | null = null;
let camHiddenVideo: HTMLVideoElement | null = null;
let canvasStream: MediaStream | null = null;

// Web Audio 混音器（合并系统声音 + 麦克风，支持静音瞬间生效与实时音量表）
let audioCtx: AudioContext | null = null;
let sysGainNode: GainNode | null = null;
let micGainNode: GainNode | null = null;
let sysAnalyser: AnalyserNode | null = null;
let micAnalyser: AnalyserNode | null = null;
let audioMeterTimer: ReturnType<typeof setInterval> | null = null;

// 推流与录制
let sse: EventSource | null = null;
let liveTimer: ReturnType<typeof setInterval> | null = null;
let whipPc: RTCPeerConnection | null = null;
const viewerPeers = new Map<string, RTCPeerConnection>();
const pendingViewerIce = new Map<string, RTCIceCandidateInit[]>();

let mediaRecorder: MediaRecorder | null = null;
let recordedChunks: Blob[] = [];
let recordStartMs = 0;
let relayChunkSeq = 0;
let relayUploadChain: Promise<void> = Promise.resolve();

// AI 实时暖场静默语音采集（仅在控场台开启 AI 实时暖场且直播中自动运行）
let asrAudioCtx: AudioContext | null = null;
let asrSourceNode: MediaStreamAudioSourceNode | null = null;
let asrProcessorNode: ScriptProcessorNode | null = null;
let asrZeroGain: GainNode | null = null;
let asrPcmChunks: Int16Array[] = [];
let asrPcmSamples = 0;

function stopAsrCapture() {
  try {
    asrProcessorNode?.disconnect();
    asrSourceNode?.disconnect();
    asrZeroGain?.disconnect();
  } catch {
    // ignore
  }
  asrProcessorNode = null;
  asrSourceNode = null;
  asrZeroGain = null;
  if (asrAudioCtx) {
    void asrAudioCtx.close().catch(() => {});
    asrAudioCtx = null;
  }
  asrPcmChunks = [];
  asrPcmSamples = 0;
}

function downsampleTo16kInt16(input: Float32Array, inputSampleRate: number): Int16Array {
  const targetRate = 16000;
  if (inputSampleRate <= targetRate) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i += 1) {
      const s = Math.max(-1, Math.min(1, input[i] ?? 0));
      out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
    }
    return out;
  }
  const ratio = inputSampleRate / targetRate;
  const newLen = Math.floor(input.length / ratio);
  const out = new Int16Array(newLen);
  for (let i = 0; i < newLen; i += 1) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    let count = 0;
    for (let j = start; j < end; j += 1) {
      sum += input[j] ?? 0;
      count += 1;
    }
    const sample = Math.max(-1, Math.min(1, count > 0 ? sum / count : 0));
    out[i] = sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff);
  }
  return out;
}

function flushAsrPcmBuffer() {
  if (asrPcmSamples <= 0 || !isLive.value || isPaused.value || !room.value?.ai_warmup_enabled) {
    asrPcmChunks = [];
    asrPcmSamples = 0;
    return;
  }
  const merged = new Int16Array(asrPcmSamples);
  let offset = 0;
  for (const chunk of asrPcmChunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  asrPcmChunks = [];
  asrPcmSamples = 0;

  const bytes = new Uint8Array(merged.buffer, merged.byteOffset, merged.byteLength);
  void fetch(`${API_BASE}/live/studio/${encodeURIComponent(roomCode.value)}/asr-chunk`, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/octet-stream',
      ...studioHeaders(),
    },
    body: bytes,
  }).catch(() => {});
}

function syncAsrCapture() {
  const shouldRun = Boolean(
    isLive.value &&
      !isPaused.value &&
      room.value?.ai_warmup_enabled &&
      outgoingStream &&
      outgoingStream.getAudioTracks().length > 0,
  );
  if (!shouldRun) {
    stopAsrCapture();
    return;
  }
  if (asrAudioCtx) return;
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx();
    const audioOnly = new MediaStream(outgoingStream!.getAudioTracks());
    const source = ctx.createMediaStreamSource(audioOnly);
    const processor = ctx.createScriptProcessor(4096, 1, 1);
    const zeroGain = ctx.createGain();
    zeroGain.gain.value = 0;

    processor.onaudioprocess = (ev) => {
      if (!isLive.value || isPaused.value || !room.value?.ai_warmup_enabled) return;
      const channelData = ev.inputBuffer.getChannelData(0);
      const pcm = downsampleTo16kInt16(channelData, ctx.sampleRate);
      asrPcmChunks.push(pcm);
      asrPcmSamples += pcm.length;
      if (asrPcmSamples >= 16000) {
        flushAsrPcmBuffer();
      }
    };

    source.connect(processor);
    processor.connect(zeroGain);
    zeroGain.connect(ctx.destination);

    asrAudioCtx = ctx;
    asrSourceNode = source;
    asrProcessorNode = processor;
    asrZeroGain = zeroGain;
  } catch {
    stopAsrCapture();
  }
}

function studioHeaders(): Record<string, string> {
  return guestToken.value ? { 'x-live-studio-token': guestToken.value } : {};
}

function scrollChatBottom() {
  void nextTick(() => {
    const el = chatListRef.value;
    if (el) el.scrollTop = el.scrollHeight;
  });
}

function stopCompositor() {
  if (compTimer) {
    clearInterval(compTimer);
    compTimer = null;
  }
  if (canvasStream) {
    canvasStream.getTracks().forEach((t) => t.stop());
    canvasStream = null;
  }
  if (screenHiddenVideo) {
    screenHiddenVideo.srcObject = null;
    screenHiddenVideo = null;
  }
  if (camHiddenVideo) {
    camHiddenVideo.srcObject = null;
    camHiddenVideo = null;
  }
  compCanvas = null;
}

async function ensureCameraStream(): Promise<MediaStream | null> {
  if (camStream && camStream.getVideoTracks().some((t) => t.readyState === 'live')) {
    return camStream;
  }
  try {
    camStream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 24 } },
      audio: false,
    });
    return camStream;
  } catch {
    toast.error('未检测到可用摄像头或权限被拒绝，已关闭画中画');
    pipPosition.value = 'off';
    return null;
  }
}

async function ensureMicStream(): Promise<MediaStream | null> {
  if (!micEnabled.value) {
    hasMicTrack.value = false;
    return null;
  }
  if (micStream && micStream.getAudioTracks().some((t) => t.readyState === 'live')) {
    hasMicTrack.value = true;
    return micStream;
  }
  try {
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    });
    hasMicTrack.value = micStream.getAudioTracks().some((t) => t.readyState === 'live');
    return micStream;
  } catch {
    toast.info('未获取到麦克风，将继续以纯画面/系统声音开播');
    micEnabled.value = false;
    hasMicTrack.value = false;
    return null;
  }
}

function stopAudioGraph() {
  if (audioMeterTimer) {
    clearInterval(audioMeterTimer);
    audioMeterTimer = null;
  }
  sysAnalyser = null;
  micAnalyser = null;
  sysGainNode = null;
  micGainNode = null;
  sysAudioLevel.value = 0;
  micAudioLevel.value = 0;
  if (audioCtx) {
    void audioCtx.close().catch(() => {});
    audioCtx = null;
  }
}

function measureAnalyserLevel(analyser: AnalyserNode | null): number {
  if (!analyser) return 0;
  const buf = new Uint8Array(analyser.fftSize);
  analyser.getByteTimeDomainData(buf);
  let peak = 0;
  for (let i = 0; i < buf.length; i += 1) {
    const v = Math.abs(buf[i]! - 128) / 128;
    if (v > peak) peak = v;
  }
  return Math.min(100, Math.round(peak * 220));
}

async function rebuildAudioTrack(): Promise<MediaStreamTrack | null> {
  const sysTracks = screenStream ? screenStream.getAudioTracks().filter((t) => t.readyState === 'live') : [];
  const micTracks = micStream ? micStream.getAudioTracks().filter((t) => t.readyState === 'live') : [];
  hasSystemAudio.value = sysTracks.length > 0;
  hasMicTrack.value = micTracks.length > 0;

  stopAudioGraph();
  if (!sysTracks.length && !micTracks.length) return null;

  try {
    const ctx = new AudioContext();
    audioCtx = ctx;
    if (ctx.state === 'suspended') {
      await ctx.resume().catch(() => {});
    }
    const dest = ctx.createMediaStreamDestination();

    // 混音总输出前串联柔和防削波限幅器，防止系统声音 + 麦克风叠加时出现数字削波爆音
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -3;
    limiter.knee.value = 6;
    limiter.ratio.value = 12;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.15;
    limiter.connect(dest);

    if (sysTracks.length) {
      const sysSrc = ctx.createMediaStreamSource(new MediaStream([sysTracks[0]!]));
      const gain = ctx.createGain();
      gain.gain.value = systemAudioMuted.value ? 0 : systemAudioVolume.value / 100;
      sysGainNode = gain;
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      sysAnalyser = analyser;
      sysSrc.connect(gain);
      gain.connect(analyser);
      analyser.connect(limiter);
    }
    if (micTracks.length) {
      const micSrc = ctx.createMediaStreamSource(new MediaStream([micTracks[0]!]));
      // 85Hz 高通滤波器：切掉 3.5mm 模拟麦克风口的 50Hz/60Hz 交流电流哼声与低频风噪，同时保留完整人声
      const highpass = ctx.createBiquadFilter();
      highpass.type = 'highpass';
      highpass.frequency.value = 85;
      highpass.Q.value = 0.707;
      const gain = ctx.createGain();
      gain.gain.value = micMuted.value ? 0 : micVolume.value / 100;
      micGainNode = gain;
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      micAnalyser = analyser;
      micSrc.connect(highpass);
      highpass.connect(gain);
      gain.connect(analyser);
      analyser.connect(limiter);
    }

    audioMeterTimer = setInterval(() => {
      sysAudioLevel.value = systemAudioMuted.value ? 0 : measureAnalyserLevel(sysAnalyser);
      micAudioLevel.value = micMuted.value ? 0 : measureAnalyserLevel(micAnalyser);
    }, 120);

    // 若浏览器策略仍将 AudioContext 挂起，直接回退透传原始音轨，避免混音器输出纯静音
    if (ctx.state !== 'running') {
      return sysTracks[0] ?? micTracks[0] ?? null;
    }
    return dest.stream.getAudioTracks()[0] ?? sysTracks[0] ?? micTracks[0] ?? null;
  } catch {
    return sysTracks[0] ?? micTracks[0] ?? null;
  }
}

function qualityProfile() {
  if (qualityMode.value === 'original') {
    return {
      maxBitrate: 12_000_000,
      startBitrateKbps: 6000,
      minBitrateKbps: 4000,
      maxBitrateKbps: 14000,
      recorderBitsPerSecond: 10_000_000,
      maxWidth: 3840,
      maxHeight: 2160,
      maxFps: 30,
    };
  }
  return {
    maxBitrate: 5_000_000,
    startBitrateKbps: 3000,
    minBitrateKbps: 2000,
    maxBitrateKbps: 6000,
    recorderBitsPerSecond: 5_000_000,
    maxWidth: 1920,
    maxHeight: 1080,
    maxFps: 30,
  };
}

/** 强制开启 1:1 原画编码：优先 VP9/H.264、禁止分辨率降采样、抬高起始与最大码率 */
function boostVideoSdpBitrate(sdp: string): string {
  const prof = qualityProfile();
  const lines = sdp.split(/\r?\n/);
  const out: string[] = [];
  let inVideo = false;
  let addedBandwidth = false;

  for (let i = 0; i < lines.length; i += 1) {
    let line = lines[i]!;
    if (line.startsWith('m=video')) {
      inVideo = true;
      addedBandwidth = false;
      out.push(line);
      continue;
    }
    if (line.startsWith('m=')) {
      inVideo = false;
    }
    if (inVideo && line.startsWith('c=IN') && !addedBandwidth) {
      out.push(line);
      out.push(`b=AS:${prof.maxBitrateKbps}`);
      addedBandwidth = true;
      continue;
    }
    if (inVideo && line.startsWith('a=fmtp:')) {
      // 严禁改写 RTX 重传通道（包含 apt=）的 fmtp 行，否则桌面端 Chrome 会拒绝 SDP 或导致解码失败
      if (!line.includes('apt=') && !line.includes('x-google-max-bitrate')) {
        line = `${line};x-google-start-bitrate=${prof.startBitrateKbps};x-google-min-bitrate=${prof.minBitrateKbps};x-google-max-bitrate=${prof.maxBitrateKbps}`;
      }
    }
    out.push(line);
  }
  return out.join('\r\n');
}

function preferHighSharpnessCodecs(pc: RTCPeerConnection) {
  if (typeof RTCRtpSender === 'undefined' || !RTCRtpSender.getCapabilities) return;
  const caps = RTCRtpSender.getCapabilities('video');
  if (!caps?.codecs?.length) return;
  // 屏幕文字/PPT 锐度排序：VP9（原生屏幕内容编码工具）> H.264 > AV1 > VP8
  const rank = (mime: string) => {
    const m = mime.toLowerCase();
    if (m === 'video/vp9') return 0;
    if (m === 'video/h264') return 1;
    if (m === 'video/av1') return 2;
    if (m === 'video/vp8') return 3;
    return 4;
  };
  const sorted = [...caps.codecs].sort((a, b) => rank(a.mimeType) - rank(b.mimeType));
  for (const transceiver of pc.getTransceivers()) {
    if (transceiver.sender.track?.kind === 'video' && typeof transceiver.setCodecPreferences === 'function') {
      try {
        transceiver.setCodecPreferences(sorted);
      } catch {
        // ignore unsupported codec combinations
      }
    }
  }
}

async function applyHighClaritySenderParams(pc: RTCPeerConnection) {
  const prof = qualityProfile();
  for (const sender of pc.getSenders()) {
    if (sender.track?.kind !== 'video') continue;
    try {
      const params = sender.getParameters();
      if (!params.encodings || params.encodings.length === 0) {
        params.encodings = [{}];
      }
      // 严禁缩放分辨率（scaleResolutionDownBy = 1），宁可轻微降帧也绝不糊文字
      params.degradationPreference = 'maintain-resolution';
      params.encodings[0] = {
        ...params.encodings[0],
        maxBitrate: prof.maxBitrate,
        maxFramerate: prof.maxFps,
        scaleResolutionDownBy: 1.0,
        priority: 'high',
        networkPriority: 'high',
      };
      await sender.setParameters(params);
    } catch {
      // fallback silently if browser rejects optional fields
    }
  }
}

function applyTrackDetailHint(track: MediaStreamTrack | null | undefined) {
  if (!track) return;
  try {
    // 告知浏览器编码器这是高细节文字/界面屏幕画面，启用屏幕内容锐化模式
    if ('contentHint' in track) {
      (track as MediaStreamTrack & { contentHint: string }).contentHint = 'detail';
    }
  } catch {
    // ignore
  }
}

async function rebuildVideoTrack(): Promise<MediaStreamTrack | null> {
  stopCompositor();
  if (!screenStream) return null;
  const rawScreenTrack = screenStream.getVideoTracks().find((t) => t.readyState === 'live');
  if (!rawScreenTrack) return null;
  applyTrackDetailHint(rawScreenTrack);

  const settings = rawScreenTrack.getSettings();
  if (settings.width && settings.height) {
    actualResolution.value = `${settings.width}×${settings.height}`;
  }

  // 不开摄像头画中画时直接透传 1:1 原始屏幕流：零合成损耗、原生像素级锐利
  if (pipPosition.value === 'off') {
    return rawScreenTrack;
  }

  const cam = await ensureCameraStream();
  if (!cam) return rawScreenTrack;

  const sv = document.createElement('video');
  sv.muted = true;
  sv.playsInline = true;
  sv.srcObject = new MediaStream([rawScreenTrack]);
  await sv.play().catch(() => {});

  const cv = document.createElement('video');
  cv.muted = true;
  cv.playsInline = true;
  cv.srcObject = cam;
  await cv.play().catch(() => {});

  // 按真实屏幕像素 1:1 创建画布（最高支持 2560×1440 / 原生 1080P），绝不压成 720P
  const prof = qualityProfile();
  const nativeW = sv.videoWidth || settings.width || 1920;
  const nativeH = sv.videoHeight || settings.height || 1080;
  const clampScale = Math.min(1, prof.maxWidth / nativeW, prof.maxHeight / nativeH);
  const canvasW = Math.max(2, Math.round((nativeW * clampScale) / 2) * 2);
  const canvasH = Math.max(2, Math.round((nativeH * clampScale) / 2) * 2);

  const canvas = document.createElement('canvas');
  canvas.width = canvasW;
  canvas.height = canvasH;
  actualResolution.value = `${canvasW}×${canvasH}`;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) return rawScreenTrack;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  compCanvas = canvas;
  screenHiddenVideo = sv;
  camHiddenVideo = cv;

  const drawFrame = () => {
    // 屏幕分辨率变化时动态保持 1:1 尺寸
    if (sv.videoWidth > 0 && sv.videoHeight > 0) {
      const targetScale = Math.min(1, prof.maxWidth / sv.videoWidth, prof.maxHeight / sv.videoHeight);
      const nextW = Math.max(2, Math.round((sv.videoWidth * targetScale) / 2) * 2);
      const nextH = Math.max(2, Math.round((sv.videoHeight * targetScale) / 2) * 2);
      if (canvas.width !== nextW || canvas.height !== nextH) {
        canvas.width = nextW;
        canvas.height = nextH;
        actualResolution.value = `${nextW}×${nextH}`;
      }
      ctx.drawImage(sv, 0, 0, canvas.width, canvas.height);
    } else {
      ctx.fillStyle = '#050810';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }

    // 绘制讲师摄像头小窗画中画（按画布宽度等比例缩放）
    if (cv.videoWidth > 0 && cv.videoHeight > 0 && pipPosition.value !== 'off') {
      const pw = Math.round(canvas.width * 0.18);
      const ph = Math.round((pw * 9) / 16);
      const pad = Math.round(canvas.width * 0.016);
      const px = canvas.width - pw - pad;
      const py = pipPosition.value === 'top-right' ? pad : canvas.height - ph - pad;

      ctx.save();
      ctx.beginPath();
      ctx.roundRect(px, py, pw, ph, 12);
      ctx.clip();
      ctx.drawImage(cv, px, py, pw, ph);
      ctx.restore();

      ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
      ctx.lineWidth = Math.max(2, Math.round(canvas.width / 720));
      ctx.beginPath();
      ctx.roundRect(px, py, pw, ph, 12);
      ctx.stroke();
    }
  };

  drawFrame();
  compTimer = setInterval(drawFrame, 33);
  canvasStream = canvas.captureStream(30);
  const outTrack = canvasStream.getVideoTracks()[0] ?? rawScreenTrack;
  applyTrackDetailHint(outTrack);
  return outTrack;
}

async function rebuildOutgoingStream() {
  const videoTrack = await rebuildVideoTrack();
  const audioTrack = await rebuildAudioTrack();
  const tracks: MediaStreamTrack[] = [];
  if (videoTrack) tracks.push(videoTrack);
  if (audioTrack) tracks.push(audioTrack);
  outgoingStream = new MediaStream(tracks);

  if (previewVideoRef.value) {
    previewVideoRef.value.srcObject = outgoingStream;
    void previewVideoRef.value.play().catch(() => {});
  }

  // 热更新所有已连接的观众 WebRTC 发送轨道与 WHIP 轨道（不中断直播，并保持高码率不降分辨率）
  const syncPeer = (pc: RTCPeerConnection) => {
    for (const sender of pc.getSenders()) {
      if (sender.track?.kind === 'video' && videoTrack) {
        void sender.replaceTrack(videoTrack).then(() => applyHighClaritySenderParams(pc)).catch(() => {});
      }
      if (sender.track?.kind === 'audio' && audioTrack) {
        void sender.replaceTrack(audioTrack).catch(() => {});
      }
    }
  };
  for (const pc of viewerPeers.values()) syncPeer(pc);
  if (whipPc) syncPeer(whipPc);

  // 直播中切屏或切换画中画时同步重建 MediaRecorder，避免 HTTP 中继流 / 阿里云单路转推停在已结束的旧轨道
  if (
    isLive.value &&
    (transportMode.value === 'local_webrtc' || transportMode.value === 'aliyun_rtmp_bridge') &&
    !isPaused.value
  ) {
    startLocalRecording();
  }
}

async function selectScreen(isSwitch = false) {
  if (!navigator.mediaDevices?.getDisplayMedia) {
    toast.error('当前浏览器不支持网页屏幕共享，请使用最新版 Chrome 或 Edge 浏览器');
    return;
  }
  try {
    const prof = qualityProfile();
    const nativeW = Math.min(prof.maxWidth, Math.round((window.screen.width || 1920) * (window.devicePixelRatio || 1)));
    const nativeH = Math.min(prof.maxHeight, Math.round((window.screen.height || 1080) * (window.devicePixelRatio || 1)));
    const displayOptions: DisplayMediaStreamOptions & Record<string, unknown> = {
      video: {
        width: { ideal: Math.max(1920, nativeW) },
        height: { ideal: Math.max(1080, nativeH) },
        frameRate: { ideal: prof.maxFps, max: 60 },
        // 禁止浏览器自动裁剪/缩小原生屏幕像素
        ...({ resizeMode: 'none' } as MediaTrackConstraints),
      },
      // 共享电脑系统声音时关闭回声消除与降噪，防止浏览器把电脑播放的视频声音当成噪声消掉
      audio: shareSystemAudio.value
        ? {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          }
        : false,
      ...(shareSystemAudio.value ? { systemAudio: 'include' } : {}),
    };
    const captured = await navigator.mediaDevices.getDisplayMedia(displayOptions);
    if (screenStream) {
      screenStream.getTracks().forEach((t) => t.stop());
    }
    screenStream = captured;
    hasScreen.value = true;
    const capturedSysAudio = captured.getAudioTracks().filter((t) => t.readyState === 'live');
    hasSystemAudio.value = capturedSysAudio.length > 0;
    audioWarningDismissed.value = false;
    if (capturedSysAudio[0]) {
      capturedSysAudio[0].onended = () => {
        hasSystemAudio.value = false;
        void rebuildOutgoingStream();
      };
    }

    const vTrack = captured.getVideoTracks()[0];
    if (vTrack) {
      vTrack.onended = () => {
        hasScreen.value = false;
        hasSystemAudio.value = false;
        if (isLive.value) {
          isPaused.value = true;
          toast.info('您已停止系统屏幕共享，点击「选择共享屏幕」可立即恢复画面');
          void apiRequest(`/live/studio/${encodeURIComponent(roomCode.value)}/state`, {
            method: 'POST',
            headers: studioHeaders(),
            body: { action: 'interrupt', transport: transportMode.value },
          }).catch(() => {});
        }
      };
    }

    if (!isSwitch) {
      await ensureMicStream();
    }
    await rebuildOutgoingStream();

    if (shareSystemAudio.value && !hasSystemAudio.value) {
      toast.info('未采集到电脑系统音频：请选择「整个屏幕」并勾选左下角「同时共享系统音频」，或共享「浏览器标签页」');
    } else if (isLive.value && isPaused.value) {
      isPaused.value = false;
      await apiRequest(`/live/studio/${encodeURIComponent(roomCode.value)}/state`, {
        method: 'POST',
        headers: studioHeaders(),
        body: { action: 'resume', transport: transportMode.value },
      });
      toast.success('已切换共享画面并恢复直播');
    } else if (isSwitch) {
      toast.success('已无感切换共享屏幕/窗口');
    } else {
      toast.success(
        hasSystemAudio.value
          ? '屏幕画面与电脑系统音频均已就绪，点击「开始实时直播」即可开播'
          : '屏幕画面已就绪，点击「开始实时直播」即可同步给观众',
      );
    }
  } catch (err) {
    if ((err as DOMException)?.name !== 'NotAllowedError') {
      toast.error('获取电脑屏幕画面失败，请重试');
    }
  }
}

async function setPipMode(mode: 'off' | 'bottom-right' | 'top-right') {
  pipPosition.value = mode;
  if (mode === 'off' && camStream) {
    camStream.getTracks().forEach((t) => t.stop());
    camStream = null;
  }
  if (hasScreen.value) {
    await rebuildOutgoingStream();
  }
}

function applySystemAudioGain() {
  const effectiveGain = systemAudioMuted.value ? 0 : systemAudioVolume.value / 100;
  if (sysGainNode && audioCtx) {
    sysGainNode.gain.setTargetAtTime(effectiveGain, audioCtx.currentTime, 0.015);
  }
  if (screenStream) {
    screenStream.getAudioTracks().forEach((t) => {
      t.enabled = effectiveGain > 0;
    });
  }
}

function applyMicGain() {
  const effectiveGain = micMuted.value ? 0 : micVolume.value / 100;
  if (micGainNode && audioCtx) {
    micGainNode.gain.setTargetAtTime(effectiveGain, audioCtx.currentTime, 0.015);
  }
  if (micStream) {
    micStream.getAudioTracks().forEach((t) => {
      t.enabled = effectiveGain > 0;
    });
  }
}

function setSystemAudioVolume(raw: number) {
  const next = Math.max(0, Math.min(100, Math.round(raw)));
  systemAudioVolume.value = next;
  if (next > 0) {
    lastSysVolume.value = next;
    systemAudioMuted.value = false;
  } else {
    systemAudioMuted.value = true;
  }
  saveStoredVolume(STUDIO_SYS_VOL_KEY, next);
  applySystemAudioGain();
}

function setMicVolume(raw: number) {
  const next = Math.max(0, Math.min(150, Math.round(raw)));
  micVolume.value = next;
  if (next > 0) {
    lastMicVolume.value = next;
    micMuted.value = false;
  } else {
    micMuted.value = true;
  }
  saveStoredVolume(STUDIO_MIC_VOL_KEY, next);
  applyMicGain();
}

function onSysSliderInput(ev: Event) {
  setSystemAudioVolume(Number((ev.target as HTMLInputElement).value));
}

function onMicSliderInput(ev: Event) {
  setMicVolume(Number((ev.target as HTMLInputElement).value));
}

function onSysWheel(ev: WheelEvent) {
  if (!hasSystemAudio.value) return;
  ev.preventDefault();
  const delta = ev.deltaY < 0 ? 5 : -5;
  const base = systemAudioMuted.value ? 0 : systemAudioVolume.value;
  setSystemAudioVolume(base + delta);
}

function onMicWheel(ev: WheelEvent) {
  if (!hasMicTrack.value) return;
  ev.preventDefault();
  const delta = ev.deltaY < 0 ? 5 : -5;
  const base = micMuted.value ? 0 : micVolume.value;
  setMicVolume(base + delta);
}

function openMixerPopover(channel: 'sys' | 'mic') {
  if (mixerCloseTimer) {
    clearTimeout(mixerCloseTimer);
    mixerCloseTimer = null;
  }
  openMixerChannel.value = channel;
}

function scheduleCloseMixerPopover() {
  if (mixerCloseTimer) clearTimeout(mixerCloseTimer);
  mixerCloseTimer = setTimeout(() => {
    openMixerChannel.value = null;
    mixerCloseTimer = null;
  }, 180);
}

function toggleMixerPopover(channel: 'sys' | 'mic') {
  if (mixerCloseTimer) {
    clearTimeout(mixerCloseTimer);
    mixerCloseTimer = null;
  }
  openMixerChannel.value = openMixerChannel.value === channel ? null : channel;
}

function onDocMouseDown(ev: MouseEvent) {
  const target = ev.target as HTMLElement | null;
  if (openMixerChannel.value && !target?.closest('.audio-mixer-pill')) {
    openMixerChannel.value = null;
  }
  if (showMoreSettings.value && !target?.closest('.studio-more-wrap')) {
    showMoreSettings.value = false;
  }
}

function toggleSystemAudioMute() {
  if (!hasSystemAudio.value) {
    shareSystemAudio.value = true;
    void selectScreen(hasScreen.value);
    return;
  }
  if (systemAudioMuted.value || systemAudioVolume.value === 0) {
    systemAudioMuted.value = false;
    if (systemAudioVolume.value === 0) {
      systemAudioVolume.value = lastSysVolume.value > 0 ? lastSysVolume.value : 80;
      saveStoredVolume(STUDIO_SYS_VOL_KEY, systemAudioVolume.value);
    }
  } else {
    lastSysVolume.value = systemAudioVolume.value;
    systemAudioMuted.value = true;
  }
  applySystemAudioGain();
}

async function handleMicButtonClick() {
  if (!hasMicTrack.value) {
    micEnabled.value = true;
    const mic = await ensureMicStream();
    if (mic && hasScreen.value) {
      micMuted.value = false;
      if (micVolume.value === 0) {
        micVolume.value = lastMicVolume.value > 0 ? lastMicVolume.value : 100;
        saveStoredVolume(STUDIO_MIC_VOL_KEY, micVolume.value);
      }
      await rebuildOutgoingStream();
      toast.success('麦克风已接入直播');
    }
    return;
  }
  if (micMuted.value || micVolume.value === 0) {
    micMuted.value = false;
    if (micVolume.value === 0) {
      micVolume.value = lastMicVolume.value > 0 ? lastMicVolume.value : 100;
      saveStoredVolume(STUDIO_MIC_VOL_KEY, micVolume.value);
    }
  } else {
    lastMicVolume.value = micVolume.value;
    micMuted.value = true;
  }
  applyMicGain();
}

async function setQualityMode(mode: 'original' | 'hd1080') {
  qualityMode.value = mode;
  for (const pc of viewerPeers.values()) {
    await applyHighClaritySenderParams(pc);
  }
  if (whipPc) await applyHighClaritySenderParams(whipPc);
  if (hasScreen.value && pipPosition.value !== 'off') {
    await rebuildOutgoingStream();
  }
  toast.success(mode === 'original' ? '已切换为原画 1:1（最高清晰度，最高 12Mbps）' : '已切换为超清 1080P（5Mbps 均衡模式）');
}

function stopLocalRecorderSilently() {
  if (!mediaRecorder) return;
  const old = mediaRecorder;
  mediaRecorder = null;
  old.ondataavailable = null;
  old.onstop = null;
  try {
    if (old.state !== 'inactive') old.stop();
  } catch {
    // ignore
  }
  isRecording.value = false;
}

function startLocalRecording() {
  if (!outgoingStream || typeof MediaRecorder === 'undefined') return;
  stopLocalRecorderSilently();
  recordedChunks = [];
  relayChunkSeq = 0;
  relayUploadChain = Promise.resolve();
  const prof = qualityProfile();
  const hasAudio = outgoingStream.getAudioTracks().length > 0;
  // 优先硬编 H.264 / 低耗时 VP8，避免 4K 软编 VP9 造成数秒编码堆积延迟
  const candidates = hasAudio
    ? ['video/webm;codecs=h264,opus', 'video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm']
    : ['video/webm;codecs=h264', 'video/webm;codecs=vp8', 'video/webm;codecs=vp9', 'video/webm'];
  const mimeType = candidates.find((m) => MediaRecorder.isTypeSupported(m)) ?? 'video/webm';
  try {
    const recorder = new MediaRecorder(outgoingStream, {
      mimeType,
      videoBitsPerSecond: prof.recorderBitsPerSecond,
      ...(hasAudio ? { audioBitsPerSecond: 128_000 } : {}),
    });
    mediaRecorder = recorder;
    const effectiveMime = recorder.mimeType || mimeType;
    recorder.ondataavailable = (ev) => {
      if (mediaRecorder !== recorder || !ev.data || ev.data.size === 0) return;
      if (recordEnabled.value && transportMode.value !== 'aliyun_rtmp_bridge') {
        recordedChunks.push(ev.data);
      }
      const seq = relayChunkSeq++;
      const chunkBlob = ev.data;
      // 250ms 超小分片顺序推送，极速模式下显著压低端到端延迟；开启延迟推流时由服务端精准按秒缓冲释放
      relayUploadChain = relayUploadChain
        .then(async () => {
          if (!isLive.value || mediaRecorder !== recorder) return;
          const buf = await chunkBlob.arrayBuffer();
          const res = await fetch(
            `${API_BASE}/live/studio/${encodeURIComponent(roomCode.value)}/live-chunk?seq=${seq}&mime=${encodeURIComponent(effectiveMime)}&session_id=${encodeURIComponent(studioSessionId)}`,
            {
              method: 'POST',
              credentials: 'include',
              headers: {
                ...studioHeaders(),
                'Content-Type': 'application/octet-stream',
              },
              body: buf,
            },
          );
          if (res.status === 409) {
            handleLocalTakeoverStop('当前直播间推流已被接管，您的推流已自动停止');
          }
        })
        .catch(() => {});
    };
    recorder.start(250);
    recordStartMs = Date.now();
    isRecording.value = true;
  } catch {
    isRecording.value = false;
  }
}

async function setPushDelay(seconds: number) {
  const safe = Math.max(0, Math.min(300, Math.round(Number(seconds) || 0)));
  const prev = pushDelaySeconds.value;
  customDelayInput.value = safe;
  try {
    await apiRequest(`/live/studio/${encodeURIComponent(roomCode.value)}/delay`, {
      method: 'POST',
      headers: studioHeaders(),
      body: { push_delay_seconds: safe },
    });
    pushDelaySeconds.value = safe;
    // 若从 0 秒切为延迟推流，主动断开 0 秒直连 WebRTC，让观众统一切入严格按秒缓冲的延迟流
    if (safe > 0 && viewerPeers.size > 0) {
      for (const pc of viewerPeers.values()) {
        try { pc.close(); } catch { /* ignore */ }
      }
      viewerPeers.clear();
      connectedViewerPeers.value = 0;
    }
    toast.success(safe === 0 ? '已切换为极速低延迟推流（0 秒缓冲）' : `已设置延迟推流：${safe} 秒安全缓冲`);
  } catch (err) {
    pushDelaySeconds.value = prev;
    customDelayInput.value = prev;
    toast.error(err instanceof ApiError ? err.message : '设置延迟失败');
  }
}

async function purgeDelayBuffer() {
  try {
    const res = await apiRequest<{ dropped_chunks: number }>(
      `/live/studio/${encodeURIComponent(roomCode.value)}/purge-delay`,
      { method: 'POST', headers: studioHeaders() },
    );
    toast.success(`已紧急清空延迟缓冲区（丢弃 ${res.dropped_chunks} 段未送出画面）`);
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : '清空缓冲失败');
  }
}

async function stopAndUploadRecording(): Promise<void> {
  if (!mediaRecorder || mediaRecorder.state === 'inactive') return;
  const recorder = mediaRecorder;
  const durationSec = Math.max(1, Math.round((Date.now() - recordStartMs) / 1000));
  await new Promise<void>((resolve) => {
    recorder.onstop = () => resolve();
    try {
      recorder.stop();
    } catch {
      resolve();
    }
  });
  isRecording.value = false;
  mediaRecorder = null;
  if (!recordedChunks.length) return;

  const blob = new Blob(recordedChunks, { type: 'video/webm' });
  recordedChunks = [];
  if (blob.size < 1024) return;

  uploadingRecording.value = true;
  try {
    const form = new FormData();
    form.append('file', new File([blob], `studio-${roomCode.value}.webm`, { type: 'video/webm' }));
    const res = await fetch(
      `${API_BASE}/live/studio/${encodeURIComponent(roomCode.value)}/recording?duration_seconds=${durationSec}`,
      {
        method: 'POST',
        credentials: 'include',
        headers: studioHeaders(),
        body: form,
      },
    );
    if (res.ok) {
      toast.success('本场直播回放已自动保存并挂接！');
    } else {
      toast.error('录制视频自动上传失败，请在后台手动上传回放');
    }
  } catch {
    toast.error('录制视频上传异常');
  } finally {
    uploadingRecording.value = false;
  }
}

async function startWhipPublish(): Promise<boolean> {
  if (!whipPushUrl.value || !outgoingStream) return false;
  try {
    const pc = new RTCPeerConnection();
    whipPc = pc;
    for (const track of outgoingStream.getTracks()) {
      pc.addTrack(track, outgoingStream);
    }
    preferHighSharpnessCodecs(pc);
    const offer = await pc.createOffer();
    const boostedSdp = boostVideoSdpBitrate(offer.sdp ?? '');
    await pc.setLocalDescription({ type: 'offer', sdp: boostedSdp });
    await applyHighClaritySenderParams(pc);
    const res = await fetch(whipPushUrl.value, {
      method: 'POST',
      headers: { 'Content-Type': 'application/sdp' },
      body: boostedSdp,
    });
    if (!res.ok) throw new Error(`WHIP HTTP ${res.status}`);
    const answerSdp = await res.text();
    await pc.setRemoteDescription({ type: 'answer', sdp: answerSdp });
    return true;
  } catch {
    if (whipPc) {
      whipPc.close();
      whipPc = null;
    }
    return false;
  }
}

async function handleViewerJoin(viewerClientId: string) {
  // 阿里云 CDN 转推模式或开启延迟推流时禁止 P2P WebRTC，全部观众统一走阿里云 CDN 或延迟中继流
  if (!isLive.value || !outgoingStream || transportMode.value === 'aliyun_rtmp_bridge' || pushDelaySeconds.value > 0) return;
  const old = viewerPeers.get(viewerClientId);
  if (old) {
    try { old.close(); } catch { /* ignore */ }
    viewerPeers.delete(viewerClientId);
  }
  pendingViewerIce.delete(viewerClientId);

  const pc = new RTCPeerConnection({
    iceServers: [
      { urls: 'stun:stun.miwifi.com:3478' },
      { urls: 'stun:stun.qq.com:3478' },
    ],
  });
  viewerPeers.set(viewerClientId, pc);
  connectedViewerPeers.value = viewerPeers.size;

  for (const track of outgoingStream.getTracks()) {
    pc.addTrack(track, outgoingStream);
  }
  preferHighSharpnessCodecs(pc);

  // 先缓存本地 ICE 候选，确保 offer POST 先到达观众端之后再发送 ICE，避免高速局域网 PC 竞态丢候选
  let offerSent = false;
  const queuedLocalIce: RTCIceCandidateInit[] = [];
  const sendLocalIce = (cand: RTCIceCandidateInit) => {
    void apiRequest(`/live/studio/${encodeURIComponent(roomCode.value)}/webrtc/signal`, {
      method: 'POST',
      headers: studioHeaders(),
      body: {
        viewer_client_id: viewerClientId,
        signal_type: 'ice',
        payload: cand,
      },
    }).catch(() => {});
  };

  pc.onicecandidate = (ev) => {
    if (!ev.candidate) return;
    // 过滤代理软件虚拟 TUN 网卡（198.18.x.x），让局域网设备直接走真实局域网 IP
    if (ev.candidate.candidate && ev.candidate.candidate.includes(' 198.18.')) return;
    const json = ev.candidate.toJSON();
    if (!offerSent) {
      queuedLocalIce.push(json);
    } else {
      sendLocalIce(json);
    }
  };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
      viewerPeers.delete(viewerClientId);
      pendingViewerIce.delete(viewerClientId);
      connectedViewerPeers.value = viewerPeers.size;
    }
  };

  const offer = await pc.createOffer();
  const boostedOffer: RTCSessionDescriptionInit = {
    type: 'offer',
    sdp: boostVideoSdpBitrate(offer.sdp ?? ''),
  };
  await pc.setLocalDescription(boostedOffer);
  await applyHighClaritySenderParams(pc);
  await apiRequest(`/live/studio/${encodeURIComponent(roomCode.value)}/webrtc/signal`, {
    method: 'POST',
    headers: studioHeaders(),
    body: {
      viewer_client_id: viewerClientId,
      signal_type: 'offer',
      payload: boostedOffer,
    },
  });
  offerSent = true;
  for (const cand of queuedLocalIce.splice(0)) {
    sendLocalIce(cand);
  }
}

async function handleViewerSignal(viewerClientId: string, signalType: string, payload: unknown) {
  const pc = viewerPeers.get(viewerClientId);
  if (!pc) return;
  if (signalType === 'answer') {
    const rawAnswer = payload as RTCSessionDescriptionInit;
    await pc.setRemoteDescription(new RTCSessionDescription({
      type: 'answer',
      sdp: boostVideoSdpBitrate(rawAnswer.sdp ?? ''),
    }));
    await applyHighClaritySenderParams(pc);
    const queued = pendingViewerIce.get(viewerClientId) ?? [];
    pendingViewerIce.delete(viewerClientId);
    for (const cand of queued) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(cand));
      } catch {
        // ignore
      }
    }
  } else if (signalType === 'ice') {
    const cand = payload as RTCIceCandidateInit;
    if (!pc.remoteDescription) {
      const list = pendingViewerIce.get(viewerClientId) ?? [];
      list.push(cand);
      pendingViewerIce.set(viewerClientId, list);
      return;
    }
    try {
      await pc.addIceCandidate(new RTCIceCandidate(cand));
    } catch {
      // ignore
    }
  }
}

function handleLocalTakeoverStop(reason: string) {
  if (!isLive.value) return;
  isLive.value = false;
  isPaused.value = false;
  if (liveTimer) {
    clearInterval(liveTimer);
    liveTimer = null;
  }
  stopLocalRecorderSilently();
  recordedChunks = [];
  for (const pc of viewerPeers.values()) {
    try { pc.close(); } catch { /* ignore */ }
  }
  viewerPeers.clear();
  connectedViewerPeers.value = 0;
  if (whipPc) {
    try { whipPc.close(); } catch { /* ignore */ }
    whipPc = null;
  }
  toast.error(reason);
}

async function startBroadcast(forceTakeover = false) {
  if (startingBroadcast.value || endingBroadcast.value || isLive.value) return;
  if (isLockedByOther.value && !forceTakeover) {
    toast.error(`当前直播间正由「${activeBroadcaster.value?.display_name ?? '其他主播'}」直播中，暂无法同时开播`);
    return;
  }
  if (!hasScreen.value || !outgoingStream) {
    toast.error('请先点击「选择共享屏幕 / 窗口」');
    return;
  }
  if (forceTakeover) {
    const holderName = activeBroadcaster.value?.display_name || '当前主播';
    if (!window.confirm(`确认强制接管「${holderName}」的直播吗？接管后对方推流将立即停止，观众将切到您的画面。`)) {
      return;
    }
  }
  startingBroadcast.value = true;
  try {
    if (transportMode.value === 'aliyun_rts' && whipPushUrl.value) {
      const ok = await startWhipPublish();
      if (!ok) {
        toast.info('阿里云 RTS 推流地址未连通，已自动切为本机 WebRTC 直连通道');
        transportMode.value = 'local_webrtc';
      }
    }
    const res = await apiRequest<{ room: AdminLiveRoom }>(
      `/live/studio/${encodeURIComponent(roomCode.value)}/state`,
      {
        method: 'POST',
        headers: studioHeaders(),
        body: {
          action: 'start',
          transport: transportMode.value,
          push_delay_seconds: pushDelaySeconds.value,
          record_enabled: recordEnabled.value,
          studio_session_id: studioSessionId,
          ...(forceTakeover ? { force_takeover: true } : {}),
        },
      },
    );
    room.value = res.room;
    activeBroadcaster.value = res.room.active_broadcaster ?? null;
    isLive.value = true;
    isPaused.value = false;
    liveSeconds.value = 0;
    if (liveTimer) clearInterval(liveTimer);
    liveTimer = setInterval(() => {
      if (!isPaused.value) liveSeconds.value += 1;
    }, 1000);

    if (transportMode.value === 'local_webrtc' || transportMode.value === 'aliyun_rtmp_bridge') {
      startLocalRecording();
    }
    toast.success(
      transportMode.value === 'aliyun_rtmp_bridge'
        ? '已通过阿里云 CDN 正式开播！观众端将在 2–3 秒内自动出画面'
        : '已正式开播！观众端现在即可实时同步看到您的电脑画面',
    );
  } catch (err) {
    if (err instanceof ApiError && err.code === 'LIVE_ROOM_BUSY') {
      toast.error(err.message);
      void initStudio();
    } else {
      toast.error(err instanceof ApiError ? err.message : '开播失败');
    }
  } finally {
    startingBroadcast.value = false;
  }
}

async function endBroadcast() {
  if (endingBroadcast.value) return;
  const shouldRecord = recordEnabled.value;
  const usesAliyunAutoRecord = shouldRecord && transportMode.value === 'aliyun_rtmp_bridge';
  const confirmMsg = !shouldRecord
    ? '确认结束本场直播吗？本场未开启录制，结束后不会生成回放。'
    : usesAliyunAutoRecord
      ? '确认结束本场直播吗？阿里云将自动生成 MP4 回放并写入 OSS。'
      : '确认结束本场直播吗？本地录制的视频将自动保存并挂接为回放。';
  if (!window.confirm(confirmMsg)) return;
  endingBroadcast.value = true;
  isLive.value = false;
  isPaused.value = false;
  if (liveTimer) {
    clearInterval(liveTimer);
    liveTimer = null;
  }
  for (const pc of viewerPeers.values()) {
    try { pc.close(); } catch { /* ignore */ }
  }
  viewerPeers.clear();
  connectedViewerPeers.value = 0;
  if (whipPc) {
    try { whipPc.close(); } catch { /* ignore */ }
    whipPc = null;
  }

  try {
    await apiRequest(`/live/studio/${encodeURIComponent(roomCode.value)}/state`, {
      method: 'POST',
      headers: studioHeaders(),
      body: { action: 'end', transport: transportMode.value, studio_session_id: studioSessionId },
    });
    activeBroadcaster.value = null;
  } catch {
    // continue cleanup
  }
  try {
    if (!shouldRecord) {
      stopLocalRecorderSilently();
      recordedChunks = [];
      toast.success('直播已圆满结束（本场未录制回放）');
    } else if (usesAliyunAutoRecord) {
      stopLocalRecorderSilently();
      recordedChunks = [];
      toast.success('直播已结束！阿里云正在自动生成 MP4 回放并写入 OSS（约 10–30 秒后可在控场台开放回放）');
    } else {
      await stopAndUploadRecording();
      toast.success('直播已圆满结束');
    }
  } finally {
    endingBroadcast.value = false;
  }
}

async function sendHostMessage(customText?: string) {
  const isFromFloating = typeof customText === 'string';
  const text = (isFromFloating ? customText : chatInput.value).trim();
  if (!text || sendingChat.value) return;
  sendingChat.value = true;
  try {
    const res = await apiRequest<{ message?: LiveMessageItem }>(
      `/live/studio/${encodeURIComponent(roomCode.value)}/messages`,
      {
        method: 'POST',
        headers: studioHeaders(),
        body: { content: text },
      },
    );
    if (!isFromFloating) chatInput.value = '';
    if (res?.message && !messages.value.some((m) => m.id === res.message!.id)) {
      messages.value.push(res.message);
      scrollChatBottom();
    }
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : '发送失败');
  } finally {
    sendingChat.value = false;
  }
}

async function toggleFloatingChat() {
  const inst = floatingChatRef.value;
  if (!inst) return;
  if (floatingChatOpen.value) {
    inst.closeFloatingWindow();
    return;
  }
  const mode = await inst.openFloatingWindow();
  if (mode === 'pip') {
    toast.success('已开启桌面置顶悬浮互动窗（共享单个软件窗口时观众不可见）');
  } else if (mode === 'popup') {
    toast.success('当前浏览器不支持原生置顶画中画，已为您打开独立互动小窗');
  } else {
    toast.error('未能打开悬浮窗，请检查浏览器是否拦截了弹窗');
  }
}

async function copyViewerLink() {
  const text = room.value
    ? buildInviteNoticeText(room.value, siteBrand.value.site_name)
    : `${window.location.origin}/room/${roomCode.value}`;
  const ok = await copyToClipboard(text);
  if (ok) toast.success('已复制直播邀请文案与链接');
  else toast.error('复制失败，请手动复制观看地址');
}

function connectStudioSse() {
  if (sse) sse.close();
  const tokenQuery = guestToken.value ? `?studio_token=${encodeURIComponent(guestToken.value)}` : '';
  const es = new EventSource(
    `${API_BASE}/live/studio/${encodeURIComponent(roomCode.value)}/stream${tokenQuery}`,
    { withCredentials: true },
  );
  sse = es;

  es.addEventListener('connected', (ev) => {
    try {
      const data = JSON.parse((ev as MessageEvent).data) as {
        display_online_count?: number | null;
        display_like_count?: number | null;
      };
      if (data.display_online_count !== undefined) displayOnline.value = data.display_online_count;
      if (data.display_like_count !== undefined) displayLike.value = data.display_like_count;
    } catch {
      // ignore
    }
  });

  es.addEventListener('message', (ev) => {
    try {
      const msg = JSON.parse((ev as MessageEvent).data) as LiveMessageItem;
      if (msg.status === 'shadow_hidden' || msg.status === 'deleted') return;
      if (!messages.value.some((m) => m.id === msg.id)) {
        messages.value.push(msg);
        scrollChatBottom();
      }
    } catch {
      // ignore
    }
  });

  es.addEventListener('message_deleted', (ev) => {
    try {
      const payload = JSON.parse((ev as MessageEvent).data) as { message_id: string };
      messages.value = messages.value.filter((m) => m.id !== payload.message_id);
    } catch {
      // ignore
    }
  });

  es.addEventListener('messages_hidden', (ev) => {
    try {
      const payload = JSON.parse((ev as MessageEvent).data) as { message_ids: string[] };
      const hidden = new Set(payload.message_ids || []);
      messages.value = messages.value.filter((m) => !hidden.has(m.id));
    } catch {
      // ignore
    }
  });

  es.addEventListener('room_state', (ev) => {
    try {
      const next = JSON.parse((ev as MessageEvent).data) as Partial<AdminLiveRoom>;
      if (room.value) room.value = { ...room.value, ...next };
      if (typeof next.push_delay_seconds === 'number') {
        pushDelaySeconds.value = next.push_delay_seconds;
        customDelayInput.value = next.push_delay_seconds;
      }
      if (next.display_online_count !== undefined) {
        displayOnline.value = next.display_online_count;
      }
      if (next.display_like_count !== undefined) {
        displayLike.value = next.display_like_count;
      }
    } catch {
      // ignore
    }
  });

  es.addEventListener('like_burst', (ev) => {
    try {
      const payload = JSON.parse((ev as MessageEvent).data) as {
        display_like_count?: number | null;
      };
      if (payload.display_like_count !== undefined) {
        displayLike.value = payload.display_like_count;
      }
    } catch {
      // ignore
    }
  });

  es.addEventListener('broadcaster_changed', (ev) => {
    try {
      const payload = JSON.parse((ev as MessageEvent).data) as {
        active_broadcaster?: ActiveBroadcasterInfo | null;
      };
      activeBroadcaster.value = payload.active_broadcaster ?? null;
    } catch {
      // ignore
    }
  });

  es.addEventListener('studio_takeover', (ev) => {
    try {
      const payload = JSON.parse((ev as MessageEvent).data) as {
        new_session_id?: string;
        message?: string;
      };
      if (payload.new_session_id && payload.new_session_id === studioSessionId) return;
      handleLocalTakeoverStop(payload.message || '当前直播间已被其他管理员接管开播，您的推流已自动停止');
    } catch {
      // ignore
    }
  });

  es.addEventListener('rtc_viewer_join', (ev) => {
    try {
      const data = JSON.parse((ev as MessageEvent).data) as { viewer_client_id: string };
      void handleViewerJoin(data.viewer_client_id);
    } catch {
      // ignore
    }
  });

  es.addEventListener('rtc_signal', (ev) => {
    try {
      const data = JSON.parse((ev as MessageEvent).data) as {
        viewer_client_id: string;
        signal_type: string;
        payload: unknown;
      };
      void handleViewerSignal(data.viewer_client_id, data.signal_type, data.payload);
    } catch {
      // ignore
    }
  });
}

function teardownStudioMedia() {
  isLive.value = false;
  isPaused.value = false;
  hasScreen.value = false;
  hasSystemAudio.value = false;
  hasMicTrack.value = false;
  stopLocalRecorderSilently();
  if (sse) {
    sse.close();
    sse = null;
  }
  if (liveTimer) {
    clearInterval(liveTimer);
    liveTimer = null;
  }
  stopCompositor();
  stopAudioGraph();
  stopAsrCapture();
  screenStream?.getTracks().forEach((t) => t.stop());
  screenStream = null;
  micStream?.getTracks().forEach((t) => t.stop());
  micStream = null;
  camStream?.getTracks().forEach((t) => t.stop());
  camStream = null;
  outgoingStream = null;
  for (const pc of viewerPeers.values()) {
    try { pc.close(); } catch { /* ignore */ }
  }
  viewerPeers.clear();
  connectedViewerPeers.value = 0;
  if (whipPc) {
    try { whipPc.close(); } catch { /* ignore */ }
    whipPc = null;
  }
}

async function initStudio() {
  loading.value = true;
  authError.value = '';
  try {
    const data = await apiRequest<{
      actor: { kind: 'super' | 'operator' | 'guest'; id?: string; display_name: string; badge_label: '主持人' | '助教' };
      room: AdminLiveRoom;
      active_broadcaster?: ActiveBroadcasterInfo | null;
      can_force_takeover?: boolean;
      transport_mode: 'aliyun_rtmp_bridge' | 'aliyun_rts' | 'local_webrtc';
      credentials: { whip_push_url?: string } | null;
      messages: LiveMessageItem[];
    }>(`/live/studio/${encodeURIComponent(roomCode.value)}/session`, {
      headers: studioHeaders(),
    });
    actor.value = data.actor;
    room.value = data.room;
    activeBroadcaster.value = data.active_broadcaster ?? data.room.active_broadcaster ?? null;
    canForceTakeover.value = Boolean(data.can_force_takeover);
    recordEnabled.value = Boolean(data.room.auto_record_replay ?? true);
    const initDelay = data.room.push_delay_seconds ?? 0;
    pushDelaySeconds.value = initDelay;
    customDelayInput.value = initDelay;
    transportMode.value = data.transport_mode;
    whipPushUrl.value = data.credentials?.whip_push_url ?? '';
    displayOnline.value = data.room.display_online_count ?? null;
    displayLike.value = data.room.display_like_count ?? null;
    messages.value = data.messages.filter(
      (m) => m.status !== 'shadow_hidden' && m.status !== 'deleted',
    );
    scrollChatBottom();
    connectStudioSse();
  } catch (err) {
    authError.value = err instanceof ApiError ? err.message : '无法进入直播开播台';
  } finally {
    loading.value = false;
  }
}

watch([roomCode, guestToken], () => {
  teardownStudioMedia();
  void initStudio();
});

watch(
  () => [isLive.value, isPaused.value, Boolean(room.value?.ai_warmup_enabled), hasScreen.value],
  () => {
    syncAsrCapture();
  },
);

onBeforeRouteLeave(() => {
  if (uploadingRecording.value) {
    return window.confirm('正在上传本次直播回放，现在离开将丢失录制视频，确定要离开吗？');
  }
  if (isLive.value) {
    return window.confirm('当前正在实时直播中，直接离开将立即中断推流且不会保存回放，确定要离开吗？');
  }
  return true;
});

onMounted(async () => {
  document.addEventListener('mousedown', onDocMouseDown);
  await loadSiteBrand();
  await initStudio();
});

onBeforeUnmount(() => {
  document.removeEventListener('mousedown', onDocMouseDown);
  if (mixerCloseTimer) {
    clearTimeout(mixerCloseTimer);
    mixerCloseTimer = null;
  }
  teardownStudioMedia();
});
</script>

<template>
  <div class="studio-page">
    <header class="studio-topbar">
      <div class="top-left">
        <BrandLogo class="studio-brand" :name="siteBrand.site_name" :logo-url="siteBrand.logo_url" compact />
        <span class="pill pill-assistant studio-tag-pill">直播开播台</span>
        <template v-if="room">
          <span class="sep" />
          <strong class="room-title" :title="room.title">{{ room.title }}</strong>
          <span class="hint room-code-hint tabular-nums">房间 {{ room.room_code }}</span>
        </template>
      </div>

      <div class="top-right">
        <template v-if="room && actor">
          <span v-if="isLive && isPaused" class="pill pill-preview">
            ⏸ 画面已中断
          </span>
          <span v-else-if="isLive" class="pill pill-live tabular-nums">
            <span class="live-dot" /> 直播中 {{ formatDuration(liveSeconds) }}
          </span>
          <span v-if="pushDelaySeconds > 0" class="pill pill-preview tabular-nums">
            ⏱ {{
              isLive && liveSeconds < pushDelaySeconds
                ? `蓄水 ${liveSeconds}/${pushDelaySeconds}s`
                : `延迟 ${pushDelaySeconds}s`
            }}
          </span>
          <span v-if="isLive && recordEnabled && isRecording && !isPaused" class="pill pill-live rec-pill">● 录制中</span>
          <span class="actor-chip">{{ actor.display_name }}</span>
          <button
            type="button"
            class="btn btn-sm top-action-btn"
            :class="{ 'btn-primary': floatingChatOpen }"
            title="弹出始终置顶的悬浮互动小窗，方便共享 PPT/窗口时随时看评论（共享单个窗口时观众不可见）"
            @click="toggleFloatingChat"
          >
            {{ floatingChatOpen ? '悬浮窗已开启' : '悬浮互动窗' }}
          </button>
          <ThemeToggleBtn />
          <button class="btn btn-sm top-action-btn" @click="copyViewerLink">复制邀请</button>
          <a
            :href="withFromQuery(`/room/${room.room_code}`, route.fullPath)"
            target="_blank"
            class="btn btn-sm top-action-btn"
          >
            观众页 ↗
          </a>
          <router-link
            v-if="actor.kind !== 'guest'"
            :to="studioBackTarget.path"
            class="btn btn-ghost btn-sm top-action-btn"
            :title="studioBackTarget.title"
          >
            {{ studioBackTarget.label.replace(/^←\s*/, '') }}
          </router-link>
        </template>
        <ThemeToggleBtn v-else />
      </div>
    </header>

    <div v-if="loading" class="center-box">正在初始化直播开播台...</div>

    <div v-else-if="authError" class="center-box">
      <div class="card err-card">
        <h2>无法进入开播台</h2>
        <p>{{ authError }}</p>
        <div style="display: flex; gap: 10px; justify-content: center;">
          <router-link to="/admin/login" class="btn btn-primary">登录管理后台</router-link>
          <router-link to="/" class="btn">返回观看大厅</router-link>
        </div>
      </div>
    </div>

    <main v-else-if="room" class="studio-workspace">
      <!-- 左侧：电脑屏幕实时预览与导播控制 -->
      <section class="studio-stage-col">
        <div class="preview-canvas-wrap">
          <video
            v-show="hasScreen"
            ref="previewVideoRef"
            class="preview-video"
            autoplay
            muted
            playsinline
          />

          <div v-if="!hasScreen" class="empty-stage">
            <div class="stage-icon">{{ isLive && isPaused ? '⏸️' : '🖥️' }}</div>
            <h2>{{ isLive && isPaused ? '屏幕共享已暂停，重新共享即可恢复直播' : '像腾讯会议一样，一键实时直播电脑画面' }}</h2>
            <p class="stage-desc">
              {{
                isLive && isPaused
                  ? '观众端当前正显示「主播信号暂时中断」重连提示。点击下方按钮重新选择屏幕或窗口即可无缝恢复画面，也可点击右下角结束本场直播。'
                  : '支持共享整个桌面、单个 PPT / 软件窗口或浏览器标签页；可同时采集系统音频与麦克风，并按需叠加讲师摄像头小窗。'
              }}
            </p>
            <div v-if="!isLive" class="pre-toggles">
              <label class="toggle-chip">
                <input v-model="shareSystemAudio" type="checkbox" /> 共享电脑系统音频
              </label>
              <label class="toggle-chip">
                <input v-model="micEnabled" type="checkbox" /> 同时采集麦克风人声
              </label>
              <label class="toggle-chip">
                <input v-model="recordEnabled" type="checkbox" /> 录制本场回放
              </label>
            </div>
            <button class="btn btn-primary big-btn" @click="selectScreen(isLive && isPaused)">
              {{ isLive && isPaused ? '🔄 重新选择共享屏幕并恢复直播' : '🖥️ 选择要共享的电脑屏幕 / 窗口' }}
            </button>
          </div>

          <div v-if="uploadingRecording" class="upload-banner">
            正在自动上传本次直播回放视频，请勿关闭窗口...
          </div>

          <!-- 其他主播正在直播时的互斥锁定提示条 -->
          <div v-if="isLockedByOther && activeBroadcaster" class="occupied-banner">
            <div class="occupied-banner-text">
              <strong>🚫 当前直播间正由「{{ activeBroadcaster.display_name }}」直播中</strong>
              <span>为避免多路推流互相覆盖，暂禁止同时开播。如需协助控场，请点击右上角进入控场台。</span>
            </div>
            <div v-if="canForceTakeover" class="audio-warn-actions">
              <button
                type="button"
                class="btn btn-danger btn-sm"
                :disabled="!hasScreen || startingBroadcast"
                :title="hasScreen ? '强制接管并停止对方推流' : '请先选择共享屏幕后再接管'"
                @click="startBroadcast(true)"
              >
                强制接管开播
              </button>
            </div>
          </div>

          <!-- 未检测到系统音频时的醒目引导条（防止共享单个窗口导致观众听不到电脑播放的视频声） -->
          <div
            v-if="hasScreen && shareSystemAudio && !hasSystemAudio && !audioWarningDismissed"
            class="audio-warn-banner"
          >
            <div class="audio-warn-text">
              <strong>⚠️ 未检测到电脑系统音频</strong>
              <span>
                观众将听不到电脑播放的视频声音。Chrome / Edge 共享「单个窗口」不支持系统声音，请重新选择
                <b>「整个屏幕」并勾选左下角「同时共享系统音频」</b>，或选择<b>「Chrome 标签页」并开启「共享标签页音频」</b>。
              </span>
            </div>
            <div class="audio-warn-actions">
              <button type="button" class="btn btn-primary btn-sm" @click="selectScreen(true)">
                🔄 重新选择并开启声音
              </button>
              <button type="button" class="btn btn-ghost btn-sm" @click="audioWarningDismissed = true">
                忽略
              </button>
            </div>
          </div>
        </div>

        <!-- 底部导播控制栏 -->
        <div class="studio-dock">
          <div class="dock-left">
            <button class="btn btn-sm" @click="selectScreen(hasScreen)">
              {{ hasScreen ? '🔄 切换共享屏幕/窗口' : '🖥️ 选择共享屏幕' }}
            </button>

            <!-- 电脑媒体音量复合胶囊 + 悬浮调音条 -->
            <div
              class="audio-mixer-pill"
              :class="{
                'is-ok': hasSystemAudio && !systemAudioMuted && systemAudioVolume > 0,
                'is-muted': hasSystemAudio && (systemAudioMuted || systemAudioVolume === 0),
                'is-warn': hasScreen && !hasSystemAudio,
                'is-disabled': !hasScreen,
                'is-open': openMixerChannel === 'sys',
              }"
              @mouseenter="hasSystemAudio && openMixerPopover('sys')"
              @mouseleave="scheduleCloseMixerPopover"
              @wheel="onSysWheel"
            >
              <button
                type="button"
                class="mixer-main-btn"
                :disabled="!hasScreen"
                :title="
                  !hasSystemAudio
                    ? '未采集到电脑媒体声音，点击重新选择屏幕并勾选「同时共享系统音频」'
                    : systemAudioMuted || systemAudioVolume === 0
                      ? '点击恢复电脑媒体声音'
                      : '点击一键静音电脑媒体声音（悬停或滚轮可调音量）'
                "
                @click="toggleSystemAudioMute"
              >
                <svg
                  v-if="!hasSystemAudio"
                  class="mixer-ico"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" />
                  <line x1="12" y1="9" x2="12" y2="13" />
                  <line x1="12" y1="17" x2="12.01" y2="17" />
                </svg>
                <svg
                  v-else-if="systemAudioMuted || systemAudioVolume === 0"
                  class="mixer-ico"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                  <line x1="22" y1="9" x2="16" y2="15" />
                  <line x1="16" y1="9" x2="22" y2="15" />
                </svg>
                <svg
                  v-else
                  class="mixer-ico"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                  <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                  <path v-if="systemAudioVolume > 50" d="M19.07 4.93a10 10 0 0 1 0 14.14" />
                </svg>

                <span class="mixer-label">
                  {{ !hasSystemAudio ? '无电脑声' : '电脑媒体' }}
                </span>
                <span v-if="hasSystemAudio" class="mixer-pct tabular-nums">
                  {{ systemAudioMuted || systemAudioVolume === 0 ? '静音' : `${systemAudioVolume}%` }}
                </span>
                <span v-if="hasSystemAudio && !systemAudioMuted && systemAudioVolume > 0" class="vu-bars" aria-hidden="true">
                  <i :style="{ height: `${Math.max(22, Math.min(100, sysAudioLevel * 0.7))}%` }" />
                  <i :style="{ height: `${Math.max(22, Math.min(100, sysAudioLevel))}%` }" />
                  <i :style="{ height: `${Math.max(22, Math.min(100, sysAudioLevel * 0.85))}%` }" />
                </span>
              </button>

              <button
                v-if="hasSystemAudio"
                type="button"
                class="mixer-caret-btn"
                title="调节电脑媒体音量"
                aria-label="调节电脑媒体音量"
                @click.stop="toggleMixerPopover('sys')"
              >
                <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                  <polyline points="18 15 12 9 6 15" />
                </svg>
              </button>

              <div
                v-if="hasSystemAudio && openMixerChannel === 'sys'"
                class="mixer-popover"
                @mouseenter="openMixerPopover('sys')"
                @mouseleave="scheduleCloseMixerPopover"
              >
                <div class="mixer-pop-head">
                  <span>电脑媒体</span>
                  <strong class="tabular-nums">{{ systemAudioMuted ? 0 : systemAudioVolume }}%</strong>
                </div>
                <div class="mixer-pop-body">
                  <div class="v-slider-wrap">
                    <div class="v-slider-track">
                      <div
                        class="v-slider-fill"
                        :style="{ height: `${systemAudioMuted ? 0 : systemAudioVolume}%` }"
                      />
                    </div>
                    <input
                      type="range"
                      min="0"
                      max="100"
                      step="1"
                      :value="systemAudioMuted ? 0 : systemAudioVolume"
                      class="v-slider-input"
                      aria-label="电脑媒体音量"
                      @input="onSysSliderInput"
                    />
                  </div>
                  <div class="v-meter" title="实时电平">
                    <div
                      class="v-meter-fill"
                      :style="{ height: `${systemAudioMuted ? 0 : sysAudioLevel}%` }"
                    />
                  </div>
                </div>
                <div class="mixer-pop-foot">
                  <button type="button" class="mixer-mini-btn" @click="toggleSystemAudioMute">
                    {{ systemAudioMuted || systemAudioVolume === 0 ? '取消静音' : '静音' }}
                  </button>
                  <button
                    v-if="systemAudioVolume !== 80 || systemAudioMuted"
                    type="button"
                    class="mixer-mini-btn"
                    title="恢复推荐音量 80%"
                    @click="setSystemAudioVolume(80)"
                  >
                    80%
                  </button>
                </div>
              </div>
            </div>

            <!-- 麦克风音量复合胶囊 + 悬浮调音条 -->
            <div
              class="audio-mixer-pill"
              :class="{
                'is-ok': hasMicTrack && !micMuted && micVolume > 0,
                'is-muted': hasMicTrack && (micMuted || micVolume === 0),
                'is-disabled': !hasScreen,
                'is-open': openMixerChannel === 'mic',
              }"
              @mouseenter="hasMicTrack && openMixerPopover('mic')"
              @mouseleave="scheduleCloseMixerPopover"
              @wheel="onMicWheel"
            >
              <button
                type="button"
                class="mixer-main-btn"
                :disabled="!hasScreen"
                :title="
                  !hasMicTrack
                    ? '点击接入麦克风'
                    : micMuted || micVolume === 0
                      ? '点击取消麦克风静音'
                      : '点击一键静音麦克风（悬停或滚轮可调音量，最高 150% 增益）'
                "
                @click="handleMicButtonClick"
              >
                <svg
                  v-if="hasMicTrack && (micMuted || micVolume === 0)"
                  class="mixer-ico"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <line x1="1" y1="1" x2="23" y2="23" />
                  <path d="M9 9v3a3 3 0 0 0 5.12 2.12M15 9.34V4a3 3 0 0 0-5.94-.6" />
                  <path d="M17 16.95A7 7 0 0 1 5 12v-2m14 0v2a7 7 0 0 1-.11 1.23" />
                  <line x1="12" y1="19" x2="12" y2="23" />
                  <line x1="8" y1="23" x2="16" y2="23" />
                </svg>
                <svg
                  v-else
                  class="mixer-ico"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3Z" />
                  <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                  <line x1="12" y1="19" x2="12" y2="23" />
                  <line x1="8" y1="23" x2="16" y2="23" />
                </svg>

                <span class="mixer-label">
                  {{ !hasMicTrack ? '开启麦克风' : '麦克风' }}
                </span>
                <span v-if="hasMicTrack" class="mixer-pct tabular-nums" :class="{ 'is-boost': !micMuted && micVolume > 100 }">
                  {{ micMuted || micVolume === 0 ? '静音' : `${micVolume}%` }}
                </span>
                <span v-if="hasMicTrack && !micMuted && micVolume > 0" class="vu-bars" aria-hidden="true">
                  <i :style="{ height: `${Math.max(22, Math.min(100, micAudioLevel * 0.7))}%` }" />
                  <i :style="{ height: `${Math.max(22, Math.min(100, micAudioLevel))}%` }" />
                  <i :style="{ height: `${Math.max(22, Math.min(100, micAudioLevel * 0.85))}%` }" />
                </span>
              </button>

              <button
                v-if="hasMicTrack"
                type="button"
                class="mixer-caret-btn"
                title="调节麦克风音量（支持 0–150% 增益）"
                aria-label="调节麦克风音量"
                @click.stop="toggleMixerPopover('mic')"
              >
                <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                  <polyline points="18 15 12 9 6 15" />
                </svg>
              </button>

              <div
                v-if="hasMicTrack && openMixerChannel === 'mic'"
                class="mixer-popover"
                @mouseenter="openMixerPopover('mic')"
                @mouseleave="scheduleCloseMixerPopover"
              >
                <div class="mixer-pop-head">
                  <span>麦克风</span>
                  <strong class="tabular-nums" :class="{ 'is-boost': !micMuted && micVolume > 100 }">
                    {{ micMuted ? 0 : micVolume }}%
                  </strong>
                </div>
                <div class="mixer-pop-body">
                  <div class="v-slider-wrap">
                    <div class="v-slider-track">
                      <div class="v-slider-tick" style="bottom: 66.67%" title="100% 基准音量" />
                      <div
                        class="v-slider-fill"
                        :class="{ 'is-boost': !micMuted && micVolume > 100 }"
                        :style="{ height: `${micMuted ? 0 : (micVolume / 150) * 100}%` }"
                      />
                    </div>
                    <input
                      type="range"
                      min="0"
                      max="150"
                      step="1"
                      :value="micMuted ? 0 : micVolume"
                      class="v-slider-input"
                      aria-label="麦克风音量"
                      @input="onMicSliderInput"
                    />
                  </div>
                  <div class="v-meter" title="实时电平">
                    <div
                      class="v-meter-fill"
                      :style="{ height: `${micMuted ? 0 : micAudioLevel}%` }"
                    />
                  </div>
                </div>
                <div class="mixer-pop-foot">
                  <button type="button" class="mixer-mini-btn" @click="handleMicButtonClick">
                    {{ micMuted || micVolume === 0 ? '取消静音' : '静音' }}
                  </button>
                  <button
                    v-if="micVolume !== 100 || micMuted"
                    type="button"
                    class="mixer-mini-btn"
                    title="恢复标准音量 100%"
                    @click="setMicVolume(100)"
                  >
                    100%
                  </button>
                </div>
              </div>
            </div>

            <!-- 「⚙️ 更多设置」收纳画质、讲师小窗、延迟推流等低频项 -->
            <div class="studio-more-wrap">
              <button
                type="button"
                class="btn btn-sm studio-more-btn"
                :class="{ active: showMoreSettings }"
                :aria-expanded="showMoreSettings"
                @click.stop="showMoreSettings = !showMoreSettings"
              >
                <span>⚙️ 更多设置</span>
                <span v-if="hasNonDefaultSettings" class="more-active-dot" aria-hidden="true" />
              </button>

              <div v-if="showMoreSettings" class="studio-more-popover">
                <div class="more-pop-head">
                  <strong>直播高级设置</strong>
                  <span v-if="actualResolution" class="hint tabular-nums">{{ actualResolution }}</span>
                </div>

                <div class="more-pop-section">
                  <div class="more-pop-label">画面清晰度</div>
                  <div class="pip-group">
                    <button
                      type="button"
                      class="pip-btn"
                      :class="{ active: qualityMode === 'original' }"
                      @click="setQualityMode('original')"
                    >
                      原画 1:1
                    </button>
                    <button
                      type="button"
                      class="pip-btn"
                      :class="{ active: qualityMode === 'hd1080' }"
                      @click="setQualityMode('hd1080')"
                    >
                      超清 1080P
                    </button>
                  </div>
                </div>

                <div class="more-pop-section">
                  <div class="more-pop-label">讲师摄像头小窗</div>
                  <div class="pip-group">
                    <button
                      v-for="opt in [
                        { id: 'off', label: '关闭' },
                        { id: 'bottom-right', label: '右下角' },
                        { id: 'top-right', label: '右上角' },
                      ]"
                      :key="opt.id"
                      type="button"
                      class="pip-btn"
                      :class="{ active: pipPosition === opt.id }"
                      @click="setPipMode(opt.id as typeof pipPosition)"
                    >
                      {{ opt.label }}
                    </button>
                  </div>
                </div>

                <div class="more-pop-section">
                  <div class="more-pop-label">安全延迟推流（防止口误）</div>
                  <div class="more-delay-grid">
                    <button
                      v-for="sec in [0, 3, 5, 10, 30]"
                      :key="sec"
                      type="button"
                      class="pip-btn tabular-nums"
                      :class="{ active: pushDelaySeconds === sec }"
                      @click="setPushDelay(sec)"
                    >
                      {{ sec === 0 ? '极速 0s' : `${sec}s` }}
                    </button>
                  </div>
                  <div class="more-delay-custom">
                    <input
                      v-model.number="customDelayInput"
                      type="number"
                      min="0"
                      max="300"
                      class="delay-num-input tabular-nums"
                      title="自定义延迟秒数（0-300秒）"
                      @keydown.enter.prevent="setPushDelay(customDelayInput)"
                    />
                    <span class="pip-unit">秒</span>
                    <button
                      type="button"
                      class="btn btn-primary btn-sm more-delay-apply-btn"
                      @click="setPushDelay(customDelayInput)"
                    >
                      应用
                    </button>
                    <button
                      v-if="isLive && pushDelaySeconds > 0"
                      type="button"
                      class="btn btn-danger btn-sm more-delay-apply-btn"
                      title="清空尚未送出给观众的延迟缓冲区"
                      @click="purgeDelayBuffer"
                    >
                      清空缓冲
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div class="dock-right">
            <label
              class="record-toggle-pill"
              :class="{ 'is-on': recordEnabled, 'is-locked': isLive }"
              :title="
                isLive
                  ? (recordEnabled ? '本场已开启回放录制（直播中不可更改）' : '本场未开启录制（直播中不可更改）')
                  : (recordEnabled ? '已开启：结束直播后自动生成回放' : '已关闭：仅实时开播，不录制回放')
              "
            >
              <input v-model="recordEnabled" type="checkbox" :disabled="isLive" />
              <span class="rec-dot" />
              <span>{{ recordEnabled ? '录制回放' : '不录回放' }}</span>
            </label>
            <button
              v-if="!isLive"
              class="btn btn-primary start-btn"
              :disabled="!hasScreen || isLockedByOther || startingBroadcast || endingBroadcast || uploadingRecording"
              :title="isLockedByOther ? `正由「${activeBroadcaster?.display_name ?? '其他主播'}」直播中` : ''"
              @click="startBroadcast(false)"
            >
              {{
                startingBroadcast
                  ? '正在开播...'
                  : isLockedByOther
                    ? '他人直播中'
                    : '● 开始实时直播'
              }}
            </button>
            <button
              v-else
              class="btn btn-danger start-btn"
              :disabled="endingBroadcast || uploadingRecording"
              @click="endBroadcast"
            >
              {{
                endingBroadcast
                  ? '正在结束...'
                  : recordEnabled
                    ? '■ 结束直播并保存回放'
                    : '■ 结束直播'
              }}
            </button>
          </div>
        </div>
      </section>

      <!-- 右侧：实时公屏互动 -->
      <aside class="studio-chat-col">
        <div class="chat-head">
          <div style="display: inline-flex; align-items: center; gap: 8px;">
            <strong>实时观众互动</strong>
            <button
              type="button"
              class="btn btn-ghost btn-xs"
              :title="floatingChatOpen ? '点击收回悬浮互动窗' : '弹出始终置顶的悬浮互动小窗'"
              @click="toggleFloatingChat"
            >
              {{ floatingChatOpen ? '收回浮窗' : '↗ 悬浮看评' }}
            </button>
          </div>
          <div class="studio-metrics tabular-nums">
            <span v-if="displayOnline !== null" class="hint">在线 {{ displayOnline }} 人</span>
            <span v-if="displayLike !== null" class="hint">👍 {{ displayLike }}</span>
          </div>
        </div>

        <div ref="chatListRef" class="chat-feed">
          <div v-if="!messages.length" class="chat-empty">开播后观众的实时提问将显示在这里</div>
          <div
            v-for="msg in messages"
            :key="msg.id"
            class="chat-msg"
          >
            <UserAvatar
              :src="msg.sender_avatar_url"
              :name="msg.sender_name"
              :size="30"
              :role="msg.sender_badge === '主持人' ? 'host' : (msg.sender_badge ? 'assistant' : 'viewer')"
              class="studio-msg-avatar"
            />
            <div class="studio-msg-body">
              <div class="msg-head">
                <span v-if="msg.sender_badge" class="pill" :class="msg.sender_badge === '主持人' ? 'pill-host' : 'pill-assistant'">
                  {{ msg.sender_badge }}
                </span>
                <span class="msg-name">{{ msg.sender_name }}</span>
              </div>
              <div class="msg-text">{{ msg.content }}</div>
            </div>
          </div>
        </div>

        <form class="chat-form" @submit.prevent="sendHostMessage()">
          <input
            v-model="chatInput"
            class="input"
            :disabled="sendingChat"
            placeholder="以主持人身份快速回复观众..."
            maxlength="500"
          />
          <button type="submit" class="btn btn-primary btn-sm" :disabled="sendingChat || !chatInput.trim()">
            {{ sendingChat ? '发送中' : '发送' }}
          </button>
        </form>
      </aside>
    </main>

    <StudioFloatingChat
      v-if="room && actor"
      ref="floatingChatRef"
      :room-title="room.title"
      :is-live="isLive"
      :is-paused="isPaused"
      :live-seconds="liveSeconds"
      :display-online="displayOnline"
      :display-like="displayLike"
      :has-mic-track="hasMicTrack"
      :mic-muted="micMuted"
      :mic-volume="micVolume"
      :messages="messages"
      :sending-chat="sendingChat"
      @toggle-mic="handleMicButtonClick"
      @send-message="sendHostMessage"
      @open-change="floatingChatOpen = $event"
    />
  </div>
</template>

<style scoped>
.studio-page {
  height: 100vh;
  display: flex;
  flex-direction: column;
  background: var(--bg-canvas);
  overflow: hidden;
}
.studio-topbar {
  height: 56px;
  padding: 0 18px;
  background: var(--bg-topbar);
  backdrop-filter: blur(12px);
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-shrink: 0;
}
.top-left,
.top-right {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.top-right {
  flex-shrink: 0;
}
.top-action-btn,
.studio-tag-pill,
.transport-pill,
.rec-pill {
  white-space: nowrap;
  flex-shrink: 0;
}
.sep {
  width: 1px;
  height: 18px;
  background: var(--border-subtle);
  flex-shrink: 0;
}
.room-title {
  font-size: 14px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 240px;
}
.actor-chip {
  font-size: 12px;
  color: var(--text-primary);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  padding: 3px 10px;
  border-radius: 999px;
  white-space: nowrap;
  flex-shrink: 0;
}
.hint {
  font-size: 12px;
  color: var(--text-muted);
  white-space: nowrap;
  flex-shrink: 0;
}

.center-box {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  color: var(--text-secondary);
}
.err-card {
  max-width: 440px;
  padding: 28px;
  text-align: center;
}
.err-card h2 {
  margin: 0 0 8px;
}
.err-card p {
  margin: 0 0 18px;
  color: var(--text-secondary);
}

.studio-workspace {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr) 320px;
}
.studio-stage-col {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background: #050810;
}
.preview-canvas-wrap {
  flex: 1;
  min-height: 0;
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
}
.preview-video {
  width: 100%;
  height: 100%;
  object-fit: contain;
  border-radius: 12px;
  background: #000;
  border: 1px solid var(--border-subtle);
}
.empty-stage {
  text-align: center;
  max-width: 520px;
  padding: 36px 28px;
  border-radius: 18px;
  background: rgba(17, 23, 38, 0.88);
  color: #f8fafc;
  border: 1px dashed rgba(255, 255, 255, 0.22);
}
.stage-icon {
  font-size: 42px;
  margin-bottom: 12px;
}
.empty-stage h2 {
  margin: 0 0 10px;
  font-size: 20px;
  color: #ffffff;
}
.stage-desc {
  margin: 0 0 20px;
  color: #cbd5e1;
  font-size: 13px;
  line-height: 1.65;
}
.pre-toggles {
  display: flex;
  justify-content: center;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 22px;
}
.toggle-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  border: 1px solid rgba(255, 255, 255, 0.18);
  color: #f1f5f9;
  font-size: 12px;
  cursor: pointer;
}
.big-btn {
  padding: 12px 26px;
  font-size: 14px;
}
.upload-banner {
  position: absolute;
  inset: 0;
  background: rgba(5, 8, 16, 0.78);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 15px;
  font-weight: 600;
  color: #fdba74;
}
.audio-warn-banner {
  position: absolute;
  left: 24px;
  right: 24px;
  bottom: 24px;
  padding: 12px 16px;
  border-radius: 12px;
  background: rgba(30, 20, 8, 0.94);
  border: 1px solid rgba(245, 158, 11, 0.55);
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.45);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
  z-index: 6;
}
.occupied-banner {
  position: absolute;
  left: 24px;
  right: 24px;
  top: 20px;
  padding: 12px 16px;
  border-radius: 12px;
  background: rgba(45, 12, 16, 0.94);
  border: 1px solid rgba(239, 68, 68, 0.55);
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.45);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
  z-index: 7;
}
.occupied-banner-text {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  line-height: 1.5;
  color: #fecaca;
  flex: 1;
  min-width: 240px;
}
.occupied-banner-text strong {
  font-size: 13px;
  color: #fca5a5;
}
.audio-warn-text {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  line-height: 1.5;
  color: #fde68a;
  flex: 1;
  min-width: 240px;
}
.audio-warn-text strong {
  font-size: 13px;
  color: #fbbf24;
}
.audio-warn-text b {
  color: #fff;
}
.audio-warn-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
.audio-mixer-pill {
  position: relative;
  display: inline-flex;
  align-items: stretch;
  border-radius: 8px;
  border: 1px solid var(--border-strong);
  background: var(--bg-subtle);
  color: var(--text-primary);
  transition: border-color 0.15s ease, background 0.15s ease;
}
.audio-mixer-pill.is-ok {
  border-color: var(--pill-replay-border);
  background: var(--emerald-soft);
  color: var(--pill-replay-text);
}
.audio-mixer-pill.is-muted {
  border-color: rgba(239, 68, 68, 0.45);
  background: rgba(239, 68, 68, 0.12);
  color: #f87171;
}
.audio-mixer-pill.is-warn {
  border-color: var(--pill-preview-border);
  background: var(--amber-soft);
  color: var(--pill-preview-text);
}
.audio-mixer-pill.is-disabled {
  opacity: 0.48;
  pointer-events: none;
}
.mixer-main-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 10px;
  border: none;
  background: transparent;
  color: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}
.mixer-ico {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
}
.mixer-label {
  white-space: nowrap;
}
.mixer-pct {
  font-size: 11px;
  opacity: 0.88;
}
.mixer-pct.is-boost {
  color: #f59e0b;
  font-weight: 600;
}
.mixer-caret-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  border: none;
  border-left: 1px solid color-mix(in srgb, currentColor 20%, transparent);
  background: transparent;
  color: inherit;
  cursor: pointer;
  border-radius: 0 7px 7px 0;
  transition: background 0.15s ease;
}
.mixer-caret-btn:hover {
  background: color-mix(in srgb, currentColor 12%, transparent);
}
.audio-mixer-pill.is-open .mixer-caret-btn svg {
  transform: rotate(180deg);
}
.mixer-caret-btn svg {
  transition: transform 0.16s ease;
}

.mixer-popover {
  position: absolute;
  left: 50%;
  bottom: calc(100% + 10px);
  transform: translateX(-50%);
  width: 124px;
  padding: 12px 10px 10px;
  border-radius: 12px;
  background: var(--bg-surface);
  border: 1px solid var(--border-strong);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.32);
  color: var(--text-primary);
  z-index: 40;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}
.mixer-popover::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  top: 100%;
  height: 12px;
}
.mixer-pop-head {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  color: var(--text-secondary);
}
.mixer-pop-head strong {
  font-size: 12px;
  color: var(--text-primary);
}
.mixer-pop-head strong.is-boost {
  color: #f59e0b;
}
.mixer-pop-body {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 14px;
  height: 118px;
}
.v-slider-wrap {
  position: relative;
  width: 24px;
  height: 112px;
  display: flex;
  align-items: center;
  justify-content: center;
}
.v-slider-track {
  position: relative;
  width: 6px;
  height: 112px;
  border-radius: 999px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  overflow: hidden;
}
.v-slider-tick {
  position: absolute;
  left: -2px;
  right: -2px;
  height: 2px;
  background: var(--text-muted);
  opacity: 0.65;
  z-index: 2;
  pointer-events: none;
}
.v-slider-fill {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  border-radius: 999px;
  background: linear-gradient(180deg, #ff7a45 0%, #ff5a1f 100%);
  transition: height 0.06s linear;
}
.v-slider-fill.is-boost {
  background: linear-gradient(180deg, #f59e0b 0%, #ff5a1f 100%);
}
.v-slider-input {
  position: absolute;
  width: 112px;
  height: 24px;
  transform: rotate(-90deg);
  margin: 0;
  opacity: 0;
  cursor: pointer;
  z-index: 3;
}
.v-meter {
  width: 6px;
  height: 112px;
  border-radius: 999px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  overflow: hidden;
  display: flex;
  align-items: flex-end;
}
.v-meter-fill {
  width: 100%;
  border-radius: 999px;
  background: linear-gradient(180deg, #f59e0b 0%, #22c55e 45%, #4ade80 100%);
  transition: height 0.1s ease;
}
.mixer-pop-foot {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
}
.mixer-mini-btn {
  flex: 1;
  border: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
  color: var(--text-secondary);
  font-size: 11px;
  padding: 4px 6px;
  border-radius: 6px;
  cursor: pointer;
  white-space: nowrap;
}
.mixer-mini-btn:hover {
  color: var(--text-primary);
  border-color: var(--border-strong);
}
.vu-bars {
  display: inline-flex;
  align-items: flex-end;
  gap: 2px;
  height: 12px;
  width: 11px;
}
.vu-bars i {
  display: block;
  width: 2.5px;
  border-radius: 2px;
  background: #4ade80;
  transition: height 0.1s ease;
}

.studio-dock {
  padding: 12px 18px;
  background: var(--bg-surface);
  color: var(--text-primary);
  border-top: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.studio-more-wrap {
  position: relative;
}
.studio-more-btn {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.studio-more-btn.active {
  border-color: var(--accent);
  color: var(--accent-text);
  background: var(--accent-soft);
}
.more-active-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--accent);
}
.studio-more-popover {
  position: absolute;
  left: 0;
  bottom: calc(100% + 10px);
  width: 316px;
  padding: 14px;
  border-radius: 12px;
  background: var(--bg-menu);
  border: 1px solid var(--border-strong);
  box-shadow: var(--shadow-menu);
  z-index: 80;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.more-pop-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 13px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--border-subtle);
}
.more-pop-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.more-pop-label {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
}
.more-delay-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.more-delay-custom {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 2px;
}
.more-delay-apply-btn {
  height: 28px;
  padding: 0 12px;
  font-size: 12px;
  font-weight: 600;
}
.dock-left,
.dock-right {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.pip-group {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 6px;
  border-radius: 8px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
}
.pip-label {
  font-size: 12px;
  color: var(--text-secondary);
  padding: 0 4px;
}
.pip-btn {
  border: none;
  background: transparent;
  color: var(--text-secondary);
  padding: 4px 8px;
  border-radius: 6px;
  font-size: 12px;
}
.record-toggle-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 11px;
  border-radius: 8px;
  border: 1px solid var(--border-strong);
  background: var(--bg-subtle);
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  user-select: none;
  transition: border-color 0.15s ease, background 0.15s ease, color 0.15s ease;
}
.record-toggle-pill input {
  display: none;
}
.record-toggle-pill .rec-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--text-muted);
  transition: background 0.15s ease, box-shadow 0.15s ease;
}
.record-toggle-pill.is-on {
  border-color: rgba(239, 68, 68, 0.45);
  background: rgba(239, 68, 68, 0.12);
  color: #ef4444;
}
.record-toggle-pill.is-on .rec-dot {
  background: #ef4444;
  box-shadow: 0 0 0 3px rgba(239, 68, 68, 0.22);
}
.record-toggle-pill.is-locked {
  opacity: 0.7;
  cursor: not-allowed;
}
.pip-btn.active {
  background: var(--accent-soft);
  color: var(--accent-text);
  font-weight: 600;
}
.pip-btn.danger-btn {
  color: var(--danger-text);
  background: var(--danger-soft);
}
.delay-num-input {
  width: 52px;
  padding: 2px 5px;
  border-radius: 5px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-input);
  color: var(--text-primary);
  font-size: 12px;
  text-align: center;
}
.pip-unit {
  font-size: 12px;
  color: var(--text-muted);
}
.start-btn {
  padding: 9px 20px;
  font-size: 13px;
}

.studio-chat-col {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background: var(--bg-surface);
  border-left: 1px solid var(--border-subtle);
}
.chat-head {
  padding: 12px 16px;
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.chat-feed {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.chat-empty {
  margin: auto 0;
  text-align: center;
  color: var(--text-muted);
  font-size: 12px;
}
.chat-msg {
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--bg-subtle);
}
.chat-msg.is-shadow {
  border: 1px solid rgba(239, 68, 68, 0.45);
  border-left: 3px solid #ef4444;
  background: var(--danger-soft);
}
.studio-shadow-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  margin-bottom: 5px;
  padding: 3px 6px;
  border-radius: 5px;
  background: var(--danger-soft);
  font-size: 11px;
  font-weight: 600;
  color: var(--danger-text);
}
.studio-shadow-words {
  color: var(--danger-text);
}
.studio-metrics {
  display: inline-flex;
  align-items: center;
  gap: 10px;
}
.chat-msg {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}
.studio-msg-avatar {
  flex-shrink: 0;
  margin-top: 1px;
}
.studio-msg-body {
  flex: 1;
  min-width: 0;
}
.msg-head {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 3px;
}
.msg-name {
  font-size: 12px;
  font-weight: 600;
  color: var(--sky);
}
.shadow-tag {
  font-size: 10px;
  color: var(--danger-text);
  margin-left: auto;
}
.msg-text {
  font-size: 13px;
  word-break: break-word;
}
.chat-form {
  padding: 10px 12px;
  border-top: 1px solid var(--border-subtle);
  display: flex;
  gap: 8px;
  background: var(--bg-surface);
}
.chat-form .input {
  flex: 1;
  min-width: 0;
}
.chat-form .btn {
  flex-shrink: 0;
  white-space: nowrap;
}

@media (max-width: 1380px) {
  .studio-topbar {
    padding: 0 12px;
    gap: 8px;
  }
  .room-title {
    max-width: 160px;
  }
  .room-code-hint,
  .actor-chip {
    display: none;
  }
}
@media (max-width: 1120px) {
  .studio-workspace {
    grid-template-columns: minmax(0, 1fr) 280px;
  }
  .studio-tag-pill,
  .sep,
  .room-title {
    display: none;
  }
}
@media (max-width: 900px) {
  .studio-page {
    height: auto;
    min-height: 100vh;
    overflow: auto;
  }
  .studio-workspace {
    grid-template-columns: 1fr;
  }
  .studio-chat-col {
    border-left: none;
    border-top: 1px solid var(--border-subtle);
    min-height: 360px;
  }
}
</style>
