<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { API_BASE, ApiError, apiRequest, copyToClipboard, formatDateTime } from '../../api/client';
import DarkNumberInput from '../../components/DarkNumberInput.vue';
import DarkSelect, { type DarkSelectOption } from '../../components/DarkSelect.vue';
import LiveVideoPlayer from '../../components/LiveVideoPlayer.vue';
import WechatShareModal from '../../components/WechatShareModal.vue';
import { withFromQuery } from '../../composables/useBackNavigation';
import { useSiteBrand } from '../../composables/useSiteBrand';
import { useToast } from '../../composables/useToast';
import type {
  AdminActor,
  AdminLiveRoom,
  LiveBanItem,
  LiveMessageItem,
  LiveStreamConfigResponse,
} from '../../types';
import { resolveRoomStatusDisplay } from '../../utils/roomStatus';

const route = useRoute();
const router = useRouter();
const toast = useToast();
const { siteBrand } = useSiteBrand();
const adminActor = inject<Ref<AdminActor | null>>('adminActor');
const showWechatShareModal = ref(false);

const rooms = ref<AdminLiveRoom[]>([]);
const selectedRoomId = ref('');
const room = ref<AdminLiveRoom | null>(null);
const messages = ref<LiveMessageItem[]>([]);
const activeBans = ref<LiveBanItem[]>([]);
const nicknamePool = ref<string[]>([]);
const streamConfig = ref<LiveStreamConfigResponse | null>(null);
const studioTokens = ref<Array<{
  id: string;
  label: string;
  speaker_name: string;
  expires_at: string;
  revoked_at: string | null;
  created_at: string;
}>>([]);
const guestSpeakerName = ref('');
const guestTtlHours = ref(12);
const latestGuestLink = ref('');
const latestGuestTokenId = ref<string | null>(null);
const showGuestDrawer = ref(false);
const streamActionBusy = ref(false);
const loading = ref(true);

// 右栏实时画面监看状态（默认展开、默认静音防回声、不计入观众在线人数）
const monitorExpanded = ref(true);
const monitorDanmakuEnabled = ref(false);
const monitorPlayerRef = ref<InstanceType<typeof LiveVideoPlayer> | null>(null);
const consoleStudioActive = ref(false);
const consoleRelayActive = ref(false);
const consoleRelayVersion = ref(0);

// 公屏快速筛选
const feedFilter = ref<'all' | 'shadow' | 'viewer'>('all');

const feedRef = ref<HTMLDivElement | null>(null);
let sse: EventSource | null = null;

// 控场发言 & 暖场表单（默认手动发送暖场）
const chatTab = ref<'warmup' | 'ai_warmup' | 'staff'>('warmup');
const staffContent = ref('');
const staffBadge = ref<'主持人' | '助教'>('主持人');
const warmupNickname = ref('');
const warmupContent = ref('');

// 实时参数控制（仅通过基数调整展示值，人数基数默认 50，点赞基数默认 30）
const announcementDraft = ref('');
const onlineBase = ref(50);
const showOnline = ref(true);
const likeBase = ref(30);
const showLike = ref(true);
const globalMute = ref(false);

// AI 实时暖场双开关控制状态
const aiWarmupEnabled = ref(false);
const aiWarmupFrequency = ref<'low' | 'medium' | 'high'>('low');
const aiWarmupYieldActive = ref(true);
const aiAvailable = ref(true);
const aiAsrConnected = ref(false);
const aiTranscriptPreview = ref('');
const aiWarmupSentCount = ref(0);
const savingAiWarmup = ref(false);
const triggeringAiWarmup = ref(false);
let aiStatusTimer: ReturnType<typeof setInterval> | null = null;

const aiFreqOptions: DarkSelectOption<'low' | 'medium' | 'high'>[] = [
  { value: 'low', label: '低频 (45–75秒)' },
  { value: 'medium', label: '中频 (25–45秒)' },
  { value: 'high', label: '高频 (15–25秒)' },
];

// 拉黑/禁言弹窗
const banModal = ref<{
  open: boolean;
  viewerUserId: string;
  viewerUsername: string;
  viewerDisplayName: string;
  banType: 'mute' | 'kick';
  scope: 'room' | 'global';
  hideHistory: boolean;
  reason: string;
}>({
  open: false,
  viewerUserId: '',
  viewerUsername: '',
  viewerDisplayName: '',
  banType: 'kick',
  scope: 'room',
  hideHistory: true,
  reason: '',
});

const isSuper = computed(() => adminActor?.value?.role === 'super');

const shadowMessageCount = computed(() => messages.value.filter((m) => m.status === 'shadow_hidden').length);
const viewerMessageCount = computed(() => messages.value.filter((m) => m.msg_type === 'viewer').length);
const filteredMessages = computed(() => {
  if (feedFilter.value === 'shadow') return messages.value.filter((m) => m.status === 'shadow_hidden');
  if (feedFilter.value === 'viewer') return messages.value.filter((m) => m.msg_type === 'viewer');
  return messages.value;
});

const activeGuestTokenCount = computed(() =>
  studioTokens.value.filter((t) => !t.revoked_at && new Date(t.expires_at).getTime() > Date.now()).length,
);

const monitorCanPlay = computed(() =>
  Boolean(room.value && (room.value.effective_status === 'live' || room.value.effective_status === 'replay')),
);

const consoleHttpRelayUrl = computed(() => {
  const r = room.value;
  if (!r || !monitorExpanded.value) return '';
  if (
    r.stream_mode === 'rtmp' &&
    r.effective_status === 'live' &&
    r.push_status === 'pushing' &&
    !r.flv_play_url &&
    !r.hls_play_url &&
    (consoleRelayActive.value || consoleStudioActive.value)
  ) {
    return `${API_BASE}/live/admin/rooms/${encodeURIComponent(r.id)}/live.webm?v=${consoleRelayVersion.value}`;
  }
  return '';
});

const monitorStatusMeta = computed(() => {
  const r = room.value;
  if (!r) {
    return { label: '', pillClass: 'pill-ended', emptyTitle: '', emptyDesc: '' };
  }
  const disp = resolveRoomStatusDisplay(r);
  if (r.effective_status === 'live') {
    return {
      label: disp.label === '信号中断' ? '信号中断 · 等待重连' : disp.label,
      pillClass: disp.pillClass,
      emptyTitle: '',
      emptyDesc: '',
    };
  }
  if (r.effective_status === 'replay') {
    return { label: '已结束 · 可回放', pillClass: 'pill-ended', emptyTitle: '', emptyDesc: '' };
  }
  if (r.effective_status === 'preview') {
    return {
      label: disp.label,
      pillClass: disp.pillClass,
      emptyTitle: '直播尚未开始',
      emptyDesc: r.stream_mode === 'rtmp'
        ? '讲师在开播台点击「开始直播」或推流接入后，此处将自动呈现实时画面。'
        : '到点开播或点击上方「立即开播」后，此处将自动同步直播画面。',
    };
  }
  if (r.effective_status === 'ended') {
    return {
      label: '已结束',
      pillClass: 'pill-ended',
      emptyTitle: '本场直播已结束',
      emptyDesc: '当前未开放回放；点击上方「一键开放回放」后可在此实时预览回放画面。',
    };
  }
  return {
    label: '草稿',
    pillClass: 'pill-ended',
    emptyTitle: '草稿场次未开播',
    emptyDesc: '发布并开播后可在此实时监看画面。',
  };
});

const roomOptions = computed<DarkSelectOption<string>[]>(() =>
  rooms.value.map((r) => ({
    value: r.id,
    label: `[${r.stream_mode === 'rtmp' ? '共享屏幕' : '录播模拟'} · ${r.room_code}] ${r.title}`,
  })),
);

const guestTtlOptions: DarkSelectOption<number>[] = [
  { value: 4, label: '4 小时有效' },
  { value: 12, label: '12 小时有效' },
  { value: 24, label: '24 小时有效' },
  { value: 72, label: '3 天有效' },
];

const staffBadgeOptions: DarkSelectOption<'主持人' | '助教'>[] = [
  { value: '主持人', label: '主持人' },
  { value: '助教', label: '助教' },
];

