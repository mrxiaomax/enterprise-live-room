<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import {
  API_BASE,
  ApiError,
  apiRequest,
  buildInviteNoticeText,
  copyToClipboard,
  formatDateTime,
} from '../api/client';
import BrandLogo from '../components/BrandLogo.vue';
import LikeFloatingStream from '../components/LikeFloatingStream.vue';
import LiveVideoPlayer from '../components/LiveVideoPlayer.vue';
import StageTapLikeOverlay from '../components/StageTapLikeOverlay.vue';
import ThemeToggleBtn from '../components/ThemeToggleBtn.vue';
import UserAvatar from '../components/UserAvatar.vue';
import { resolveBackTarget, withFromQuery } from '../composables/useBackNavigation';
import { clearLobbyCache } from '../composables/useLobbyState';
import { useSiteBrand } from '../composables/useSiteBrand';
import { useToast } from '../composables/useToast';
import {
  buildWechatOaStartUrl,
  isWechatBrowser,
  setupWechatRoomShare,
} from '../composables/useWechatShare';
import type { LiveMessageItem, LiveRoomSummary, ViewerProfile } from '../types';
import { resolveRoomStatusDisplay } from '../utils/roomStatus';

const route = useRoute();
const router = useRouter();
const toast = useToast();
const { siteBrand, loadSiteBrand } = useSiteBrand();

const loading = ref(true);
const loadError = ref('');
const room = ref<LiveRoomSummary | null>(null);
const viewer = ref<ViewerProfile | null>(null);
const messages = ref<LiveMessageItem[]>([]);
const messageInput = ref('');
const sending = ref(false);
const viewerDanmakuEnabled = ref(true);
const kickedReason = ref('');
const kickedBySession = ref(false);
const sideTab = ref<'chat' | 'intro'>('chat');
const unreadChatCount = ref(0);
const likePulse = ref(false);
const likeRippleKey = ref(0);
const likeComboCount = ref(0);
const likeComboPulseKey = ref(0);
const webrtcStream = ref<MediaStream | null>(null);
const httpRelayUrl = ref('');

const chatScrollRef = ref<HTMLDivElement | null>(null);
const stageViewportRef = ref<HTMLDivElement | null>(null);
const stageTapLikeRef = ref<InstanceType<typeof StageTapLikeOverlay> | null>(null);
const likeStreamRef = ref<InstanceType<typeof LikeFloatingStream> | null>(null);
const playerRef = ref<InstanceType<typeof LiveVideoPlayer> | null>(null);

const countdownLeft = ref(0);
let countdownTimer: ReturnType<typeof setInterval> | null = null;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let likePulseTimer: ReturnType<typeof setTimeout> | null = null;
let likeComboResetTimer: ReturnType<typeof setTimeout> | null = null;
let likeFlushTimer: ReturnType<typeof setTimeout> | null = null;
let likeHoldTimeout: ReturnType<typeof setTimeout> | null = null;
let likeHoldInterval: ReturnType<typeof setInterval> | null = null;
let pendingLikeDelta = 0;
let inFlightLikeDelta = 0;
let lastAmbientLikeAt = 0;
let sse: EventSource | null = null;
let sseClientId = '';
let studioActive = false;
let viewerPc: RTCPeerConnection | null = null;
let pendingRemoteIce: RTCIceCandidateInit[] = [];
let rtcRetryTimer: ReturnType<typeof setTimeout> | null = null;
let httpFallbackTimer: ReturnType<typeof setTimeout> | null = null;
let fetchSeq = 0;

const roomCode = computed(() => String(route.params.roomCode || ''));
const backTarget = computed(() => resolveBackTarget(route.query.from));