const banTypeOptions: DarkSelectOption<'mute' | 'kick'>[] = [
  { value: 'mute', label: '仅禁言', hint: '仍可观看，无法发言' },
  { value: 'kick', label: '踢出并禁止再次进入', hint: 'SSE 实时踢下线' },
];

const banScopeOptions = computed<DarkSelectOption<'room' | 'global'>[]>(() => {
  const list: DarkSelectOption<'room' | 'global'>[] = [{ value: 'room', label: '仅本场直播' }];
  if (isSuper.value) {
    list.push({ value: 'global', label: '全部直播间', hint: '全站拉黑' });
  }
  return list;
});

function scrollFeedBottom() {
  void nextTick(() => {
    const el = feedRef.value;
    if (el) el.scrollTop = el.scrollHeight;
  });
}

function disconnectSse() {
  if (sse) {
    sse.close();
    sse = null;
  }
}

function connectConsoleSse(roomId: string) {
  disconnectSse();
  const es = new EventSource(`${API_BASE}/live/admin/rooms/${encodeURIComponent(roomId)}/console/stream`, {
    withCredentials: true,
  });
  sse = es;

  es.addEventListener('connected', (ev) => {
    try {
      const payload = JSON.parse((ev as MessageEvent).data) as {
        studio_active?: boolean;
        relay_active?: boolean;
      };
      consoleStudioActive.value = Boolean(payload.studio_active);
      consoleRelayActive.value = Boolean(payload.relay_active);
      if (consoleRelayActive.value || consoleStudioActive.value) {
        consoleRelayVersion.value += 1;
      }
    } catch {
      // ignore
    }
  });

  es.addEventListener('studio_live_ready', () => {
    consoleStudioActive.value = true;
    consoleRelayActive.value = true;
    consoleRelayVersion.value += 1;
  });

  es.addEventListener('message', (ev) => {
    try {
      const msg = JSON.parse((ev as MessageEvent).data) as LiveMessageItem;
      if (!messages.value.some((m) => m.id === msg.id)) {
        messages.value.push(msg);
        scrollFeedBottom();
        if (msg.status === 'visible' && monitorExpanded.value && monitorDanmakuEnabled.value) {
          monitorPlayerRef.value?.pushDanmaku(msg.content, msg.sender_badge);
        }
      }
    } catch {
      // ignore
    }
  });

  es.addEventListener('message_approved', (ev) => {
    try {
      const { message } = JSON.parse((ev as MessageEvent).data) as { message?: LiveMessageItem };
      if (!message) return;
      const idx = messages.value.findIndex((m) => m.id === message.id);
      if (idx >= 0) {
        messages.value[idx] = { ...messages.value[idx]!, ...message, status: 'visible' };
      }
    } catch {
      // ignore
    }
  });

  es.addEventListener('message_deleted', (ev) => {
    try {
      const { message_id } = JSON.parse((ev as MessageEvent).data) as { message_id: string };
      messages.value = messages.value.filter((m) => m.id !== message_id);
      if (room.value && room.value.pinned_message_id === message_id) {
        room.value.pinned_message_id = null;
        room.value.pinned_message = null;
      }
    } catch {
      // ignore
    }
  });

  es.addEventListener('messages_hidden', (ev) => {
    try {
      const { message_ids } = JSON.parse((ev as MessageEvent).data) as { message_ids: string[] };
      const set = new Set(message_ids || []);
      messages.value = messages.value.filter((m) => !set.has(m.id));
      if (room.value && room.value.pinned_message_id && set.has(room.value.pinned_message_id)) {
        room.value.pinned_message_id = null;
        room.value.pinned_message = null;
      }
    } catch {
      // ignore
    }
  });

  es.addEventListener('console_metrics', (ev) => {
    try {
      const m = JSON.parse((ev as MessageEvent).data) as Partial<AdminLiveRoom>;
      if (room.value) room.value = { ...room.value, ...m };
    } catch {
      // ignore
    }
  });

  es.addEventListener('room_state', (ev) => {
    try {
      const next = JSON.parse((ev as MessageEvent).data) as Partial<AdminLiveRoom>;
      const prevStatus = room.value?.effective_status;
      const prevPush = room.value?.push_status;
      if (room.value) room.value = { ...room.value, ...next };
      if (typeof next.global_mute === 'boolean') globalMute.value = next.global_mute;
      if (room.value) {
        if (room.value.effective_status !== 'live' || room.value.push_status !== 'pushing') {
          consoleRelayActive.value = false;
        } else if (prevPush !== 'pushing' && room.value.stream_mode === 'rtmp') {
          consoleRelayVersion.value += 1;
        }
        // 状态切换为 live/replay 但缺少视频 URL 时，补拉一次最新场次信息（如停播后自动入库回放）
        if (
          prevStatus !== room.value.effective_status &&
          (room.value.effective_status === 'live' || room.value.effective_status === 'replay') &&
          !room.value.video_url
        ) {
          void refreshConsoleRoomOnly(room.value.id);
        }
      }
    } catch {
      // ignore
    }
  });
}

let consoleLoadSeq = 0;
const statusActionBusy = ref(false);
const savingControl = ref(false);
const sendingStaff = ref(false);
const sendingWarmup = ref(false);
const banBusy = ref(false);

function statusLabel(target: AdminLiveRoom): string {
  const disp = resolveRoomStatusDisplay(target);
  return disp.showReplayBadge ? `${disp.label}（可回放）` : disp.label;
}

async function loadRoomList() {
  try {
    const data = await apiRequest<{ rooms: AdminLiveRoom[] }>('/live/admin/rooms');
    rooms.value = data.rooms;
    const paramId = typeof route.params.roomId === 'string' ? route.params.roomId : '';
    if (paramId && rooms.value.some((r) => r.id === paramId)) {
      selectedRoomId.value = paramId;
    } else if (!selectedRoomId.value && rooms.value.length > 0) {
      selectedRoomId.value = rooms.value[0]!.id;
    } else if (!rooms.value.length) {
      loading.value = false;
    }
  } catch (err) {
    loading.value = false;
    toast.error(err instanceof ApiError ? err.message : '加载场次列表失败');
  }
}

async function loadConsole(roomId: string) {
  if (!roomId) {
    loading.value = false;
    return;
  }
  const seq = ++consoleLoadSeq;
  disconnectSse();
  latestGuestLink.value = '';
  latestGuestTokenId.value = null;
  showGuestDrawer.value = false;
  consoleStudioActive.value = false;
  consoleRelayActive.value = false;
  feedFilter.value = 'all';
  staffContent.value = '';
  warmupContent.value = '';
  guestSpeakerName.value = '';
  banModal.value.open = false;
  loading.value = true;
  try {
    const data = await apiRequest<{
      actor: { badge_label: '主持人' | '助教' };
      room: AdminLiveRoom;
      messages: LiveMessageItem[];
      active_bans: LiveBanItem[];
      nickname_pool: string[];
      studio_active?: boolean;
      relay_active?: boolean;
    }>(`/live/admin/rooms/${encodeURIComponent(roomId)}/console`);
    if (seq !== consoleLoadSeq) return;
    room.value = data.room;
    messages.value = data.messages;
    activeBans.value = data.active_bans;
    nicknamePool.value = data.nickname_pool;
    staffBadge.value = data.actor.badge_label;
    consoleStudioActive.value = Boolean(data.studio_active);
    consoleRelayActive.value = Boolean(data.relay_active);
    if (consoleRelayActive.value || consoleStudioActive.value) {
      consoleRelayVersion.value += 1;
    }

    announcementDraft.value = data.room.announcement;
    onlineBase.value = data.room.online_base;
    showOnline.value = data.room.show_online_count;
    likeBase.value = data.room.like_base;
    showLike.value = data.room.show_like_count;
    globalMute.value = data.room.global_mute;
    aiWarmupEnabled.value = Boolean(data.room.ai_warmup_enabled);
    aiWarmupFrequency.value = data.room.ai_warmup_frequency ?? 'low';
    aiWarmupYieldActive.value = data.room.ai_warmup_yield_active !== false;
    void refreshAiWarmupStatus(data.room.id);

    scrollFeedBottom();
    connectConsoleSse(roomId);
    if (data.room.stream_mode === 'rtmp') {
      await Promise.all([loadStreamConfig(roomId), loadStudioTokens(roomId)]);
    } else {
      streamConfig.value = null;
      studioTokens.value = [];
    }
  } catch (err) {
    if (seq !== consoleLoadSeq) return;
    toast.error(err instanceof ApiError ? err.message : '加载控场台失败');
  } finally {
    if (seq === consoleLoadSeq) loading.value = false;
  }
}