const countdownParts = computed(() => {
  const s = Math.max(0, countdownLeft.value);
  const days = Math.floor(s / 86400);
  const hours = Math.floor((s % 86400) / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return { days, hours: pad(hours), mins: pad(mins), secs: pad(secs) };
});

const inputDisabledReason = computed(() => {
  if (!room.value) return '';
  if (viewer.value?.is_muted) return viewer.value.mute_reason || '您已被禁言，暂时无法发言';
  if (room.value.global_mute) return '当前直播间已开启全体禁言';
  return '';
});

function scrollChatToBottom() {
  void nextTick(() => {
    const el = chatScrollRef.value;
    if (el) el.scrollTop = el.scrollHeight;
  });
}

function switchSideTab(tab: 'chat' | 'intro') {
  sideTab.value = tab;
  if (tab === 'chat') {
    unreadChatCount.value = 0;
    scrollChatToBottom();
  }
}

function appendMessage(msg: LiveMessageItem) {
  if (messages.value.some((m) => m.id === msg.id)) return;
  messages.value.push(msg);
  if (messages.value.length > 300) {
    messages.value.splice(0, messages.value.length - 300);
  }
  if (room.value?.effective_status === 'live' || room.value?.effective_status === 'replay') {
    playerRef.value?.pushDanmaku(msg.content, msg.sender_badge);
  }
  if (sideTab.value === 'intro') {
    unreadChatCount.value = Math.min(99, unreadChatCount.value + 1);
  } else {
    scrollChatToBottom();
  }
}

function startCountdownLoop() {
  if (countdownTimer) clearInterval(countdownTimer);
  countdownTimer = setInterval(() => {
    if (room.value?.effective_status === 'preview' && countdownLeft.value > 0) {
      countdownLeft.value -= 1;
      if (countdownLeft.value === 0) {
        // 到点自动切入直播画面
        void fetchRoom(true);
      }
    }
  }, 1000);
}

function activateHttpRelayFallback() {
  if (!shouldUseLocalWebRtc() || webrtcStream.value) return;
  if (viewerPc && viewerPc.iceConnectionState !== 'connected' && viewerPc.iceConnectionState !== 'completed') {
    try { viewerPc.close(); } catch { /* ignore */ }
    viewerPc = null;
  }
  if (!httpRelayUrl.value) {
    httpRelayUrl.value = `${API_BASE}/live/rooms/${encodeURIComponent(roomCode.value)}/live.webm?t=${Date.now()}`;
  }
}

function scheduleHttpRelayFallback() {
  if (httpFallbackTimer) clearTimeout(httpFallbackTimer);
  httpFallbackTimer = setTimeout(() => {
    httpFallbackTimer = null;
    // 若 1.5 秒内 WebRTC 未建立成功，立即自动切到 HTTP 5174 端口 1:1 实时直播
    if (!webrtcStream.value && shouldUseLocalWebRtc()) {
      activateHttpRelayFallback();
    }
  }, 1500);
}

function closeViewerWebRtc(keepHttpRelay = false) {
  if (rtcRetryTimer) {
    clearTimeout(rtcRetryTimer);
    rtcRetryTimer = null;
  }
  if (httpFallbackTimer) {
    clearTimeout(httpFallbackTimer);
    httpFallbackTimer = null;
  }
  pendingRemoteIce = [];
  if (viewerPc) {
    try {
      viewerPc.close();
    } catch {
      // ignore
    }
    viewerPc = null;
  }
  webrtcStream.value = null;
  if (!keepHttpRelay) {
    httpRelayUrl.value = '';
  }
}

function shouldUseLocalWebRtc(): boolean {
  if (!room.value) return false;
  return (
    room.value.stream_mode === 'rtmp' &&
    room.value.effective_status === 'live' &&
    room.value.push_status === 'pushing' &&
    !room.value.flv_play_url &&
    !room.value.hls_play_url &&
    studioActive &&
    Boolean(sseClientId)
  );
}

async function requestLocalWebRtcJoin() {
  if (!shouldUseLocalWebRtc()) return;
  // 若房间设置了延迟推流（push_delay_seconds > 0），直接走服务端精准延迟中继流，不走 0 秒 WebRTC 旁路
  if ((room.value?.push_delay_seconds ?? 0) > 0) {
    activateHttpRelayFallback();
    return;
  }
  scheduleHttpRelayFallback();
  try {
    await apiRequest(`/live/rooms/${encodeURIComponent(roomCode.value)}/webrtc/join`, {
      method: 'POST',
      body: { viewer_client_id: sseClientId },
    });
  } catch {
    activateHttpRelayFallback();
  }
}

async function handleIncomingRtcSignal(signalType: string, payload: unknown) {
  if (!sseClientId) return;
  if (signalType === 'offer') {
    if (viewerPc) {
      try { viewerPc.close(); } catch { /* ignore */ }
      viewerPc = null;
    }
    pendingRemoteIce = [];
    scheduleHttpRelayFallback();
    const pc = new RTCPeerConnection({
      iceServers: [
        { urls: 'stun:stun.miwifi.com:3478' },
        { urls: 'stun:stun.qq.com:3478' },
      ],
    });
    viewerPc = pc;
    let incomingStream: MediaStream | null = null;
    const remoteStream = new MediaStream();
    const attachIfConnected = () => {
      if (
        incomingStream &&
        (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed')
      ) {
        if (httpFallbackTimer) {
          clearTimeout(httpFallbackTimer);
          httpFallbackTimer = null;
        }
        httpRelayUrl.value = '';
        webrtcStream.value = incomingStream;
      }
    };
    pc.ontrack = (ev) => {
      if (ev.streams[0]) {
        incomingStream = ev.streams[0];
      } else {
        remoteStream.addTrack(ev.track);
        incomingStream = new MediaStream(remoteStream.getTracks());
      }
      // 只有真正建立 UDP 连通后才切 WebRTC，防止防火墙阻断 UDP 时提前抢占导致黑屏
      attachIfConnected();
    };

    // 先缓存本地 ICE，等 answer POST 发送后再发，避免主控端早收 ICE 丢包
    let answerSent = false;
    const queuedLocalIce: RTCIceCandidateInit[] = [];
    const sendViewerIce = (cand: RTCIceCandidateInit) => {
      if (!sseClientId) return;
      void apiRequest(`/live/rooms/${encodeURIComponent(roomCode.value)}/webrtc/signal`, {
        method: 'POST',
        body: {
          viewer_client_id: sseClientId,
          signal_type: 'ice',
          payload: cand,
        },
      }).catch(() => {});
    };

    pc.onicecandidate = (ev) => {
      if (!ev.candidate) return;
      if (ev.candidate.candidate && ev.candidate.candidate.includes(' 198.18.')) return;
      const json = ev.candidate.toJSON();
      if (!answerSent) {
        queuedLocalIce.push(json);
      } else {
        sendViewerIce(json);
      }
    };
    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
        attachIfConnected();
      } else if (pc.iceConnectionState === 'failed' || pc.iceConnectionState === 'disconnected') {
        webrtcStream.value = null;
        activateHttpRelayFallback();
      }
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        webrtcStream.value = null;
        if (shouldUseLocalWebRtc()) activateHttpRelayFallback();
      }
    };

    await pc.setRemoteDescription(new RTCSessionDescription(payload as RTCSessionDescriptionInit));
    // 立刻冲刷在 setRemoteDescription 完成之前先到的 ICE 候选
    for (const cand of pendingRemoteIce.splice(0)) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(cand));
      } catch {
        // ignore
      }
    }
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await apiRequest(`/live/rooms/${encodeURIComponent(roomCode.value)}/webrtc/signal`, {
      method: 'POST',
      body: {
        viewer_client_id: sseClientId,
        signal_type: 'answer',
        payload: answer,
      },
    });
    answerSent = true;
    for (const cand of queuedLocalIce.splice(0)) {
      sendViewerIce(cand);
    }
  } else if (signalType === 'ice') {
    const cand = payload as RTCIceCandidateInit;
    if (!viewerPc || !viewerPc.remoteDescription) {
      pendingRemoteIce.push(cand);
      return;
    }
    try {
      await viewerPc.addIceCandidate(new RTCIceCandidate(cand));
    } catch {
      // ignore late/invalid candidates
    }
  }
}