async function refreshConsoleRoomOnly(roomId: string) {
  try {
    const data = await apiRequest<{
      room: AdminLiveRoom;
      studio_active?: boolean;
      relay_active?: boolean;
    }>(`/live/admin/rooms/${encodeURIComponent(roomId)}/console`);
    if (room.value?.id === roomId) {
      room.value = data.room;
      consoleStudioActive.value = Boolean(data.studio_active);
      consoleRelayActive.value = Boolean(data.relay_active);
    }
  } catch {
    // ignore
  }
}

async function loadStreamConfig(roomId: string) {
  try {
    streamConfig.value = await apiRequest<LiveStreamConfigResponse>(
      `/live/admin/rooms/${encodeURIComponent(roomId)}/stream-config`,
    );
  } catch {
    streamConfig.value = null;
  }
}

function openWechatShareModal() {
  if (!room.value) return;
  showWechatShareModal.value = true;
}

async function loadStudioTokens(roomId: string) {
  try {
    const res = await apiRequest<{
      tokens: Array<{
        id: string;
        label: string;
        speaker_name: string;
        expires_at: string;
        revoked_at: string | null;
        created_at: string;
      }>;
    }>(`/live/admin/rooms/${encodeURIComponent(roomId)}/studio-tokens`);
    studioTokens.value = res.tokens;
    if (latestGuestTokenId.value) {
      const currentToken = res.tokens.find((t) => t.id === latestGuestTokenId.value);
      const isExpired = currentToken ? new Date(currentToken.expires_at).getTime() <= Date.now() : true;
      if (!currentToken || currentToken.revoked_at || isExpired) {
        latestGuestLink.value = '';
        latestGuestTokenId.value = null;
      }
    }
  } catch {
    studioTokens.value = [];
  }
}

async function createGuestStudioLink() {
  if (!room.value) return;
  streamActionBusy.value = true;
  try {
    const res = await apiRequest<{ studio_path: string; token_info?: { id: string } }>(
      `/live/admin/rooms/${room.value.id}/studio-tokens`,
      {
        method: 'POST',
        body: {
          label: guestSpeakerName.value.trim() || '特邀讲师',
          speaker_name: guestSpeakerName.value.trim() || room.value.speaker_name || '特邀讲师',
          ttl_hours: Number(guestTtlHours.value) || 12,
        },
      },
    );
    const fullUrl = `${window.location.origin}${res.studio_path}`;
    latestGuestLink.value = fullUrl;
    latestGuestTokenId.value = res.token_info?.id ?? null;
    guestSpeakerName.value = '';
    await copyToClipboard(fullUrl);
    toast.success('已生成特邀讲师专属开播链接并复制到剪贴板');
    await loadStudioTokens(room.value.id);
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : '生成讲师链接失败');
  } finally {
    streamActionBusy.value = false;
  }
}

async function revokeGuestStudioToken(tokenId: string) {
  if (!room.value) return;
  if (!window.confirm('确认作废该特邀讲师开播链接吗？作废后链接将立即失效。')) return;
  try {
    await apiRequest(`/live/admin/rooms/${room.value.id}/studio-tokens/${tokenId}/revoke`, { method: 'POST' });
    if (!latestGuestTokenId.value || latestGuestTokenId.value === tokenId) {
      latestGuestLink.value = '';
      latestGuestTokenId.value = null;
    }
    toast.success('已作废该讲师开播链接');
    await loadStudioTokens(room.value.id);
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : '作废失败');
  }
}

async function copyField(val: string, label: string) {
  if (!val) return;
  const ok = await copyToClipboard(val);
  if (ok) toast.success(`已复制${label}`);
  else toast.error(`复制${label}失败，请手动选中复制`);
}

function onSelectRoom() {
  if (selectedRoomId.value) {
    void router.replace(`/admin/console/${selectedRoomId.value}`);
  }
}

async function triggerStatus(action: 'start_live' | 'end_live' | 'toggle_replay' | 'reset_scheduled') {
  if (!room.value || statusActionBusy.value) return;
  if (action === 'end_live' && !window.confirm('确认立即结束当前直播吗？所有在线观众画面将同步结束。')) return;
  statusActionBusy.value = true;
  try {
    const res = await apiRequest<{ room: AdminLiveRoom }>(`/live/admin/rooms/${room.value.id}/status`, {
      method: 'POST',
      body: {
        action,
        ...(action === 'toggle_replay' ? { replay_enabled: !room.value.replay_enabled } : {}),
      },
    });
    room.value = res.room;
    toast.success('直播状态已实时同步给全部观众');
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : '状态切换失败');
  } finally {
    statusActionBusy.value = false;
  }
}

async function saveControlParams() {
  if (!room.value || savingControl.value) return;
  savingControl.value = true;
  try {
    const res = await apiRequest<{ room: AdminLiveRoom }>(`/live/admin/rooms/${room.value.id}/control`, {
      method: 'POST',
      body: {
        announcement: announcementDraft.value.trim(),
        global_mute: globalMute.value,
        online_multiplier: 1,
        online_base: Math.max(0, Math.round(Number(onlineBase.value) || 0)),
        show_online_count: showOnline.value,
        like_multiplier: 1,
        like_base: Math.max(0, Math.round(Number(likeBase.value) || 0)),
        show_like_count: showLike.value,
      },
    });
    room.value = res.room;
    onlineBase.value = res.room.online_base;
    likeBase.value = res.room.like_base;
    toast.success('控场参数已实时生效');
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : '保存失败');
  } finally {
    savingControl.value = false;
  }
}

async function sendStaffMessage() {
  if (!room.value || !staffContent.value.trim() || sendingStaff.value) return;
  sendingStaff.value = true;
  try {
    await apiRequest(`/live/admin/rooms/${room.value.id}/messages`, {
      method: 'POST',
      body: {
        mode: 'staff',
        content: staffContent.value.trim(),
        badge_label: staffBadge.value,
      },
    });
    staffContent.value = '';
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : '发送失败');
  } finally {
    sendingStaff.value = false;
  }
}

function pickRandomName() {
  if (!nicknamePool.value.length) return;
  const idx = Math.floor(Math.random() * nicknamePool.value.length);
  warmupNickname.value = nicknamePool.value[idx] ?? '';
}

async function sendWarmupMessage() {
  if (!room.value || !warmupContent.value.trim() || sendingWarmup.value) return;
  sendingWarmup.value = true;
  try {
    await apiRequest(`/live/admin/rooms/${room.value.id}/messages`, {
      method: 'POST',
      body: {
        mode: 'warmup',
        nickname: warmupNickname.value.trim() || undefined,
        content: warmupContent.value.trim(),
      },
    });
    warmupContent.value = '';
    toast.success('暖场评论与弹幕已推送');
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : '发送暖场失败');
  } finally {
    sendingWarmup.value = false;
  }
}

async function pinMessage(messageId: string | null) {
  if (!room.value) return;
  try {
    const res = await apiRequest<{ pinned_message_id: string | null }>(`/live/admin/rooms/${room.value.id}/pin`, {
      method: 'POST',
      body: { message_id: messageId },
    });
    room.value.pinned_message_id = res.pinned_message_id;
    toast.success(messageId ? '已置顶该条消息' : '已取消置顶');
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : '置顶操作失败');
  }
}

async function approveMessage(messageId: string) {
  if (!room.value) return;
  try {
    const res = await apiRequest<{ message: LiveMessageItem }>(
      `/live/admin/rooms/${room.value.id}/messages/${messageId}/approve`,
      { method: 'POST' },
    );
    const idx = messages.value.findIndex((m) => m.id === messageId);
    if (idx >= 0) {
      messages.value[idx] = { ...messages.value[idx]!, ...res.message, status: 'visible' };
    }
    toast.success('已放行该条评论并广播给全体观众');
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : '放行失败');
  }
}

async function refreshAiWarmupStatus(roomId: string) {
  try {
    const st = await apiRequest<{
      ai_available: boolean;
      asr_connected: boolean;
      transcript_preview: string;
      warmup_sent_count: number;
    }>(`/live/admin/rooms/${encodeURIComponent(roomId)}/ai-warmup/status`);
    aiAvailable.value = st.ai_available;
    aiAsrConnected.value = st.asr_connected;
    aiTranscriptPreview.value = st.transcript_preview;
    aiWarmupSentCount.value = st.warmup_sent_count;
  } catch {
    // ignore transient status poll errors
  }
}

async function saveAiWarmupControl() {
  if (!room.value || savingAiWarmup.value) return;
  savingAiWarmup.value = true;
  try {
    const res = await apiRequest<{
      room: AdminLiveRoom;
      ai_available: boolean;
      ai_status: { asr_connected: boolean; transcript_preview: string; warmup_sent_count: number };
    }>(`/live/admin/rooms/${room.value.id}/ai-warmup/control`, {
      method: 'POST',
      body: {
        ai_warmup_enabled: aiWarmupEnabled.value,
        ai_warmup_frequency: aiWarmupFrequency.value,
        ai_warmup_yield_active: aiWarmupYieldActive.value,
      },
    });
    room.value = res.room;
    aiAvailable.value = res.ai_available;
    aiAsrConnected.value = res.ai_status.asr_connected;
    aiTranscriptPreview.value = res.ai_status.transcript_preview;
    aiWarmupSentCount.value = res.ai_status.warmup_sent_count;
    toast.success(aiWarmupEnabled.value ? 'AI 实时暖场已开启并同步生效' : '已关闭 AI 实时暖场');
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : '更新 AI 暖场开关失败');
  } finally {
    savingAiWarmup.value = false;
  }
}

async function triggerAiWarmupNow() {
  if (!room.value || triggeringAiWarmup.value) return;
  triggeringAiWarmup.value = true;
  try {
    await apiRequest(`/live/admin/rooms/${room.value.id}/ai-warmup/trigger-now`, { method: 'POST' });
    toast.success('AI 已结合本场内容发出一条拟真暖场评论');
    void refreshAiWarmupStatus(room.value.id);
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : 'AI 暖场发送失败');
  } finally {
    triggeringAiWarmup.value = false;
  }
}

async function deleteMessage(messageId: string) {
  if (!room.value) return;
  if (!window.confirm('确认删除这条公屏评论吗？')) return;
  try {
    await apiRequest(`/live/admin/rooms/${room.value.id}/messages/${messageId}`, { method: 'DELETE' });
    messages.value = messages.value.filter((m) => m.id !== messageId);
    if (room.value.pinned_message_id === messageId) {
      room.value.pinned_message_id = null;
      room.value.pinned_message = null;
    }
    toast.success('评论已删除');
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : '删除失败');
  }
}

function openBanDialog(msg: LiveMessageItem, banType: 'mute' | 'kick') {
  if (!msg.sender_user_id) return;
  banModal.value = {
    open: true,
    viewerUserId: msg.sender_user_id,
    viewerUsername: msg.sender_username ?? '',
    viewerDisplayName: msg.sender_name,
    banType,
    scope: 'room',
    hideHistory: true, // 默认勾选「同时隐藏该用户本场历史评论」
    reason: banType === 'kick' ? '违反直播间秩序' : '发言提醒，暂被禁言',
  };
}

async function refreshActiveBans(roomId: string) {
  try {
    const data = await apiRequest<{ active_bans: LiveBanItem[]; messages: LiveMessageItem[] }>(
      `/live/admin/rooms/${encodeURIComponent(roomId)}/console`,
    );
    activeBans.value = data.active_bans;
    messages.value = data.messages;
  } catch {
    // ignore refresh error
  }
}

async function confirmBan() {
  if (!room.value || banBusy.value) return;
  banBusy.value = true;
  try {
    const res = await apiRequest<{ hidden_message_count: number; kicked_connections: number }>('/live/admin/bans', {
      method: 'POST',
      body: {
        scope: banModal.value.scope,
        room_id: room.value.id,
        viewer_user_id: banModal.value.viewerUserId,
        viewer_username: banModal.value.viewerUsername,
        viewer_display_name: banModal.value.viewerDisplayName,
        ban_type: banModal.value.banType,
        hide_history: banModal.value.hideHistory,
        reason: banModal.value.reason.trim(),
      },
    });
    banModal.value.open = false;
    toast.success(
      banModal.value.banType === 'kick'
        ? `已踢出并拉黑（断开 ${res.kicked_connections} 个连接，隐藏 ${res.hidden_message_count} 条历史评论）`
        : `已禁言该观众（隐藏 ${res.hidden_message_count} 条历史评论）`,
    );
    await refreshActiveBans(room.value.id);
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : '操作失败');
  } finally {
    banBusy.value = false;
  }
}

async function liftBan(banId: string) {
  if (banBusy.value) return;
  banBusy.value = true;
  try {
    await apiRequest(`/live/admin/bans/${banId}/lift`, { method: 'POST' });
    toast.success('已解除封禁/禁言');
    if (room.value) await refreshActiveBans(room.value.id);
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : '解除失败');
  } finally {
    banBusy.value = false;
  }
}

watch(
  () => route.params.roomId,
  (newId) => {
    if (typeof newId === 'string' && newId && newId !== selectedRoomId.value) {
      selectedRoomId.value = newId;
    }
  },
);

watch(selectedRoomId, (id) => {
  if (id) void loadConsole(id);
});

onMounted(async () => {
  await loadRoomList();
  aiStatusTimer = setInterval(() => {
    if (room.value && aiWarmupEnabled.value) {
      void refreshAiWarmupStatus(room.value.id);
    }
  }, 6000);
});

onBeforeUnmount(() => {
  disconnectSse();
  if (aiStatusTimer) {
    clearInterval(aiStatusTimer);
    aiStatusTimer = null;
  }
});
</script>