function connectSse() {
  disconnectSse();
  if (!roomCode.value) return;
  const es = new EventSource(`${API_BASE}/live/rooms/${encodeURIComponent(roomCode.value)}/stream`, {
    withCredentials: true,
  });
  sse = es;

  es.addEventListener('connected', (ev) => {
    try {
      const payload = JSON.parse((ev as MessageEvent).data) as { client_id?: string; studio_active?: boolean };
      sseClientId = payload.client_id ?? '';
      studioActive = Boolean(payload.studio_active);
      if (studioActive) void requestLocalWebRtcJoin();
    } catch {
      // ignore
    }
  });

  es.addEventListener('studio_live_ready', () => {
    studioActive = true;
    httpRelayUrl.value = '';
    void requestLocalWebRtcJoin();
  });

  es.addEventListener('rtc_signal', (ev) => {
    try {
      const data = JSON.parse((ev as MessageEvent).data) as { signal_type: string; payload: unknown };
      void handleIncomingRtcSignal(data.signal_type, data.payload);
    } catch {
      // ignore
    }
  });

  es.addEventListener('message', (ev) => {
    try {
      const msg = JSON.parse((ev as MessageEvent).data) as LiveMessageItem;
      appendMessage(msg);
    } catch {
      // ignore
    }
  });

  es.addEventListener('message_deleted', (ev) => {
    try {
      const payload = JSON.parse((ev as MessageEvent).data) as { message_id: string };
      messages.value = messages.value.filter((m) => m.id !== payload.message_id);
      if (room.value && room.value.pinned_message_id === payload.message_id) {
        room.value.pinned_message_id = null;
        room.value.pinned_message = null;
      }
    } catch {
      // ignore
    }
  });

  es.addEventListener('messages_hidden', (ev) => {
    try {
      const payload = JSON.parse((ev as MessageEvent).data) as { message_ids: string[] };
      const hidden = new Set(payload.message_ids || []);
      messages.value = messages.value.filter((m) => !hidden.has(m.id));
      if (room.value && room.value.pinned_message_id && hidden.has(room.value.pinned_message_id)) {
        room.value.pinned_message_id = null;
        room.value.pinned_message = null;
      }
    } catch {
      // ignore
    }
  });

  es.addEventListener('like_burst', (ev) => {
    try {
      const payload = JSON.parse((ev as MessageEvent).data) as {
        count?: number;
        sender_user_id?: string;
        display_like_count?: number | null;
      };
      if (
        room.value &&
        payload.display_like_count !== undefined &&
        pendingLikeDelta === 0 &&
        inFlightLikeDelta === 0
      ) {
        room.value.display_like_count = payload.display_like_count;
      }
      // 其他观众点赞时在右下角柔和飘起氛围爱心（本人已即时出效，不重复渲染）
      if (payload.sender_user_id && payload.sender_user_id === viewer.value?.viewer_user_id) {
        return;
      }
      const nowMs = Date.now();
      if (nowMs - lastAmbientLikeAt >= 260) {
        lastAmbientLikeAt = nowMs;
        const burstCount = Math.min(4, Math.max(1, Math.ceil((payload.count ?? 1) / 3)));
        likeStreamRef.value?.spawn({ count: burstCount, ambient: true });
      }
    } catch {
      // ignore
    }
  });

  es.addEventListener('room_state', (ev) => {
    try {
      const next = JSON.parse((ev as MessageEvent).data) as Partial<LiveRoomSummary>;
      if (!room.value) return;
      const prevStatus = room.value.effective_status;
      const prevDelay = room.value.push_delay_seconds ?? 0;
      const prevDisplayLike = room.value.display_like_count;
      room.value = {
        ...room.value,
        ...next,
      };
      // 连赞合并上报期间避免旧 SSE 状态把乐观计数拉回退
      if (
        (pendingLikeDelta > 0 || inFlightLikeDelta > 0) &&
        prevDisplayLike !== null &&
        typeof room.value.display_like_count === 'number'
      ) {
        room.value.display_like_count = Math.max(prevDisplayLike, room.value.display_like_count);
      }
      const curDelay = room.value.push_delay_seconds ?? 0;
      if (typeof next.countdown_seconds === 'number') {
        countdownLeft.value = next.countdown_seconds;
      }
      if (room.value.effective_status !== 'live' || room.value.push_status !== 'pushing') {
        closeViewerWebRtc();
      } else if (curDelay > 0 && webrtcStream.value) {
        // 直播中动态开启了延迟推流：切出 0 秒 WebRTC 并切入延迟流
        closeViewerWebRtc();
        activateHttpRelayFallback();
      } else if (prevDelay > 0 && curDelay === 0 && studioActive) {
        // 延迟从 >0 改回 0s：清空旧 HTTP 延迟中继并重新接入低延迟 WebRTC
        httpRelayUrl.value = '';
        if (!viewerPc) void requestLocalWebRtcJoin();
      } else if (studioActive && !viewerPc && !httpRelayUrl.value) {
        void requestLocalWebRtcJoin();
      }
      // 状态切换为 live 或 replay 且尚无视频地址时，拉一次详情拿视频链接
      if (
        prevStatus !== room.value.effective_status &&
        (room.value.effective_status === 'live' || room.value.effective_status === 'replay') &&
        !room.value.video_url
      ) {
        void fetchRoom(true);
      }
    } catch {
      // ignore
    }
  });

  es.addEventListener('viewer_muted', (ev) => {
    try {
      const payload = JSON.parse((ev as MessageEvent).data) as {
        viewer_user_id: string;
        muted: boolean;
        reason: string;
      };
      if (viewer.value && viewer.value.viewer_user_id === payload.viewer_user_id) {
        viewer.value = {
          ...viewer.value,
          is_muted: payload.muted,
          mute_reason: payload.reason,
        };
        toast.info(payload.muted ? '您已被主持人禁言' : '您的禁言已解除');
      }
    } catch {
      // ignore
    }
  });

  es.addEventListener('kicked', (ev) => {
    try {
      const payload = JSON.parse((ev as MessageEvent).data) as { code?: string; reason?: string };
      kickedBySession.value = payload.code === 'LIVE_SESSION_KICKED';
      kickedReason.value =
        payload.reason ||
        (kickedBySession.value
          ? '该账号已在另一台设备登录，当前设备已下线，请重新登录'
          : '您已被移出该直播间');
    } catch {
      kickedBySession.value = false;
      kickedReason.value = '您已被移出该直播间';
    }
    if (kickedBySession.value) {
      clearLobbyCache();
    }
    if (room.value) {
      room.value = {
        ...room.value,
        video_url: '',
        flv_play_url: '',
        hls_play_url: '',
      };
    }
    httpRelayUrl.value = '';
    disconnectSse();
    stopHeartbeat();
    if (countdownTimer) {
      clearInterval(countdownTimer);
      countdownTimer = null;
    }
  });
}

function disconnectSse() {
  closeViewerWebRtc();
  sseClientId = '';
  if (sse) {
    sse.close();
    sse = null;
  }
}

function startHeartbeat() {
  stopHeartbeat();
  heartbeatTimer = setInterval(() => {
    if (!room.value || kickedReason.value) return;
    void apiRequest(`/live/rooms/${encodeURIComponent(roomCode.value)}/heartbeat`, {
      method: 'POST',
      body: { delta_seconds: 15 },
    }).catch((err) => {
      if (err instanceof ApiError && err.status === 401 && err.code === 'LIVE_SESSION_KICKED') {
        kickedBySession.value = true;
        kickedReason.value = err.message || '该账号已在另一台设备登录，当前设备已下线，请重新登录';
        clearLobbyCache();
        if (room.value) {
          room.value = {
            ...room.value,
            video_url: '',
            flv_play_url: '',
            hls_play_url: '',
          };
        }
        httpRelayUrl.value = '';
        disconnectSse();
        stopHeartbeat();
        if (countdownTimer) {
          clearInterval(countdownTimer);
          countdownTimer = null;
        }
      }
    });
  }, 15_000);
}

function stopHeartbeat() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

async function fetchRoom(silent = false) {
  const seq = ++fetchSeq;
  if (!silent) loading.value = true;
  loadError.value = '';
  try {
    const data = await apiRequest<{
      room: LiveRoomSummary;
      viewer: ViewerProfile;
      messages: LiveMessageItem[];
    }>(`/live/rooms/${encodeURIComponent(roomCode.value)}`);
    if (seq !== fetchSeq) return;
    room.value = data.room;
    viewer.value = data.viewer;
    messages.value = data.messages;
    countdownLeft.value = data.room.countdown_seconds;
    scrollChatToBottom();
    if (!sse) connectSse();
    startCountdownLoop();
    startHeartbeat();
    void setupWechatRoomShare({
      title: data.room.title,
      desc:
        data.room.description ||
        (data.room.speaker_name ? `主讲人：${data.room.speaker_name}` : siteBrand.value.site_subtitle),
      link: `${window.location.origin}/room/${encodeURIComponent(data.room.room_code)}`,
      imgUrl: data.room.cover_url || siteBrand.value.logo_url,
    });
  } catch (err) {
    if (seq !== fetchSeq) return;
    if (err instanceof ApiError && err.status === 401) {
      clearLobbyCache();
      if (
        err.code !== 'LIVE_SESSION_KICKED' &&
        isWechatBrowser() &&
        !route.query.oa_error &&
        roomCode.value
      ) {
        try {
          const pub = await apiRequest<{
            room: { is_public?: boolean; wechat_oa_enabled?: boolean };
          }>(`/live/rooms/${encodeURIComponent(roomCode.value)}/public`);
          if (pub.room?.is_public && pub.room?.wechat_oa_enabled) {
            window.location.replace(buildWechatOaStartUrl(roomCode.value, route.fullPath));
            return;
          }
        } catch {
          // 降级到登录页
        }
      }
      await router.replace({
        path: '/login',
        query: {
          redirect: route.fullPath,
          ...(err.code === 'LIVE_SESSION_KICKED' ? { kicked: '1' } : {}),
        },
      });
      return;
    }
    loadError.value = err instanceof ApiError ? err.message : '无法加载直播间';
  } finally {
    if (!silent && seq === fetchSeq) loading.value = false;
  }
}