<template>
  <div class="console-page">
    <div class="console-top">
      <div class="console-title-wrap">
        <h1>实时控场台</h1>
        <span class="sub">画面监看 · 公屏管控 · 暖场与氛围调控</span>
      </div>
      <div class="room-selector">
        <span
          v-if="room"
          class="pill"
          :class="room.stream_mode === 'rtmp' ? 'pill-assistant' : 'pill-warmup'"
        >
          {{ room.stream_mode === 'rtmp' ? '🖥️ 共享屏幕直播' : '🎬 录播模拟直播' }}
        </span>
        <DarkSelect
          v-model="selectedRoomId"
          :options="roomOptions"
          placeholder="选择直播场次"
          class="console-room-select"
          @change="onSelectRoom"
        />
        <button
          v-if="room && room.visibility_mode === 'public'"
          type="button"
          class="btn btn-sm"
          style="color: #07c160; border-color: rgba(7, 193, 96, 0.35);"
          @click="openWechatShareModal"
        >
          微信分享
        </button>
        <a
          v-if="room"
          :href="withFromQuery(`/room/${room.room_code}`, `/admin/console/${room.id}`)"
          target="_blank"
          class="btn btn-sm"
        >
          打开观众页 ↗
        </a>
      </div>
    </div>

    <div v-if="loading" class="empty-box card">正在加载控场台数据...</div>
    <div v-else-if="!rooms.length" class="empty-box card">暂无可控制的直播场次</div>

    <template v-else-if="room">
      <!-- 实时真实数据 & 场次状态条 -->
      <section class="metrics-strip">
        <div class="metric-card card">
          <div class="m-label">真实在线 / 展示在线</div>
          <div class="m-val tabular-nums">
            <span class="highlight">{{ room.real_online_count }}</span>
            <span class="m-sep">/</span>
            <span>{{ room.display_online_count ?? '隐藏' }}</span>
          </div>
        </div>
        <div class="metric-card card">
          <div class="m-label">真实点赞 / 展示点赞</div>
          <div class="m-val tabular-nums">
            <span class="highlight">{{ room.real_like_count }}</span>
            <span class="m-sep">/</span>
            <span>{{ room.display_like_count ?? '隐藏' }}</span>
          </div>
        </div>
        <div class="metric-card card">
          <div class="m-label">累计进入人次 / 峰值真实在线</div>
          <div class="m-val tabular-nums">{{ room.total_enter_count }} / {{ room.peak_real_online }}</div>
        </div>
        <div class="metric-card card status-actions-card">
          <div class="m-label">当前状态：{{ statusLabel(room) }}</div>
          <div class="status-btns">
            <button v-if="room.effective_status !== 'live'" class="btn btn-primary btn-sm" :disabled="statusActionBusy" @click="triggerStatus('start_live')">
              立即开播
            </button>
            <button v-if="room.effective_status === 'live'" class="btn btn-danger btn-sm" :disabled="statusActionBusy" @click="triggerStatus('end_live')">
              结束直播
            </button>
            <button class="btn btn-sm" :disabled="statusActionBusy" @click="triggerStatus('toggle_replay')">
              {{ room.replay_enabled ? '关闭回放' : '一键开放回放' }}
            </button>
          </div>
        </div>
      </section>

      <!-- 共享屏幕直播开播台（仅保留网页开播台入口与特邀讲师链接） -->
      <section v-if="room.stream_mode === 'rtmp' && streamConfig" class="card obs-panel">
        <div class="obs-head">
          <div class="obs-title-row">
            <strong>共享屏幕直播开播台</strong>
            <span
              class="pill"
              :class="{
                'pill-replay': room.push_status === 'pushing',
                'pill-preview': room.push_status === 'interrupted',
                'pill-ended': room.push_status === 'idle' || room.push_status === 'ended',
              }"
            >
              {{
                room.push_status === 'pushing'
                  ? '画面信号正常'
                  : room.push_status === 'interrupted'
                    ? '信号中断 · 重连中'
                    : room.push_status === 'ended'
                      ? '已停播'
                      : '待主播开播'
              }}
            </span>
          </div>
          <div class="obs-head-actions">
            <a
              :href="withFromQuery(`/studio/${room.room_code}`, `/admin/console/${room.id}`)"
              target="_blank"
              class="btn btn-primary btn-sm"
            >
              🖥️ 打开直播开播台 ↗
            </a>
            <button
              type="button"
              class="btn btn-sm obs-toggle-btn"
              :class="{ active: showGuestDrawer }"
              :aria-expanded="showGuestDrawer"
              @click="showGuestDrawer = !showGuestDrawer"
            >
              🔗 特邀讲师链接<template v-if="activeGuestTokenCount"> ({{ activeGuestTokenCount }})</template> {{ showGuestDrawer ? '▴' : '▾' }}
            </button>
          </div>
        </div>

        <!-- 悬浮展开抽屉：特邀讲师专属直播开播链接（不挤压下方一屏控场区） -->
        <div v-if="showGuestDrawer" class="obs-floating-drawer guest-link-box">
          <div class="guest-link-head">
            <strong>特邀讲师专属开播链接（免登录后台，仅限本场共享电脑屏幕开播）</strong>
            <div class="guest-form-row">
              <input
                v-model="guestSpeakerName"
                class="input"
                style="width: 170px;"
                placeholder="讲师称呼（如：张博士）"
              />
              <DarkSelect
                v-model="guestTtlHours"
                :options="guestTtlOptions"
                style="width: 132px; flex-shrink: 0;"
              />
              <button
                class="btn btn-primary btn-sm"
                :disabled="streamActionBusy"
                @click="createGuestStudioLink"
              >
                + 生成讲师开播链接
              </button>
              <button type="button" class="btn btn-ghost btn-sm" @click="showGuestDrawer = false">✕ 收起</button>
            </div>
          </div>

          <div v-if="latestGuestLink" class="latest-link-row">
            <code class="cred-code">{{ latestGuestLink }}</code>
            <button class="btn btn-primary btn-sm" @click="copyField(latestGuestLink, '讲师开播链接')">复制链接</button>
            <a :href="latestGuestLink" target="_blank" class="btn btn-sm">测试打开 ↗</a>
          </div>

          <div v-if="studioTokens.length" class="guest-token-list">
            <div v-for="t in studioTokens.slice(0, 5)" :key="t.id" class="guest-token-row">
              <span>
                <strong>{{ t.speaker_name || t.label }}</strong>
                <span class="hint tabular-nums"> · 到期 {{ formatDateTime(t.expires_at) }}</span>
              </span>
              <span v-if="t.revoked_at" class="hint">已作废</span>
              <button v-else class="op-link danger" @click="revokeGuestStudioToken(t.id)">作废链接</button>
            </div>
          </div>
        </div>
      </section>

      <!-- 主控场两栏（方案一：左栏通栏公屏与暖场，右栏顶部实时画面监看 + 调控项） -->
      <div class="console-grid">
        <!-- 左栏：实时公屏监看 + 主持人/暖场发送 -->
        <section class="card feed-panel">
          <div class="panel-head">
            <div>
              <strong>实时公屏监看</strong>
              <span class="head-tip">命中敏感词的评论会自动屏蔽（仅发言人自己可见，其他观众不可见），并在此标红提示</span>
            </div>
            <button
              v-if="room.pinned_message_id"
              class="btn btn-sm"
              @click="pinMessage(null)"
            >
              取消当前置顶
            </button>
          </div>

          <div class="feed-filter-bar">
            <button
              type="button"
              class="filter-chip"
              :class="{ active: feedFilter === 'all' }"
              @click="feedFilter = 'all'"
            >
              全部 ({{ messages.length }})
            </button>
            <button
              type="button"
              class="filter-chip"
              :class="{ active: feedFilter === 'shadow', 'has-alert': shadowMessageCount > 0 }"
              @click="feedFilter = 'shadow'"
            >
              🛡️ 仅看被屏蔽 ({{ shadowMessageCount }})
            </button>
            <button
              type="button"
              class="filter-chip"
              :class="{ active: feedFilter === 'viewer' }"
              @click="feedFilter = 'viewer'"
            >
              仅看观众 ({{ viewerMessageCount }})
            </button>
          </div>

          <div ref="feedRef" class="console-feed">
            <div v-if="!filteredMessages.length" class="feed-empty">
              {{
                feedFilter === 'shadow'
                  ? '暂无被自动屏蔽的敏感词评论'
                  : feedFilter === 'viewer'
                    ? '暂无观众公屏发言'
                    : '暂无公屏消息'
              }}
            </div>
            <div
              v-for="msg in filteredMessages"
              :key="msg.id"
              class="feed-row"
              :class="{
                'is-shadow': msg.status === 'shadow_hidden',
                'is-pinned': room.pinned_message_id === msg.id,
              }"
            >
              <div v-if="msg.status === 'shadow_hidden'" class="shadow-banner">
                <span class="shadow-status-pill">
                  {{ msg.moderation_source === 'ai' ? '🤖 AI 语义屏蔽' : '🛡️ 敏感词屏蔽' }}
                </span>
                <span class="shadow-scope-note">仅发言人自己可见，其他观众不可见</span>
                <span v-if="msg.moderation_reason" class="shadow-words-tag">
                  {{ msg.moderation_reason }}
                </span>
                <span v-else-if="msg.matched_words?.length" class="shadow-words-tag">
                  命中词：{{ msg.matched_words.join('、') }}
                </span>
              </div>
              <div class="feed-meta">
                <span v-if="msg.sender_badge" class="pill" :class="msg.sender_badge === '主持人' ? 'pill-host' : 'pill-assistant'">
                  {{ msg.sender_badge }}
                </span>
                <span v-else-if="msg.msg_type === 'warmup'" class="pill pill-warmup">暖场</span>
                <span class="sender-name">{{ msg.sender_name }}</span>
                <span v-if="msg.sender_username" class="sender-u">({{ msg.sender_username }})</span>
                <span v-if="room.pinned_message_id === msg.id" class="pill pill-replay">已置顶</span>
              </div>
              <div class="feed-content">{{ msg.content }}</div>
              <div class="feed-ops">
                <button
                  v-if="msg.status === 'shadow_hidden'"
                  class="op-link approve-link"
                  @click="approveMessage(msg.id)"
                >
                  误判放行
                </button>
                <button
                  v-if="msg.status === 'visible'"
                  class="op-link"
                  @click="pinMessage(room.pinned_message_id === msg.id ? null : msg.id)"
                >
                  {{ room.pinned_message_id === msg.id ? '取消置顶' : '置顶' }}
                </button>
                <button class="op-link danger" @click="deleteMessage(msg.id)">删除</button>
                <template v-if="msg.sender_user_id">
                  <button class="op-link" @click="openBanDialog(msg, 'mute')">禁言</button>
                  <button class="op-link danger" @click="openBanDialog(msg, 'kick')">拉黑踢出</button>
                </template>
              </div>
            </div>
          </div>

          <!-- 发送区：手动暖场 / AI 拟真暖场 / 带徽章发言 -->
          <div class="composer-box">
            <div class="composer-tabs">
              <button :class="{ active: chatTab === 'warmup' }" @click="chatTab = 'warmup'">手动发送暖场</button>
              <button :class="{ active: chatTab === 'ai_warmup' }" @click="chatTab = 'ai_warmup'">
                🤖 AI 拟真暖场
                <span v-if="aiWarmupEnabled && room.stream_mode === 'rtmp'" class="ai-tab-dot" aria-hidden="true" />
              </button>
              <button :class="{ active: chatTab === 'staff' }" @click="chatTab = 'staff'">带徽章发言</button>
            </div>

            <form v-if="chatTab === 'staff'" class="composer-row" @submit.prevent="sendStaffMessage">
              <DarkSelect
                v-model="staffBadge"
                :options="staffBadgeOptions"
                style="width: 105px; flex-shrink: 0;"
              />
              <input v-model="staffContent" class="input composer-main-input" :disabled="sendingStaff" placeholder="以主持人/助教身份公屏发言（不受全员禁言限制）..." />
              <button type="submit" class="btn btn-primary btn-sm" :disabled="sendingStaff || !staffContent.trim()">发送</button>
            </form>

            <div v-else-if="chatTab === 'ai_warmup'" class="ai-composer-panel">
              <div class="ai-composer-top">
                <label class="switch-row">
                  <input
                    v-model="aiWarmupEnabled"
                    type="checkbox"
                    :disabled="!aiAvailable || savingAiWarmup || room.stream_mode !== 'rtmp'"
                    @change="saveAiWarmupControl"
                  />
                  <span>
                    {{
                      room.stream_mode === 'rtmp'
                        ? '开启 AI 听讲实时自动暖场'
                        : '录播模式走时间轴脚本（可点右侧试发）'
                    }}
                  </span>
                </label>
                <div class="ai-composer-actions">
                  <span
                    v-if="aiWarmupEnabled && room.stream_mode === 'rtmp'"
                    class="pill"
                    :class="aiAsrConnected ? 'pill-replay' : 'pill-preview'"
                  >
                    {{ aiAsrConnected ? '实时听讲中' : '等待开口' }}
                  </span>
                  <button
                    type="button"
                    class="btn btn-primary btn-sm"
                    :disabled="!aiAvailable || triggeringAiWarmup"
                    @click="triggerAiWarmupNow"
                  >
                    {{ triggeringAiWarmup ? '生成中...' : '✨ 试发一条' }}
                  </button>
                </div>
              </div>

              <div v-if="room.stream_mode === 'rtmp'" class="ai-composer-sub">
                <label class="switch-row">
                  <input
                    v-model="aiWarmupYieldActive"
                    type="checkbox"
                    :disabled="!aiAvailable || savingAiWarmup"
                    @change="saveAiWarmupControl"
                  />
                  <span>观众活跃时自动退让（30秒≥3条真评跳过）</span>
                </label>
                <div class="ai-freq-inline">
                  <span class="hint">频率</span>
                  <DarkSelect
                    v-model="aiWarmupFrequency"
                    :options="aiFreqOptions"
                    style="width: 146px;"
                    @change="saveAiWarmupControl"
                  />
                </div>
              </div>

              <div v-if="aiWarmupEnabled && aiTranscriptPreview" class="ai-transcript-box">
                <span class="hint">AI 刚听到：</span>
                <span class="ai-transcript-inline">{{ aiTranscriptPreview }}</span>
              </div>
            </div>

            <form v-else class="composer-row" @submit.prevent="sendWarmupMessage">
              <input v-model="warmupNickname" class="input warmup-nick-input" :disabled="sendingWarmup" placeholder="昵称(留空随机)" />
              <button type="button" class="btn btn-sm" :disabled="sendingWarmup" @click="pickRandomName">随机昵称</button>
              <input v-model="warmupContent" class="input composer-main-input" :disabled="sendingWarmup" placeholder="暖场内容（同步进入评论区并飘弹幕）..." />
              <button type="submit" class="btn btn-primary btn-sm" :disabled="sendingWarmup || !warmupContent.trim()">发暖场</button>
            </form>
          </div>
        </section>

        <!-- 中栏：实时画面监看（大窗） + 人数与点赞氛围调控 -->
        <div class="monitor-column">
          <div class="card monitor-card" :class="{ 'is-collapsed': !monitorExpanded }">
            <div class="monitor-head">
              <div class="monitor-title-group">
                <h3>📺 实时画面监看</h3>
                <span class="pill" :class="monitorStatusMeta.pillClass">{{ monitorStatusMeta.label }}</span>
              </div>
              <div class="monitor-actions">
                <button
                  v-if="monitorExpanded && monitorCanPlay"
                  type="button"
                  class="btn btn-sm"
                  :class="{ 'btn-active-soft': monitorDanmakuEnabled }"
                  @click="monitorDanmakuEnabled = !monitorDanmakuEnabled"
                >
                  弹幕{{ monitorDanmakuEnabled ? '开' : '关' }}
                </button>
                <button
                  type="button"
                  class="btn btn-sm"
                  @click="monitorExpanded = !monitorExpanded"
                >
                  {{ monitorExpanded ? '收起画面' : '展开监看' }}
                </button>
              </div>
            </div>

            <template v-if="monitorExpanded">
              <div class="monitor-viewport">
                <LiveVideoPlayer
                  v-if="monitorCanPlay"
                  ref="monitorPlayerRef"
                  :key="`${room.id}-${room.effective_status}`"
                  :video-url="room.video_url || ''"
                  :flv-url="room.flv_play_url || ''"
                  :hls-url="room.hls_play_url || ''"
                  :http-relay-url="consoleHttpRelayUrl"
                  :push-delay-seconds="room.push_delay_seconds ?? 0"
                  :poster-url="room.cover_url"
                  :mode="room.effective_status === 'replay' ? 'replay' : 'live'"
                  :stream-mode="room.stream_mode"
                  :push-status="room.push_status"
                  :layout-mode="room.layout_mode"
                  :initial-offset-seconds="room.playback_offset_seconds"
                  :server-now-ms="room.server_now"
                  :danmaku-config="room.danmaku_config"
                  :viewer-danmaku-enabled="monitorDanmakuEnabled"
                  :default-muted="true"
                  :compact="true"
                  @toggle-danmaku="monitorDanmakuEnabled = !monitorDanmakuEnabled"
                />
                <div
                  v-else
                  class="monitor-placeholder"
                  :style="room.cover_url ? { backgroundImage: `linear-gradient(rgba(8, 12, 24, 0.72), rgba(8, 12, 24, 0.86)), url(${room.cover_url})` } : undefined"
                >
                  <div class="monitor-placeholder-title">{{ monitorStatusMeta.emptyTitle }}</div>
                  <p class="monitor-placeholder-desc">{{ monitorStatusMeta.emptyDesc }}</p>
                </div>
              </div>
              <div class="monitor-foot">
                <span>🔇 默认静音监看（防回声）· 不计入观众在线统计</span>
                <a
                  :href="withFromQuery(`/room/${room.room_code}`, `/admin/console/${room.id}`)"
                  target="_blank"
                  class="monitor-foot-link"
                >
                  观众视角 ↗
                </a>
              </div>
            </template>
            <div v-else class="monitor-collapsed-hint">
              已暂停拉流并折叠预览窗（省带宽），点击右上角「展开监看」随时恢复。
            </div>
          </div>

          <div class="card ctrl-card atmosphere-card">
            <div class="ctrl-card-head">
              <div>
                <h3>人数与点赞氛围调控</h3>
                <p class="formula-hint">显示值 = 真实值 + 基数（真实增减自然无破绽，后台统计始终记录真实值）</p>
              </div>
              <button class="btn btn-primary btn-sm" :disabled="savingControl" @click="saveControlParams">
                立即同步生效
              </button>
            </div>

            <div class="atmosphere-grid">
              <div class="ctrl-group-box">
                <label class="switch-row">
                  <input v-model="showOnline" type="checkbox" />
                  <span>观众端显示在线人数</span>
                </label>
                <div class="base-input-row">
                  <label>人数基数</label>
                  <DarkNumberInput v-model="onlineBase" :min="0" :max="1000000" :step="1" aria-label="人数基数" />
                </div>
              </div>

              <div class="ctrl-group-box">
                <label class="switch-row">
                  <input v-model="showLike" type="checkbox" />
                  <span>观众端显示点赞数</span>
                </label>
                <div class="base-input-row">
                  <label>点赞基数</label>
                  <DarkNumberInput v-model="likeBase" :min="0" :max="10000000" :step="1" aria-label="点赞基数" />
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- 右栏：公告与发言管控 + 本场禁言/拉黑名单 -->
        <aside class="control-sidebar">
          <div class="card ctrl-card announcement-card">
            <div class="ctrl-card-head">
              <h3>公告与发言管控</h3>
              <button class="btn btn-primary btn-sm" :disabled="savingControl" @click="saveControlParams">
                保存生效
              </button>
            </div>
            <div class="field announcement-field">
              <label>顶部滚动公告（留空则隐藏公告栏）</label>
              <textarea v-model="announcementDraft" class="textarea announcement-textarea" placeholder="输入直播间置顶公告..." />
            </div>
            <label class="switch-row">
              <input v-model="globalMute" type="checkbox" />
              <span>开启全体禁言（仅主持人/助教可发言）</span>
            </label>
          </div>

          <div class="card ctrl-card ban-card">
            <h3>本场禁言 / 拉黑名单 ({{ activeBans.length }})</h3>
            <div class="ban-list-scroll">
              <div v-if="!activeBans.length" class="hint">暂无生效中的禁言或拉黑记录</div>
              <div v-for="ban in activeBans" :key="ban.id" class="ban-item">
                <div>
                  <div class="ban-name">
                    {{ ban.viewer_display_name || ban.viewer_user_id }}
                    <span class="pill" :class="ban.ban_type === 'kick' ? 'pill-live' : 'pill-preview'">
                      {{ ban.ban_type === 'kick' ? '已踢出' : '禁言' }}
                    </span>
                    <span v-if="ban.scope === 'global'" class="pill pill-ended">全站</span>
                  </div>
                  <div class="hint">{{ ban.reason || '无备注' }}</div>
                </div>
                <button
                  v-if="ban.scope === 'room' || isSuper"
                  class="btn btn-sm"
                  @click="liftBan(ban.id)"
                >
                  解除
                </button>
              </div>
            </div>
          </div>
        </aside>
      </div>
    </template>

    <!-- 禁言 / 拉黑踢人确认弹窗 -->
    <div v-if="banModal.open" class="modal-backdrop" @click.self="banModal.open = false">
      <div class="modal-panel" style="max-width: 460px;">
        <div class="modal-header">
          <h3>{{ banModal.banType === 'kick' ? '拉黑并踢出观众' : '禁言观众' }}</h3>
          <button class="btn btn-ghost btn-sm" @click="banModal.open = false">✕</button>
        </div>
        <div class="modal-body" style="display: flex; flex-direction: column; gap: 14px;">
          <div>
            目标观众：<strong>{{ banModal.viewerDisplayName }}</strong>
            <span v-if="banModal.viewerUsername" class="hint"> ({{ banModal.viewerUsername }})</span>
          </div>

          <div class="field">
            <label>处置方式</label>
            <DarkSelect v-model="banModal.banType" :options="banTypeOptions" />
          </div>

          <div class="field">
            <label>生效范围</label>
            <DarkSelect v-model="banModal.scope" :options="banScopeOptions" />
          </div>

          <label class="switch-row">
            <input v-model="banModal.hideHistory" type="checkbox" />
            <span>同时隐藏该用户本场历史评论（默认勾选）</span>
          </label>

          <div class="field">
            <label>原因备注</label>
            <input v-model="banModal.reason" class="input" placeholder="如：恶意刷屏 / 违规言论" />
          </div>
        </div>
        <div class="modal-footer">
          <button class="btn" @click="banModal.open = false">取消</button>
          <button class="btn btn-danger" @click="confirmBan">确认执行</button>
        </div>
      </div>
    </div>

    <WechatShareModal
      :open="showWechatShareModal"
      :room-id="room?.id || ''"
      :room-title="room?.title || ''"
      :room-code="room?.room_code || ''"
      :visibility-mode="room?.visibility_mode"
      :site-name="siteBrand.site_name"
      @close="showWechatShareModal = false"
    />
  </div>
</template>

<style scoped>
.console-page {
  flex: 1;
  min-width: 0;
  min-height: 0;
  height: 100%;
  max-width: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.console-top {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 10px;
  flex-wrap: wrap;
}
.console-title-wrap {
  display: flex;
  align-items: baseline;
  gap: 10px;
  flex-wrap: wrap;
}
.console-top h1 {
  margin: 0;
  font-size: 19px;
}
.sub {
  margin: 0;
  color: var(--text-muted);
  font-size: 12px;
}
.room-selector {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
  min-width: 0;
  max-width: 100%;
}
.console-room-select {
  width: 300px;
  max-width: 100%;
}
.metrics-strip {
  flex-shrink: 0;
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 10px;
  margin-bottom: 10px;
}
.metric-card {
  padding: 9px 14px;
}
.m-label {
  font-size: 11px;
  color: var(--text-secondary);
  margin-bottom: 4px;
}
.m-val {
  font-size: 19px;
  font-weight: 700;
  line-height: 1.2;
}
.highlight {
  color: #fb923c;
}
.m-sep {
  color: var(--text-muted);
  margin: 0 4px;
  font-size: 14px;
}
.status-btns {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.console-grid {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(290px, 0.88fr) minmax(460px, 1.44fr) minmax(270px, 0.8fr);
  gap: 12px;
  align-items: stretch;
  overflow: hidden;
}
.feed-panel {
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.panel-head {
  flex-shrink: 0;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.head-tip {
  display: block;
  font-size: 11px;
  color: var(--text-muted);
  margin-top: 2px;
}
.feed-filter-bar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  padding: 7px 14px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
}
.filter-chip {
  padding: 3px 9px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: transparent;
  color: var(--text-secondary);
  font-size: 11px;
  transition: all 0.15s ease;
}
.filter-chip:hover {
  border-color: var(--border-strong);
  color: var(--text-primary);
}
.filter-chip.active {
  background: var(--accent-soft);
  border-color: var(--accent);
  color: var(--accent-text);
  font-weight: 600;
}
.filter-chip.has-alert:not(.active) {
  border-color: var(--pill-live-border);
  color: var(--danger-text);
  background: var(--danger-soft);
}
.monitor-column {
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
  overflow: hidden;
}
.monitor-card {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  padding: 10px 12px;
  overflow: hidden;
}
.monitor-card.is-collapsed {
  flex: 0 0 auto;
}
.monitor-head {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
  flex-wrap: wrap;
}
.monitor-title-group {
  display: flex;
  align-items: center;
  gap: 8px;
}
.monitor-title-group h3 {
  margin: 0;
  font-size: 13px;
}
.monitor-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}
.btn-active-soft {
  border-color: rgba(255, 90, 31, 0.55);
  background: var(--accent-soft);
  color: var(--accent-text);
}
.monitor-viewport {
  position: relative;
  flex: 1;
  min-height: 220px;
  width: 100%;
  border-radius: 9px;
  overflow: hidden;
  background: #050810;
  border: 1px solid var(--border-subtle);
}
.monitor-placeholder {
  width: 100%;
  height: 100%;
  background: radial-gradient(circle at center, #141c2f 0%, #070b14 100%);
  background-size: cover;
  background-position: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  padding: 16px;
}
.monitor-placeholder-title {
  font-size: 14px;
  font-weight: 600;
  color: #f8fafc;
  margin-bottom: 6px;
}
.monitor-placeholder-desc {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-secondary);
  max-width: 300px;
}
.monitor-foot {
  margin-top: 8px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  color: var(--text-muted);
}
.monitor-foot-link {
  color: var(--pill-assistant-text);
  text-decoration: none;
  flex-shrink: 0;
}
.monitor-foot-link:hover {
  text-decoration: underline;
}
.monitor-collapsed-hint {
  font-size: 12px;
  color: var(--text-muted);
  padding: 6px 0 2px;
}
.console-feed {
  flex: 1;
  overflow-y: auto;
  padding: 12px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.feed-empty {
  text-align: center;
  color: var(--text-muted);
  padding: 40px 0;
}
.feed-row {
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--bg-subtle);
  border: 1px solid transparent;
}
.feed-row.is-pinned {
  border-color: var(--pill-assistant-border);
  background: var(--sky-soft);
}
.feed-row.is-shadow {
  border-color: var(--pill-live-border);
  border-left: 3px solid var(--danger);
  background: var(--danger-soft);
}
.shadow-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-bottom: 6px;
  padding: 5px 8px;
  border-radius: 6px;
  background: var(--pill-live-bg);
  border: 1px solid var(--pill-live-border);
}
.shadow-status-pill {
  font-size: 11px;
  font-weight: 700;
  color: var(--danger-text);
}
.shadow-scope-note {
  font-size: 11px;
  font-weight: 600;
  color: var(--pill-preview-text);
}
.shadow-words-tag {
  margin-left: auto;
  font-size: 11px;
  font-weight: 600;
  color: var(--danger-text);
  background: var(--danger-soft);
  padding: 1px 7px;
  border-radius: 4px;
}
.feed-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-bottom: 4px;
}
.sender-name {
  font-weight: 600;
  font-size: 13px;
}
.sender-u {
  font-size: 11px;
  color: var(--text-muted);
}
.shadow-alert {
  font-size: 11px;
  font-weight: 600;
  color: var(--danger-text);
  background: var(--danger-soft);
  padding: 1px 7px;
  border-radius: 4px;
}
.feed-content {
  font-size: 13px;
  line-height: 1.5;
  margin-bottom: 6px;
  word-break: break-word;
}
.feed-ops {
  display: flex;
  gap: 12px;
}
.op-link {
  border: none;
  background: none;
  padding: 2px 4px;
  font-size: 13px;
  color: var(--text-secondary);
}
.op-link:hover {
  color: var(--text-primary);
  text-decoration: underline;
}
.op-link.danger {
  color: var(--danger-text);
}
.op-link.approve-link {
  color: var(--pill-replay-text, #10b981);
  font-weight: 600;
}
.ai-tab-dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #10b981;
  margin-left: 4px;
  vertical-align: middle;
}
.ai-composer-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.ai-composer-top,
.ai-composer-sub {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.ai-composer-actions,
.ai-freq-inline {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.ai-transcript-box {
  padding: 5px 8px;
  border-radius: 7px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  font-size: 11px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ai-transcript-inline {
  color: var(--text-secondary);
}

.composer-box {
  flex-shrink: 0;
  padding: 10px 12px;
  border-top: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
}
.composer-tabs {
  display: flex;
  gap: 6px;
  margin-bottom: 8px;
}
.composer-tabs button {
  padding: 3px 10px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
}
.composer-tabs button.active {
  background: var(--accent-soft);
  border-color: var(--accent);
  color: var(--accent-text);
  font-weight: 600;
}
.composer-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.composer-main-input {
  flex: 1;
  min-width: 140px;
}
.warmup-nick-input {
  width: 106px;
  flex-shrink: 0;
}

.control-sidebar {
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
  overflow: hidden;
}
.ctrl-card {
  padding: 12px 14px;
}
.ctrl-card h3 {
  margin: 0 0 8px;
  font-size: 13px;
}
.ctrl-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}
.ctrl-card-head h3 {
  margin: 0;
}
.announcement-card {
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
}
.announcement-field {
  display: flex;
  flex-direction: column;
  margin-bottom: 8px;
}
.announcement-textarea {
  height: 92px;
  min-height: 76px;
  resize: none;
}
.atmosphere-card {
  flex-shrink: 0;
}
.atmosphere-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}
.ctrl-group-box {
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
}
.ban-card {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.ban-list-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding-right: 2px;
}
.formula-hint {
  margin: 2px 0 0;
  font-size: 11px;
  color: var(--text-muted);
}
.ctrl-group {
  margin-bottom: 9px;
  padding-bottom: 9px;
  border-bottom: 1px solid var(--border-subtle);
}
.ctrl-group:last-of-type {
  margin-bottom: 4px;
}
.switch-row {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  cursor: pointer;
}
.base-input-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
}
.base-input-row label {
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
}
.base-input-row .input {
  flex: 1;
  min-width: 0;
  padding: 6px 10px;
}
.hint {
  font-size: 13px;
  color: var(--text-muted);
}
.ban-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 0;
  border-bottom: 1px solid var(--border-subtle);
}
.ban-name {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
}
.empty-box {
  padding: 40px;
  text-align: center;
  color: var(--text-muted);
}
.obs-panel {
  position: relative;
  z-index: 30;
  flex-shrink: 0;
  padding: 9px 14px;
  margin-bottom: 10px;
  border-color: var(--pill-assistant-border);
  background: var(--bg-surface);
}
.obs-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.obs-toggle-btn.active {
  border-color: var(--pill-assistant-border);
  background: var(--sky-soft);
  color: var(--pill-assistant-text);
}
.obs-floating-drawer {
  position: absolute;
  left: 0;
  right: 0;
  top: calc(100% + 6px);
  z-index: 40;
  max-height: 55vh;
  overflow-y: auto;
  padding: 14px 16px;
  border-radius: 12px;
  background: var(--bg-menu);
  border: 1px solid var(--pill-assistant-border);
  box-shadow: var(--shadow-menu);
}
.obs-advanced-drawer {
  margin-top: 0;
}
.obs-drawer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 12px;
}
.obs-drawer-tip {
  font-size: 12px;
  color: var(--text-secondary);
}
.obs-title-row,
.obs-head-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.obs-cred-grid {
  display: grid;
  grid-template-columns: 1fr 1.25fr;
  gap: 12px;
}
.cred-box {
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--bg-input);
  border: 1px solid var(--border-subtle);
}
.cred-label {
  font-size: 11px;
  color: var(--text-muted);
  margin-bottom: 6px;
}
.cred-val-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.cred-code {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.obs-guide {
  margin-top: 12px;
  padding: 12px 14px;
  border-radius: 10px;
  background: var(--sky-soft);
  border: 1px solid var(--pill-assistant-border);
  font-size: 12px;
  color: var(--text-secondary);
}
.obs-guide ol {
  margin: 0 0 8px;
  padding-left: 18px;
  line-height: 1.7;
}
.webhook-hint {
  font-size: 11px;
  color: var(--text-muted);
}
.sim-bar {
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px dashed var(--border-strong);
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.sim-label {
  font-size: 12px;
  color: var(--pill-assistant-text);
  font-weight: 600;
}
.events-strip {
  margin-top: 10px;
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.ev-chip {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 6px;
  background: var(--bg-subtle-hover);
  color: var(--text-secondary);
}
.guest-link-box {
  margin-top: 0;
}
.guest-link-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 12px;
}
.guest-form-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.latest-link-row {
  margin-top: 10px;
  padding: 8px 10px;
  border-radius: 8px;
  background: rgba(16, 185, 129, 0.1);
  border: 1px solid rgba(16, 185, 129, 0.3);
  display: flex;
  align-items: center;
  gap: 8px;
}
.guest-token-list {
  margin-top: 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.guest-token-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  padding: 4px 0;
}
@media (max-width: 1180px) {
  .console-page {
    height: auto;
    overflow: visible;
  }
  .obs-floating-drawer {
    position: static;
    margin-top: 12px;
    max-height: none;
    box-shadow: none;
  }
  .obs-cred-grid {
    grid-template-columns: 1fr;
  }
  .metrics-strip {
    grid-template-columns: repeat(2, 1fr);
  }
  .console-grid {
    grid-template-columns: 1fr;
    overflow: visible;
  }
  .feed-panel {
    height: 520px;
  }
  .monitor-column,
  .control-sidebar,
  .announcement-card,
  .ban-card {
    height: auto;
    overflow: visible;
  }
  .monitor-card {
    flex: none;
  }
  .monitor-viewport {
    flex: none;
    aspect-ratio: 16 / 9;
    min-height: 0;
  }
  .atmosphere-grid {
    grid-template-columns: 1fr;
  }
}
</style>