async function sendMessage() {
  const text = messageInput.value.trim();
  if (!text || sending.value || inputDisabledReason.value) return;
  sending.value = true;
  try {
    const res = await apiRequest<{ message: LiveMessageItem }>(
      `/live/rooms/${encodeURIComponent(roomCode.value)}/messages`,
      { method: 'POST', body: { content: text } },
    );
    messageInput.value = '';
    appendMessage(res.message);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401 && err.code === 'LIVE_SESSION_KICKED') {
      kickedBySession.value = true;
      kickedReason.value = err.message || '该账号已在另一台设备登录，当前设备已下线，请重新登录';
      clearLobbyCache();
      disconnectSse();
      stopHeartbeat();
      return;
    }
    toast.error(err instanceof ApiError ? err.message : '发送失败');
  } finally {
    sending.value = false;
  }
}

function formatLikeCount(count: number | null): string {
  if (count === null || !Number.isFinite(count)) return '';
  if (count >= 10000) {
    return `${(count / 10000).toFixed(1).replace(/\.0$/, '')}万`;
  }
  return String(count);
}

async function flushPendingLikes(useKeepalive = false) {
  if (likeFlushTimer) {
    clearTimeout(likeFlushTimer);
    likeFlushTimer = null;
  }
  if (!room.value || pendingLikeDelta <= 0) return;
  const targetCode = roomCode.value;
  if (!targetCode) return;

  const batch = Math.min(20, pendingLikeDelta);
  pendingLikeDelta -= batch;
  inFlightLikeDelta += batch;

  try {
    if (useKeepalive) {
      void fetch(`${API_BASE}/live/rooms/${encodeURIComponent(targetCode)}/like`, {
        method: 'POST',
        credentials: 'include',
        keepalive: true,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ count: batch }),
      });
      return;
    }
    const res = await apiRequest<{ display_like_count: number | null }>(
      `/live/rooms/${encodeURIComponent(targetCode)}/like`,
      { method: 'POST', body: { count: batch } },
    );
    inFlightLikeDelta = Math.max(0, inFlightLikeDelta - batch);
    if (room.value && roomCode.value === targetCode) {
      if (res.display_like_count === null) {
        room.value.display_like_count = null;
      } else if (pendingLikeDelta === 0 && inFlightLikeDelta === 0) {
        room.value.display_like_count = res.display_like_count;
      } else if (room.value.display_like_count !== null) {
        room.value.display_like_count = Math.max(room.value.display_like_count, res.display_like_count);
      }
    }
  } catch {
    inFlightLikeDelta = Math.max(0, inFlightLikeDelta - batch);
  } finally {
    if (!useKeepalive && pendingLikeDelta > 0 && !likeFlushTimer) {
      likeFlushTimer = setTimeout(() => {
        void flushPendingLikes(false);
      }, 250);
    }
  }
}

function triggerLocalLike() {
  if (!room.value) return;

  // 按钮弹性回弹 + 波纹扩散
  likePulse.value = false;
  likeRippleKey.value += 1;
  void nextTick(() => {
    likePulse.value = true;
  });
  if (likePulseTimer) clearTimeout(likePulseTimer);
  likePulseTimer = setTimeout(() => {
    likePulse.value = false;
    likePulseTimer = null;
  }, 220);

  // 连赞计数（1.2 秒内连续点击累加显示「连赞 ×N」）
  likeComboCount.value += 1;
  likeComboPulseKey.value += 1;
  if (likeComboResetTimer) clearTimeout(likeComboResetTimer);
  likeComboResetTimer = setTimeout(() => {
    likeComboCount.value = 0;
    likeComboResetTimer = null;
  }, 1200);

  // S 形飘心
  likeStreamRef.value?.spawn({ count: 1, ambient: false });

  // 乐观 +1 立即呈现
  if (room.value.display_like_count !== null) {
    room.value.display_like_count += 1;
  }

  // 400ms 批量合并上报（满 20 次立即发一批），避免高频连点触发限流
  pendingLikeDelta += 1;
  if (pendingLikeDelta >= 20) {
    void flushPendingLikes(false);
  } else if (!likeFlushTimer) {
    likeFlushTimer = setTimeout(() => {
      void flushPendingLikes(false);
    }, 400);
  }
}

function stopLikeHold() {
  if (likeHoldTimeout) {
    clearTimeout(likeHoldTimeout);
    likeHoldTimeout = null;
  }
  if (likeHoldInterval) {
    clearInterval(likeHoldInterval);
    likeHoldInterval = null;
  }
}

function onLikeBtnPointerDown(ev: PointerEvent) {
  if (ev.button !== 0) return;
  ev.preventDefault();
  stopLikeHold();
  triggerLocalLike();
  likeHoldTimeout = setTimeout(() => {
    likeHoldTimeout = null;
    likeHoldInterval = setInterval(() => {
      triggerLocalLike();
    }, 130);
  }, 260);
}

function handleStageLike(payload: { clientX: number; clientY: number }) {
  const stageEl = stageViewportRef.value;
  if (stageEl) {
    const rect = stageEl.getBoundingClientRect();
    stageTapLikeRef.value?.spawnAt(payload.clientX - rect.left, payload.clientY - rect.top);
  }
  triggerLocalLike();
}

function resetLikeInteractionState(flush = false) {
  stopLikeHold();
  if (flush && pendingLikeDelta > 0) {
    void flushPendingLikes(true);
  }
  if (likeFlushTimer) {
    clearTimeout(likeFlushTimer);
    likeFlushTimer = null;
  }
  if (likePulseTimer) {
    clearTimeout(likePulseTimer);
    likePulseTimer = null;
  }
  if (likeComboResetTimer) {
    clearTimeout(likeComboResetTimer);
    likeComboResetTimer = null;
  }
  pendingLikeDelta = 0;
  inFlightLikeDelta = 0;
  likeComboCount.value = 0;
  likePulse.value = false;
}

async function copyNotice() {
  if (!room.value) return;
  const ok = await copyToClipboard(buildInviteNoticeText(room.value, siteBrand.value.site_name));
  if (ok) toast.success('已复制开播通知文案与链接');
  else toast.error('复制失败，请手动复制地址栏链接');
}

async function copyLink() {
  if (!room.value) return;
  const ok = await copyToClipboard(buildInviteNoticeText(room.value, siteBrand.value.site_name));
  if (ok) toast.success('已复制直播邀请文案与链接');
  else toast.error('复制失败，请手动复制地址栏链接');
}

function handleVideoEnded() {
  if (room.value?.effective_status === 'live') {
    void fetchRoom(true);
  }
}

function formatMsgTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

watch(roomCode, () => {
  resetLikeInteractionState(true);
  disconnectSse();
  stopHeartbeat();
  if (countdownTimer) {
    clearInterval(countdownTimer);
    countdownTimer = null;
  }
  studioActive = false;
  httpRelayUrl.value = '';
  room.value = null;
  messages.value = [];
  sideTab.value = 'chat';
  unreadChatCount.value = 0;
  kickedReason.value = '';
  kickedBySession.value = false;
  void fetchRoom();
});

function handlePageHide() {
  if (pendingLikeDelta > 0) {
    void flushPendingLikes(true);
  }
}

onMounted(async () => {
  window.addEventListener('pagehide', handlePageHide);
  await loadSiteBrand();
  await fetchRoom();
});

onBeforeUnmount(() => {
  window.removeEventListener('pagehide', handlePageHide);
  resetLikeInteractionState(true);
  disconnectSse();
  stopHeartbeat();
  if (countdownTimer) clearInterval(countdownTimer);
});
</script>

<template>
  <div class="room-page">
    <!-- 顶部影院栏 -->
    <header class="room-topbar">
      <div class="topbar-left">
        <router-link :to="backTarget.path" class="back-btn" :title="backTarget.title">{{ backTarget.label }}</router-link>
        <BrandLogo class="room-brand" :name="siteBrand.site_name" :logo-url="siteBrand.logo_url" compact />
        <template v-if="room">
          <span class="divider" />
          <span class="room-head-title">{{ room.title }}</span>
          <span class="pill status-pill" :class="resolveRoomStatusDisplay(room).pillClass">
            <span v-if="resolveRoomStatusDisplay(room).showLiveDot" class="live-dot" />
            {{ resolveRoomStatusDisplay(room).label }}
          </span>
          <span v-if="resolveRoomStatusDisplay(room).showReplayBadge" class="pill pill-replay status-pill">
            可回放
          </span>
        </template>
      </div>

      <div class="topbar-right">
        <span
          v-if="room && room.effective_status === 'live' && room.display_online_count !== null"
          class="metric-chip tabular-nums"
        >
          👥 {{ room.display_online_count }}<span class="metric-unit"> 人在线</span>
        </span>
        <ThemeToggleBtn />
        <button v-if="room" class="btn btn-sm topbar-action-btn" @click="copyLink">复制邀请</button>
      </div>
    </header>

    <div v-if="loading" class="center-panel">正在进入直播间...</div>

    <div v-else-if="loadError" class="center-panel">
      <div class="error-card card">
        <h2>无法进入直播间</h2>
        <p>{{ loadError }}</p>
        <router-link :to="backTarget.path" class="btn btn-primary">{{ backTarget.title }}</router-link>
      </div>
    </div>

    <!-- 1. 预告倒计时页 -->
    <main v-else-if="room && room.effective_status === 'preview'" class="preview-shell">
      <div class="preview-card card">
        <div class="preview-media">
          <img v-if="room.cover_url" :src="room.cover_url" :alt="room.title" />
          <div v-else class="preview-cover-fallback">
            <span>{{ siteBrand.site_name }}</span>
          </div>
          <div class="preview-status-overlay">
            <span class="pill pill-preview">
              {{ room.stream_mode === 'rtmp' ? '实时共享直播 · 即将开播' : '开播预告 · 准时同步开播' }}
            </span>
          </div>
        </div>

        <div class="preview-body">
          <div class="preview-meta-top">
            <span v-if="room.column" class="col-tag">专栏：{{ room.column.title }}</span>
            <span class="tabular-nums">房间号 {{ room.room_code }}</span>
          </div>
          <h1>{{ room.title }}</h1>
          <div class="preview-info-line">
            <span v-if="room.speaker_name">主讲人：{{ room.speaker_name }}</span>
            <span>开播时间：{{ formatDateTime(room.scheduled_start_at) }}</span>
          </div>

          <div class="countdown-box">
            <div class="countdown-label">
              {{
                room.stream_mode === 'rtmp' && countdownLeft === 0
                  ? '主播正在准备共享画面，开播后将自动进入直播间'
                  : '距离开播还有'
              }}
            </div>
            <div v-if="!(room.stream_mode === 'rtmp' && countdownLeft === 0)" class="countdown-digits tabular-nums">
              <div v-if="countdownParts.days > 0" class="cd-unit">
                <span class="cd-num">{{ countdownParts.days }}</span>
                <span class="cd-txt">天</span>
              </div>
              <div class="cd-unit">
                <span class="cd-num">{{ countdownParts.hours }}</span>
                <span class="cd-txt">时</span>
              </div>
              <span class="cd-sep">:</span>
              <div class="cd-unit">
                <span class="cd-num">{{ countdownParts.mins }}</span>
                <span class="cd-txt">分</span>
              </div>
              <span class="cd-sep">:</span>
              <div class="cd-unit">
                <span class="cd-num">{{ countdownParts.secs }}</span>
                <span class="cd-txt">秒</span>
              </div>
            </div>
            <div v-else class="waiting-push-row">
              <span class="live-dot" /> 等待主播开播信号接入...
            </div>
          </div>

          <p v-if="room.description" class="preview-desc">{{ room.description }}</p>

          <div class="preview-actions">
            <button class="btn btn-primary" @click="copyNotice">一键复制开播通知文案</button>
            <button class="btn" @click="copyLink">复制邀请</button>
          </div>
        </div>
      </div>
    </main>

    <!-- 2. 直播已结束页（未开放回放） -->
    <main v-else-if="room && room.effective_status === 'ended'" class="preview-shell">
      <div class="ended-card card">
        <div class="ended-badge">LIVE ENDED</div>
        <h1>{{ room.title }}</h1>
        <p class="ended-sub">本场直播已圆满结束，回放视频正在整理中，后台开放回放后即可在此页面随时回看。</p>
        <div class="preview-info-line" style="justify-content: center;">
          <span v-if="room.speaker_name">主讲人：{{ room.speaker_name }}</span>
          <span>开播时间：{{ formatDateTime(room.scheduled_start_at) }}</span>
        </div>
        <div class="preview-actions" style="justify-content: center;">
          <router-link :to="backTarget.path" class="btn btn-primary">{{ backTarget.title }}</router-link>
          <button class="btn" @click="fetchRoom()">刷新查看回放状态</button>
        </div>
      </div>
    </main>

    <!-- 3. 正在直播 / 精彩回放 主舞台 + 互动区（支持横屏商务 & 竖屏模式） -->
    <main
      v-else-if="room"
      class="live-workspace"
      :class="room.layout_mode === 'portrait' ? 'mode-portrait' : 'mode-landscape'"
    >
      <section class="stage-column">
        <div ref="stageViewportRef" class="stage-viewport">
          <LiveVideoPlayer
            v-if="!kickedReason"
            ref="playerRef"
            :video-url="room.video_url || ''"
            :flv-url="room.flv_play_url || ''"
            :hls-url="room.hls_play_url || ''"
            :http-relay-url="httpRelayUrl"
            :webrtc-stream="webrtcStream"
            :push-delay-seconds="room.push_delay_seconds || 0"
            :poster-url="room.cover_url"
            :mode="room.effective_status === 'replay' ? 'replay' : 'live'"
            :stream-mode="room.stream_mode"
            :push-status="room.push_status"
            :layout-mode="room.layout_mode"
            :initial-offset-seconds="room.playback_offset_seconds"
            :server-now-ms="room.server_now"
            :danmaku-config="room.danmaku_config"
            :viewer-danmaku-enabled="viewerDanmakuEnabled"
            @toggle-danmaku="viewerDanmakuEnabled = !viewerDanmakuEnabled"
            @ended="handleVideoEnded"
            @stage-like="handleStageLike"
          />
          <StageTapLikeOverlay ref="stageTapLikeRef" />
        </div>

        <div v-if="room.description || room.speaker_name" class="stage-footer">
          <div class="footer-info">
            <span v-if="room.speaker_name" class="speaker-pill">主讲：{{ room.speaker_name }}</span>
            <span class="footer-desc">{{ room.description || '高清企业直播专场' }}</span>
          </div>
          <div class="footer-actions">
            <button class="btn btn-sm" @click="copyNotice">分享通知</button>
          </div>
        </div>
      </section>

      <!-- 右侧（手机端下方）互动讨论 / 直播简介双 Tab 面板 -->
      <aside class="chat-column">
        <div class="chat-header">
          <div class="side-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              class="side-tab-btn"
              :class="{ active: sideTab === 'chat' }"
              :aria-selected="sideTab === 'chat'"
              @click="switchSideTab('chat')"
            >
              <span>互动讨论</span>
              <span v-if="unreadChatCount > 0 && sideTab !== 'chat'" class="unread-badge tabular-nums">
                {{ unreadChatCount >= 99 ? '99+' : unreadChatCount }}
              </span>
            </button>
            <button
              type="button"
              role="tab"
              class="side-tab-btn"
              :class="{ active: sideTab === 'intro' }"
              :aria-selected="sideTab === 'intro'"
              @click="switchSideTab('intro')"
            >
              <span>直播简介</span>
            </button>
          </div>
          <span class="chat-sub tabular-nums">房间 {{ room.room_code }}</span>
        </div>

        <!-- Tab 1：互动讨论 -->
        <template v-if="sideTab === 'chat'">
          <!-- 顶部公告 -->
          <div v-if="room.announcement" class="announcement-bar">
            <span class="ann-label">公告</span>
            <span class="ann-text">{{ room.announcement }}</span>
          </div>

          <!-- 置顶消息 -->
          <div v-if="room.pinned_message" class="pinned-bar">
            <span class="pin-tag">置顶</span>
            <span class="pin-author">{{ room.pinned_message.sender_name }}：</span>
            <span class="pin-content">{{ room.pinned_message.content }}</span>
          </div>

          <!-- 实时消息流 -->
          <div ref="chatScrollRef" class="chat-list">
            <div v-if="!messages.length" class="chat-empty">
              欢迎来到{{ siteBrand.site_name }}，快来发一条互动消息吧
            </div>
            <div
              v-for="msg in messages"
              :key="msg.id"
              class="chat-item"
              :class="{ 'is-staff-row': Boolean(msg.sender_badge) }"
            >
              <UserAvatar
                :src="msg.sender_avatar_url"
                :name="msg.sender_name"
                :size="28"
                :role="msg.sender_badge === '主持人' ? 'host' : (msg.sender_badge ? 'assistant' : 'viewer')"
                class="chat-avatar"
              />
              <div class="chat-body">
                <div class="chat-item-head">
                  <span
                    v-if="msg.sender_badge"
                    class="pill chat-badge"
                    :class="msg.sender_badge === '主持人' ? 'pill-host' : 'pill-assistant'"
                  >
                    {{ msg.sender_badge }}
                  </span>
                  <span class="chat-sender" :class="{ 'is-staff': Boolean(msg.sender_badge) }">
                    {{ msg.sender_name }}
                  </span>
                  <span class="chat-time tabular-nums">{{ formatMsgTime(msg.created_at) }}</span>
                </div>
                <div class="chat-bubble" :class="{ 'is-staff-bubble': Boolean(msg.sender_badge) }">
                  {{ msg.content }}
                </div>
              </div>
            </div>
          </div>
        </template>

        <!-- Tab 2：直播简介（嵌入侧栏，完全不遮挡直播画面） -->
        <template v-else>
          <div class="intro-panel">
            <div v-if="room.cover_url" class="intro-cover">
              <img :src="room.cover_url" :alt="room.title" />
            </div>

            <div class="intro-badges">
              <span class="pill" :class="resolveRoomStatusDisplay(room).pillClass">
                <span v-if="resolveRoomStatusDisplay(room).showLiveDot" class="live-dot" />
                {{ resolveRoomStatusDisplay(room).label }}
              </span>
              <span v-if="resolveRoomStatusDisplay(room).showReplayBadge" class="pill pill-replay">
                可回放
              </span>
              <span class="pill" :class="room.stream_mode === 'rtmp' ? 'pill-assistant' : 'pill-ended'">
                {{ room.stream_mode === 'rtmp' ? '实时共享直播' : '精选录播专场' }}
              </span>
              <span v-if="room.layout_mode === 'portrait'" class="pill pill-ended">竖屏</span>
            </div>

            <h2 class="intro-title">{{ room.title }}</h2>

            <div class="intro-meta-card">
              <div v-if="room.speaker_name" class="intro-meta-row">
                <span class="intro-meta-label">主讲嘉宾</span>
                <span class="intro-meta-value speaker-val">
                  <span class="speaker-avatar">{{ room.speaker_name.slice(0, 1) }}</span>
                  <span>{{ room.speaker_name }}</span>
                </span>
              </div>
              <div class="intro-meta-row">
                <span class="intro-meta-label">开播时间</span>
                <span class="intro-meta-value tabular-nums">{{ formatDateTime(room.scheduled_start_at) }}</span>
              </div>
              <div class="intro-meta-row">
                <span class="intro-meta-label">房间号码</span>
                <span class="intro-meta-value tabular-nums">
                  <span>{{ room.room_code }}</span>
                  <button type="button" class="inline-copy-btn" @click="copyLink">复制邀请</button>
                </span>
              </div>
              <div v-if="room.column" class="intro-meta-row">
                <span class="intro-meta-label">所属专栏</span>
                <router-link
                  :to="withFromQuery(`/column/${room.column.id}`, `/room/${room.room_code}`)"
                  class="intro-col-link"
                >
                  {{ room.column.title }} →
                </router-link>
              </div>
            </div>

            <div class="intro-section">
              <div class="intro-section-title">本场介绍</div>
              <p class="intro-desc">{{ room.description || '高清企业线上直播专场，欢迎在互动讨论区随时提问交流。' }}</p>
            </div>
          </div>
        </template>

        <!-- 底部常驻互动 / 抖音风点赞栏（切换 Tab 不中断飘心动画） -->
        <div class="chat-composer">
          <form v-if="sideTab === 'chat'" class="composer-form" @submit.prevent="sendMessage">
            <input
              v-model="messageInput"
              class="input composer-input"
              :disabled="Boolean(inputDisabledReason) || sending"
              :placeholder="inputDisabledReason || '说点什么参与互动...'"
              maxlength="500"
            />
            <button
              type="submit"
              class="btn btn-primary btn-sm"
              :disabled="Boolean(inputDisabledReason) || sending || !messageInput.trim()"
            >
              发送
            </button>
          </form>

          <div v-else class="intro-like-prompt">
            <span>{{ room.effective_status === 'live' ? '双击直播画面或长按右侧按钮连续点赞' : '点按右侧按钮为本场精彩内容点赞' }}</span>
          </div>

          <div class="like-dock">
            <LikeFloatingStream
              ref="likeStreamRef"
              :combo-count="likeComboCount"
              :combo-pulse-key="likeComboPulseKey"
            />
            <button
              type="button"
              class="like-fab"
              :class="{ pulsing: likePulse }"
              title="点击或长按连续点赞（直播画面也可双击连赞）"
              aria-label="点赞支持"
              @pointerdown="onLikeBtnPointerDown"
              @pointerup="stopLikeHold"
              @pointerleave="stopLikeHold"
              @pointercancel="stopLikeHold"
              @keydown.enter.prevent="triggerLocalLike"
              @keydown.space.prevent="triggerLocalLike"
            >
              <span v-if="likeRippleKey > 0" :key="likeRippleKey" class="like-fab-ripple" aria-hidden="true" />
              <svg class="like-fab-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z" />
              </svg>
              <span v-if="room.display_like_count !== null" class="like-fab-count tabular-nums">
                {{ formatLikeCount(room.display_like_count) }}
              </span>
            </button>
          </div>
        </div>
      </aside>
    </main>

    <!-- 被踢出直播间 / 异地顶号提示弹窗 -->
    <div v-if="kickedReason" class="modal-backdrop">
      <div class="modal-panel" style="max-width: 420px;">
        <div class="modal-header">
          <h3>{{ kickedBySession ? '账号已在其他设备登录' : '已离开直播间' }}</h3>
        </div>
        <div class="modal-body">
          <p style="margin: 0; color: var(--text-secondary);">{{ kickedReason }}</p>
        </div>
        <div class="modal-footer">
          <router-link
            v-if="kickedBySession"
            :to="{ path: '/login', query: { redirect: route.fullPath } }"
            class="btn btn-primary"
          >
            重新登录
          </router-link>
          <router-link v-else to="/" class="btn btn-primary">返回观看大厅</router-link>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.room-page {
  height: 100vh;
  display: flex;
  flex-direction: column;
  background: var(--bg-canvas);
  overflow: hidden;
}
.room-topbar {
  height: 54px;
  flex-shrink: 0;
  padding: 0 18px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-topbar);
  backdrop-filter: blur(12px);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.topbar-left,
.topbar-right {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.topbar-right {
  flex-shrink: 0;
}
.back-btn {
  padding: 5px 10px;
  border-radius: 8px;
  background: var(--bg-subtle);
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
  flex-shrink: 0;
}
.back-btn:hover {
  color: var(--text-primary);
  background: var(--bg-subtle-hover);
}
.divider {
  width: 1px;
  height: 18px;
  background: var(--border-subtle);
  flex-shrink: 0;
}
.room-head-title {
  font-size: 14px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 360px;
}
.status-pill {
  white-space: nowrap;
  flex-shrink: 0;
}
.metric-chip {
  font-size: 12px;
  color: var(--text-primary);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  padding: 4px 10px;
  border-radius: 999px;
  white-space: nowrap;
  flex-shrink: 0;
}
.topbar-action-btn {
  white-space: nowrap;
  flex-shrink: 0;
}

.center-panel {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  color: var(--text-secondary);
}
.error-card {
  max-width: 440px;
  padding: 28px;
  text-align: center;
}
.error-card h2 {
  margin: 0 0 8px;
}
.error-card p {
  margin: 0 0 20px;
  color: var(--text-secondary);
}

/* Preview / Ended */
.preview-shell {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding: 28px 20px;
}
.preview-card {
  width: 100%;
  max-width: 920px;
  margin: auto 0;
  display: grid;
  grid-template-columns: 1.05fr 0.95fr;
  overflow: hidden;
}
.preview-media {
  position: relative;
  min-height: 320px;
  background: linear-gradient(135deg, #172138, #0b101d);
}
.preview-media img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.preview-cover-fallback {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 22px;
  font-weight: 700;
  color: rgba(255, 255, 255, 0.25);
}
.preview-status-overlay {
  position: absolute;
  top: 14px;
  left: 14px;
}
.preview-body {
  padding: 28px;
  display: flex;
  flex-direction: column;
}
.preview-meta-top {
  display: flex;
  justify-content: space-between;
  font-size: 12px;
  color: var(--text-muted);
  margin-bottom: 10px;
}
.col-tag {
  color: var(--sky);
}
.preview-body h1 {
  margin: 0 0 10px;
  font-size: 22px;
  line-height: 1.3;
}
.preview-info-line {
  display: flex;
  flex-wrap: wrap;
  gap: 14px;
  font-size: 13px;
  color: var(--text-secondary);
  margin-bottom: 18px;
}
.countdown-box {
  background: rgba(255, 90, 31, 0.08);
  border: 1px solid rgba(255, 90, 31, 0.28);
  border-radius: 12px;
  padding: 14px 16px;
  margin-bottom: 16px;
}
.countdown-label {
  font-size: 12px;
  color: var(--accent-text);
  margin-bottom: 8px;
}
.countdown-digits {
  display: flex;
  align-items: baseline;
  gap: 8px;
}
.cd-unit {
  display: inline-flex;
  align-items: baseline;
  gap: 3px;
}
.cd-num {
  font-size: 26px;
  font-weight: 700;
  color: var(--text-primary);
}
.cd-txt {
  font-size: 12px;
  color: var(--text-secondary);
}
.cd-sep {
  font-size: 22px;
  color: var(--text-muted);
}
.waiting-push-row {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 15px;
  font-weight: 600;
  color: var(--text-primary);
}
.preview-desc {
  margin: 0 0 20px;
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 1.65;
  flex: 1;
}
.preview-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}
.ended-card {
  max-width: 560px;
  width: 100%;
  margin: auto 0;
  padding: 40px 32px;
  text-align: center;
}
.ended-badge {
  display: inline-block;
  font-size: 11px;
  letter-spacing: 0.14em;
  color: var(--text-muted);
  border: 1px solid var(--border-strong);
  padding: 3px 10px;
  border-radius: 999px;
  margin-bottom: 14px;
}
.ended-card h1 {
  margin: 0 0 10px;
  font-size: 22px;
}
.ended-sub {
  margin: 0 0 18px;
  color: var(--text-secondary);
  line-height: 1.7;
}

/* Live Workspace: PC 左右分栏 */
.live-workspace {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 1fr 360px;
}
.stage-column {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: #050810;
}
.stage-viewport {
  position: relative;
  flex: 1;
  min-height: 0;
}
.stage-footer {
  padding: 10px 18px;
  background: var(--bg-surface);
  border-top: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}
.footer-info {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.speaker-pill {
  padding: 2px 9px;
  border-radius: 6px;
  background: var(--bg-elevated);
  font-size: 12px;
  color: var(--text-primary);
  flex-shrink: 0;
}
.footer-desc {
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* Chat Column */
.chat-column {
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: var(--bg-surface);
  border-left: 1px solid var(--border-subtle);
}
.chat-header {
  padding: 0 14px;
  height: 46px;
  flex-shrink: 0;
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.side-tabs {
  display: flex;
  align-items: stretch;
  gap: 18px;
  height: 100%;
}
.side-tab-btn {
  position: relative;
  border: none;
  background: transparent;
  padding: 0 2px;
  height: 100%;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 14px;
  font-weight: 500;
  color: var(--text-secondary);
  transition: color 0.15s ease;
}
.side-tab-btn:hover {
  color: var(--text-primary);
}
.side-tab-btn.active {
  color: var(--text-primary);
  font-weight: 600;
}
.side-tab-btn.active::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 2px;
  border-radius: 2px 2px 0 0;
  background: var(--accent);
}
.unread-badge {
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--accent);
  color: #fff;
  font-size: 10px;
  font-weight: 700;
  line-height: 1.4;
}
.chat-sub {
  font-size: 12px;
  color: var(--text-muted);
  white-space: nowrap;
  flex-shrink: 0;
}

/* 直播简介内嵌侧栏 */
.intro-panel {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.intro-cover {
  border-radius: 10px;
  overflow: hidden;
  aspect-ratio: 16 / 9;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  flex-shrink: 0;
}
.intro-cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.intro-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.intro-title {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  line-height: 1.4;
  color: var(--text-primary);
}
.intro-meta-card {
  padding: 12px 14px;
  border-radius: 10px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.intro-meta-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-size: 12px;
}
.intro-meta-label {
  color: var(--text-muted);
  flex-shrink: 0;
}
.intro-meta-value {
  color: var(--text-primary);
  display: inline-flex;
  align-items: center;
  gap: 8px;
  text-align: right;
  min-width: 0;
}
.speaker-val {
  font-weight: 600;
}
.speaker-avatar {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: linear-gradient(135deg, #ff5a1f, #fb923c);
  color: #fff;
  font-size: 11px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.inline-copy-btn {
  border: 1px solid var(--border-strong);
  background: var(--bg-subtle);
  color: var(--text-secondary);
  border-radius: 6px;
  padding: 1px 7px;
  font-size: 11px;
}
.inline-copy-btn:hover {
  border-color: var(--accent);
  color: var(--text-primary);
}
.intro-col-link {
  color: var(--sky);
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.intro-col-link:hover {
  text-decoration: underline;
}
.intro-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.intro-section-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-muted);
  letter-spacing: 0.04em;
}
.intro-desc {
  margin: 0;
  font-size: 13px;
  line-height: 1.75;
  color: var(--text-secondary);
  white-space: pre-wrap;
  word-break: break-word;
}
.announcement-bar {
  padding: 9px 14px;
  background: var(--amber-soft);
  border-bottom: 1px solid var(--pill-preview-border);
  display: flex;
  align-items: flex-start;
  gap: 8px;
  font-size: 12px;
  color: var(--pill-preview-text);
}
.ann-label {
  background: rgba(245, 158, 11, 0.22);
  padding: 1px 6px;
  border-radius: 4px;
  font-weight: 600;
  flex-shrink: 0;
}
.pinned-bar {
  padding: 8px 14px;
  background: var(--sky-soft);
  border-bottom: 1px solid var(--pill-assistant-border);
  font-size: 12px;
  line-height: 1.5;
}
.pin-tag {
  display: inline-block;
  padding: 0 6px;
  margin-right: 6px;
  border-radius: 4px;
  background: var(--pill-assistant-bg);
  color: var(--pill-assistant-text);
  font-size: 10px;
  font-weight: 600;
}
.pin-author {
  color: var(--sky);
  font-weight: 600;
}
.pin-content {
  color: var(--text-primary);
}

.chat-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.chat-empty {
  margin: auto 0;
  text-align: center;
  color: var(--text-muted);
  font-size: 12px;
  padding: 20px;
}
.chat-item {
  display: flex;
  align-items: flex-start;
  gap: 9px;
}
.chat-avatar {
  margin-top: 2px;
}
.chat-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.chat-item-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.chat-badge {
  padding: 0 6px;
  font-size: 10px;
  line-height: 1.5;
}
.chat-sender {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.chat-sender.is-staff {
  color: var(--accent-text);
}
.chat-time {
  margin-left: auto;
  font-size: 11px;
  color: var(--text-muted);
  flex-shrink: 0;
}
.chat-bubble {
  display: inline-block;
  max-width: 100%;
  padding: 6px 10px;
  border-radius: 2px 10px 10px 10px;
  background: var(--bg-subtle);
  font-size: 13px;
  color: var(--text-primary);
  word-break: break-word;
  line-height: 1.5;
}
.chat-bubble.is-staff-bubble {
  background: var(--accent-soft);
  border: 1px solid rgba(255, 90, 31, 0.22);
}

.chat-composer {
  position: relative;
  width: 100%;
  max-width: 100%;
  box-sizing: border-box;
  padding: 10px 12px calc(10px + env(safe-area-inset-bottom));
  border-top: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  display: flex;
  align-items: center;
  gap: 10px;
}
.composer-form {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.composer-form .btn {
  flex-shrink: 0;
  white-space: nowrap;
}
.composer-input {
  flex: 1;
  min-width: 0;
  width: 0;
  padding: 8px 11px;
  font-size: 13px;
}
.intro-like-prompt {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.4;
}
.like-dock {
  position: relative;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.like-fab {
  position: relative;
  width: 44px;
  height: 44px;
  padding: 0;
  border-radius: 50%;
  border: 1px solid rgba(255, 110, 128, 0.55);
  background: linear-gradient(145deg, #ff3366 0%, #ff6b2b 100%);
  color: #fff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  user-select: none;
  touch-action: manipulation;
  box-shadow: 0 6px 18px rgba(255, 68, 95, 0.42), inset 0 1px 0 rgba(255, 255, 255, 0.3);
  transition: transform 0.14s cubic-bezier(0.22, 1.4, 0.36, 1), box-shadow 0.16s ease, filter 0.16s ease;
}
.like-fab:hover {
  filter: brightness(1.08);
  box-shadow: 0 8px 22px rgba(255, 68, 95, 0.55), inset 0 1px 0 rgba(255, 255, 255, 0.38);
}
.like-fab.pulsing {
  transform: scale(1.16);
}
.like-fab-icon {
  width: 21px;
  height: 21px;
  display: block;
  filter: drop-shadow(0 2px 4px rgba(130, 10, 35, 0.4));
}
.like-fab-ripple {
  position: absolute;
  inset: -2px;
  border-radius: 50%;
  border: 2px solid rgba(255, 92, 118, 0.85);
  pointer-events: none;
  animation: like-fab-ring 0.46s cubic-bezier(0.16, 1, 0.3, 1) forwards;
}
@keyframes like-fab-ring {
  0% {
    opacity: 0.9;
    transform: scale(0.92);
  }
  100% {
    opacity: 0;
    transform: scale(1.65);
  }
}
.like-fab-count {
  position: absolute;
  top: -7px;
  right: -2px;
  min-width: 22px;
  height: 18px;
  padding: 0 5px;
  border-radius: 999px;
  background: #0f172a;
  border: 1px solid rgba(255, 110, 128, 0.65);
  color: #fecdd3;
  font-size: 10px;
  font-weight: 700;
  line-height: 16px;
  text-align: center;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.45);
  pointer-events: none;
}

/* Mobile 上下分栏 */
@media (max-width: 900px) {
  .room-page {
    height: 100dvh;
    width: 100%;
    max-width: 100vw;
    overflow-x: hidden;
  }
  .live-workspace {
    grid-template-columns: 1fr;
    grid-template-rows: auto 1fr;
    max-width: 100vw;
    overflow-x: hidden;
  }
  .room-topbar {
    padding: 0 10px;
    gap: 6px;
  }
  .topbar-left,
  .topbar-right {
    gap: 6px;
  }
  .room-brand,
  .divider {
    display: none;
  }
  .room-head-title {
    max-width: 120px;
    font-size: 13px;
  }
  .preview-shell {
    padding: 16px 12px 28px;
  }
  .preview-card {
    grid-template-columns: 1fr;
  }
  .preview-media {
    min-height: 190px;
  }
  .preview-body {
    padding: 18px 16px;
  }
  .mode-landscape .stage-viewport {
    flex: none;
    height: min(30vh, 220px);
  }
  .mode-portrait .stage-viewport {
    flex: none;
    height: min(42vh, 340px);
  }
  .stage-footer {
    display: none;
  }
  .chat-column {
    border-left: none;
    border-top: 1px solid var(--border-subtle);
    min-width: 0;
    min-height: 0;
    max-width: 100vw;
    overflow-x: hidden;
  }
  .chat-composer {
    flex-shrink: 0;
    padding: 8px 10px calc(8px + env(safe-area-inset-bottom));
    gap: 8px;
  }
  .composer-form {
    gap: 6px;
  }
  .composer-input {
    font-size: 16px;
    line-height: 1.35;
    padding: 8px 10px;
  }
  .composer-form .btn {
    padding: 8px 12px;
    font-size: 14px;
  }
  .like-fab {
    width: 40px;
    height: 40px;
  }
}
@media (max-width: 600px) {
  .room-head-title {
    display: none;
  }
  .metric-unit {
    display: none;
  }
  .metric-chip {
    padding: 3px 8px;
    font-size: 11px;
  }
  .topbar-action-btn {
    padding: 4px 8px;
    font-size: 11px;
  }
}
</style>
