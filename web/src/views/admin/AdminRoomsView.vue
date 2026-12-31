<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref, type Ref } from 'vue';
import { useRouter } from 'vue-router';

import {
  ApiError,
  apiRequest,
  buildInviteNoticeText,
  copyToClipboard,
  formatDateTime,
  formatDuration,
  probeLocalVideoDuration,
  probeRemoteVideoDuration,
  uploadLiveImage,
  uploadLiveVideo,
} from '../../api/client';
import DarkNumberInput from '../../components/DarkNumberInput.vue';
import DarkSelect from '../../components/DarkSelect.vue';
import DateTimePicker from '../../components/DateTimePicker.vue';
import WechatShareModal from '../../components/WechatShareModal.vue';
import { withFromQuery } from '../../composables/useBackNavigation';
import { useSiteBrand } from '../../composables/useSiteBrand';
import { useToast } from '../../composables/useToast';
import type { AdminActor, AdminLiveRoom, DanmakuConfig, LiveColumnItem, WarmupScriptItem } from '../../types';
import { resolveRoomStatusDisplay } from '../../utils/roomStatus';

const router = useRouter();
const toast = useToast();
const { siteBrand } = useSiteBrand();
const adminActor = inject<Ref<AdminActor | null>>('adminActor', ref(null));
const isSuper = computed(() => adminActor.value?.role === 'super');

const loading = ref(true);
const rooms = ref<AdminLiveRoom[]>([]);
const columns = ref<LiveColumnItem[]>([]);
const companies = ref<Array<{ company_id: string; company_name: string; alias_name?: string }>>([]);

const modeFilter = ref<'all' | 'rtmp' | 'recorded'>('all');
const roomSearch = ref('');

const rtmpCount = computed(() => rooms.value.filter((r) => r.stream_mode === 'rtmp').length);
const recordedCount = computed(() => rooms.value.filter((r) => r.stream_mode !== 'rtmp').length);
const liveCount = computed(() => rooms.value.filter((r) => r.effective_status === 'live').length);
const previewCount = computed(() => rooms.value.filter((r) => r.effective_status === 'preview').length);

const todayLabel = computed(() => {
  const now = new Date();
  const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
  return `${now.getMonth() + 1}月${now.getDate()}日 · ${weekdays[now.getDay()]}`;
});

const primaryConsoleRoom = computed(
  () =>
    rooms.value.find((r) => r.effective_status === 'live') ??
    rooms.value.find((r) => r.effective_status === 'preview') ??
    rooms.value[0] ??
    null,
);

const filteredRooms = computed(() => {
  const q = roomSearch.value.trim().toLowerCase();
  return rooms.value.filter((r) => {
    if (modeFilter.value === 'rtmp' && r.stream_mode !== 'rtmp') return false;
    if (modeFilter.value === 'recorded' && r.stream_mode === 'rtmp') return false;
    if (!q) return true;
    return (
      r.title.toLowerCase().includes(q) ||
      r.room_code.toLowerCase().includes(q) ||
      r.speaker_name.toLowerCase().includes(q)
    );
  });
});

const roomGroups = computed(() => {
  const live = filteredRooms.value.filter((r) => r.effective_status === 'live');
  const upcoming = filteredRooms.value.filter((r) => r.effective_status === 'preview');
  const past = filteredRooms.value.filter(
    (r) => r.effective_status !== 'live' && r.effective_status !== 'preview',
  );
  return [
    { key: 'live', title: '正在直播', dotClass: 'dot-live', items: live },
    { key: 'upcoming', title: '即将开播', dotClass: 'dot-preview', items: upcoming },
    { key: 'past', title: '往期与草稿', dotClass: 'dot-muted', items: past },
  ].filter((g) => g.items.length > 0);
});

const openMenuRoomId = ref<string | null>(null);

function toggleRoomMenu(roomId: string) {
  openMenuRoomId.value = openMenuRoomId.value === roomId ? null : roomId;
}

function closeRoomMenu() {
  openMenuRoomId.value = null;
}

function onWindowClick(ev: MouseEvent) {
  const target = ev.target as HTMLElement | null;
  if (openMenuRoomId.value && !target?.closest('.more-menu-wrap')) {
    openMenuRoomId.value = null;
  }
  if (companyDropdownOpen.value && !target?.closest('.company-dropdown-wrap')) {
    companyDropdownOpen.value = false;
  }
}

function onWindowKeyDown(ev: KeyboardEvent) {
  if (ev.key === 'Escape') {
    if (openMenuRoomId.value) openMenuRoomId.value = null;
    if (companyDropdownOpen.value) companyDropdownOpen.value = false;
  }
}

function enterQuickConsole() {
  if (primaryConsoleRoom.value) {
    void router.push(`/admin/console/${primaryConsoleRoom.value.id}`);
  } else {
    void router.push('/admin/console');
  }
}

const showModal = ref(false);
const showAdvancedSettings = ref(false);
const warmupScriptsSectionRef = ref<HTMLElement | null>(null);
const editingId = ref<string | null>(null);
const saving = ref(false);
const generatingAiScripts = ref(false);

const uploadPercent = ref(0);
const uploadingVideo = ref(false);
const uploadingCover = ref(false);
const durationProbeState = ref<'idle' | 'probing' | 'detected' | 'failed'>('idle');
let durationProbeSeq = 0;
let durationProbeTimer: number | null = null;
const manualCompanyInput = ref('');
const delayPreset = ref<'0' | '3' | '5' | '10' | 'custom'>('0');
const DELAY_PRESETS = new Set([0, 3, 5, 10]);

const delayOptions = [
  { value: '0', label: '0s', hint: '极速低延迟' },
  { value: '3', label: '3s', hint: '轻度缓冲' },
  { value: '5', label: '5s', hint: '安全缓冲' },
  { value: '10', label: '10s', hint: '标准垫播' },
  { value: 'custom', label: '自定义', hint: '0–300 秒' },
];

const columnSelectOptions = computed(() => [
  { value: '', label: '单场直播（不归属专栏）' },
  ...columns.value.map((c) => ({ value: c.id, label: c.title })),
]);

const layoutModeOptions = [
  { value: 'landscape', label: '横屏商务（默认 16:9）' },
  { value: 'portrait', label: '竖屏模式（9:16）' },
];

const statusSelectOptions = [
  { value: 'scheduled', label: '定时预告（到点自动开播）' },
  { value: 'live', label: '立即直播中' },
  { value: 'ended', label: '已结束' },
  { value: 'draft', label: '草稿（大厅隐藏）' },
];

const danmakuAreaOptions = [
  { value: 'top', label: '顶部 1/4' },
  { value: 'half', label: '上半屏' },
  { value: 'full', label: '全屏' },
];

const danmakuSpeedOptions = [
  { value: 'slow', label: '慢速' },
  { value: 'normal', label: '标准' },
  { value: 'fast', label: '快速' },
];

const aiFreqOptions = [
  { value: 'low', label: '低频 (45–75秒)' },
  { value: 'medium', label: '中频 (25–45秒)' },
  { value: 'high', label: '高频 (15–25秒)' },
];

function syncDelayPresetFromSeconds(sec: number) {
  const n = Math.max(0, Math.min(300, Math.round(Number(sec) || 0)));
  delayPreset.value = DELAY_PRESETS.has(n) ? (String(n) as '0' | '3' | '5' | '10') : 'custom';
}

function onDelayPresetChange() {
  if (delayPreset.value !== 'custom') {
    form.value.push_delay_seconds = Number(delayPreset.value);
  } else if (DELAY_PRESETS.has(form.value.push_delay_seconds)) {
    form.value.push_delay_seconds = 15;
  }
}

interface RoomFormState {
  room_code: string;
  column_id: string;
  title: string;
  speaker_name: string;
  description: string;
  cover_url: string;
  layout_mode: 'landscape' | 'portrait';
  stream_mode: 'recorded' | 'rtmp';
  stream_app_name: string;
  custom_flv_url: string;
  custom_hls_url: string;
  auto_record_replay: boolean;
  push_delay_seconds: number;
  visibility_mode: 'all' | 'companies' | 'public';
  allowed_company_ids: string[];
  status: 'draft' | 'scheduled' | 'live' | 'ended';
  scheduled_start_local: string;
  replay_enabled: boolean;
  video_source_type: 'oss' | 'local' | 'url';
  video_url: string;
  video_asset_id: string | null;
  video_oss_key: string | null;
  video_duration_seconds: number;
  online_base: number;
  show_online_count: boolean;
  like_base: number;
  show_like_count: boolean;
  announcement: string;
  danmaku_config: DanmakuConfig;
  ai_warmup_enabled: boolean;
  ai_warmup_frequency: 'low' | 'medium' | 'high';
  ai_warmup_yield_active: boolean;
  warmup_scripts: WarmupScriptItem[];
}

function toDatetimeLocal(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function defaultForm(): RoomFormState {
  const nextHour = new Date(Date.now() + 30 * 60 * 1000);
  return {
    room_code: '',
    column_id: '',
    title: '',
    speaker_name: '',
    description: '',
    cover_url: '',
    layout_mode: 'landscape',
    stream_mode: 'recorded',
    stream_app_name: 'entlive-stream',
    custom_flv_url: '',
    custom_hls_url: '',
    auto_record_replay: false,
    push_delay_seconds: 0,
    visibility_mode: 'all',
    allowed_company_ids: [],
    status: 'scheduled',
    scheduled_start_local: toDatetimeLocal(nextHour.toISOString()),
    replay_enabled: false,
    video_source_type: 'url',
    video_url: '',
    video_asset_id: null,
    video_oss_key: null,
    video_duration_seconds: 0,
    online_base: 50,
    show_online_count: true,
    like_base: 30,
    show_like_count: true,
    announcement: '',
    danmaku_config: { enabled: true, area: 'half', speed: 'normal', fontSize: 18, opacity: 0.88 },
    ai_warmup_enabled: false,
    ai_warmup_frequency: 'low',
    ai_warmup_yield_active: true,
    warmup_scripts: [],
  };
}

const form = ref<RoomFormState>(defaultForm());

// 指定客户企业下拉搜索状态
const companyDropdownOpen = ref(false);
const companySearch = ref('');

const companyNameMap = computed(() => {
  const map = new Map<string, string>();
  for (const c of companies.value) {
    const alias = c.alias_name?.trim();
    const display = alias && alias !== c.company_name ? `${c.company_name} · ${alias}` : c.company_name;
    map.set(c.company_id, display);
  }
  return map;
});

const filteredCompanies = computed(() => {
  const kw = companySearch.value.trim().toLowerCase();
  if (!kw) return companies.value;
  return companies.value.filter(
    (c) =>
      c.company_name.toLowerCase().includes(kw) ||
      (c.alias_name && c.alias_name.toLowerCase().includes(kw)) ||
      c.company_id.toLowerCase().includes(kw),
  );
});

function formatCompanyLabel(cid: string): string {
  const name = companyNameMap.value.get(cid);
  return name ? `${name} (${cid})` : cid;
}

function clearSelectedCompanies() {
  form.value.allowed_company_ids = [];
}

// 初始在线人数 / 点赞基数随机区间
const onlineRangePreset = ref<string>('40-60');
const onlineCustomMin = ref<number>(40);
const onlineCustomMax = ref<number>(60);
const likeRangePreset = ref<string>('20-50');
const likeCustomMin = ref<number>(20);
const likeCustomMax = ref<number>(50);

const onlineRangeOptions = computed(() => {
  const base = [
    { value: '0-0', label: '不加基数（0）' },
    { value: '15-35', label: '小场随机（15 ~ 35 人）' },
    { value: '40-60', label: '常规随机（40 ~ 60 人）' },
    { value: '60-100', label: '热门随机（60 ~ 100 人）' },
    { value: '100-200', label: '大场随机（100 ~ 200 人）' },
    { value: '200-500', label: '爆场随机（200 ~ 500 人）' },
    { value: 'custom', label: '自定义随机区间' },
  ];
  if (editingId.value) {
    return [{ value: 'keep', label: `保持当前值（${form.value.online_base} 人）` }, ...base];
  }
  return base;
});

const likeRangeOptions = computed(() => {
  const base = [
    { value: '0-0', label: '不加基数（0）' },
    { value: '20-50', label: '常规随机（20 ~ 50 赞）' },
    { value: '50-100', label: '活跃随机（50 ~ 100 赞）' },
    { value: '100-200', label: '热门随机（100 ~ 200 赞）' },
    { value: '200-500', label: '高赞随机（200 ~ 500 赞）' },
    { value: 'custom', label: '自定义随机区间' },
  ];
  if (editingId.value) {
    return [{ value: 'keep', label: `保持当前值（${form.value.like_base} 赞）` }, ...base];
  }
  return base;
});

function pickRandomInt(min: number, max: number): number {
  const low = Math.max(0, Math.round(Math.min(min, max)));
  const high = Math.max(low, Math.round(Math.max(min, max)));
  return low + Math.floor(Math.random() * (high - low + 1));
}

function resolveBaseFromRange(
  preset: string,
  customMin: number,
  customMax: number,
  currentVal: number,
): number {
  if (preset === 'keep') return Math.max(0, Math.round(Number(currentVal) || 0));
  if (preset === 'custom') return pickRandomInt(Number(customMin) || 0, Number(customMax) || 0);
  const parts = preset.split('-').map((n) => Number(n));
  if (parts.length === 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1])) {
    return pickRandomInt(parts[0]!, parts[1]!);
  }
  return Math.max(0, Math.round(Number(currentVal) || 0));
}

const advancedSummaryTags = computed(() => {
  const tags: string[] = [];
  if (form.value.room_code.trim()) tags.push(`房号 ${form.value.room_code.trim()}`);
  if (form.value.column_id) tags.push('已归属专栏');
  if (form.value.layout_mode === 'portrait') tags.push('竖屏');
  if (form.value.visibility_mode === 'companies') {
    tags.push(`限 ${form.value.allowed_company_ids.length} 家企业`);
  }
  if (form.value.stream_mode === 'rtmp' && form.value.push_delay_seconds > 0) {
    tags.push(`延迟 ${form.value.push_delay_seconds}s`);
  }
  if (form.value.cover_url.trim()) tags.push('已设封面');
  if (form.value.announcement.trim()) tags.push('已设公告');
  if (form.value.stream_mode === 'rtmp' && form.value.ai_warmup_enabled) {
    tags.push('AI 暖场已开');
  }
  if (form.value.warmup_scripts.length > 0) {
    tags.push(`暖场 ${form.value.warmup_scripts.length} 条`);
  }
  return tags;
});

async function loadData() {
  loading.value = true;
  try {
    const [rData, cData, compData] = await Promise.all([
      apiRequest<{ rooms: AdminLiveRoom[] }>('/live/admin/rooms'),
      apiRequest<{ columns: LiveColumnItem[] }>('/live/admin/columns'),
      apiRequest<{ companies: Array<{ company_id: string; company_name: string; alias_name?: string }> }>('/live/admin/companies').catch(() => ({ companies: [] })),
    ]);
    rooms.value = rData.rooms;
    columns.value = cData.columns;
    companies.value = compData.companies;
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : '加载场次列表失败');
  } finally {
    loading.value = false;
  }
}

let editLoadSeq = 0;
let modalSessionId = 0;
const rowBusyId = ref<string | null>(null);

function cancelDurationProbe() {
  durationProbeSeq += 1;
  if (durationProbeTimer !== null) {
    window.clearTimeout(durationProbeTimer);
    durationProbeTimer = null;
  }
}

function isProbeableVideoUrl(raw: string): boolean {
  const trimmed = raw.trim();
  return /^(https?:\/\/|\/)/i.test(trimmed) && trimmed.length >= 6;
}

async function runRemoteDurationProbe(rawUrl: string) {
  const url = rawUrl.trim();
  cancelDurationProbe();
  if (!url) {
    form.value.video_duration_seconds = 0;
    durationProbeState.value = 'idle';
    return;
  }
  if (!isProbeableVideoUrl(url)) {
    form.value.video_duration_seconds = 0;
    durationProbeState.value = 'failed';
    return;
  }
  const session = modalSessionId;
  const seq = durationProbeSeq;
  durationProbeState.value = 'probing';
  const duration = await probeRemoteVideoDuration(url);
  if (session !== modalSessionId || seq !== durationProbeSeq) return;
  if (duration > 0) {
    form.value.video_duration_seconds = duration;
    durationProbeState.value = 'detected';
  } else {
    form.value.video_duration_seconds = 0;
    durationProbeState.value = 'failed';
  }
}

function openCreate(presetMode: 'recorded' | 'rtmp' = 'recorded') {
  editLoadSeq += 1;
  modalSessionId += 1;
  cancelDurationProbe();
  closeRoomMenu();
  editingId.value = null;
  manualCompanyInput.value = '';
  companyDropdownOpen.value = false;
  companySearch.value = '';
  form.value = defaultForm();
  onlineRangePreset.value = '40-60';
  onlineCustomMin.value = 40;
  onlineCustomMax.value = 60;
  likeRangePreset.value = '20-50';
  likeCustomMin.value = 20;
  likeCustomMax.value = 50;
  form.value.stream_mode = presetMode;
  if (presetMode === 'rtmp') {
    form.value.status = 'scheduled';
    form.value.scheduled_start_local = toDatetimeLocal(new Date().toISOString());
  }
  durationProbeState.value = 'idle';
  syncDelayPresetFromSeconds(form.value.push_delay_seconds);
  uploadPercent.value = 0;
  showAdvancedSettings.value = false;
  showModal.value = true;
}

async function openEdit(room: AdminLiveRoom) {
  const seq = ++editLoadSeq;
  modalSessionId += 1;
  cancelDurationProbe();
  editingId.value = room.id;
  manualCompanyInput.value = '';
  companyDropdownOpen.value = false;
  companySearch.value = '';
  uploadPercent.value = 0;
  let scripts: WarmupScriptItem[] = [];
  try {
    const wData = await apiRequest<{ scripts: WarmupScriptItem[] }>(`/live/admin/rooms/${room.id}/warmup-scripts`);
    if (seq !== editLoadSeq) return;
    scripts = wData.scripts;
  } catch {
    if (seq !== editLoadSeq) return;
    scripts = [];
  }
  form.value = {
    room_code: room.room_code,
    column_id: room.column_id ?? '',
    title: room.title,
    speaker_name: room.speaker_name,
    description: room.description,
    cover_url: room.cover_url ?? '',
    layout_mode: room.layout_mode,
    stream_mode: room.stream_mode ?? 'recorded',
    stream_app_name: room.stream_app_name || 'entlive-stream',
    custom_flv_url: room.custom_flv_url ?? '',
    custom_hls_url: room.custom_hls_url ?? '',
    auto_record_replay: room.auto_record_replay ?? true,
    push_delay_seconds: room.push_delay_seconds ?? 0,
    visibility_mode: room.visibility_mode,
    allowed_company_ids: [...room.allowed_company_ids],
    status: room.status,
    scheduled_start_local: toDatetimeLocal(room.scheduled_start_at),
    replay_enabled: room.replay_enabled,
    video_source_type: room.video_source_type,
    video_url: room.video_url,
    video_asset_id: room.video_asset_id,
    video_oss_key: room.video_oss_key,
    video_duration_seconds: room.video_duration_seconds,
    online_base: room.online_base,
    show_online_count: room.show_online_count,
    like_base: room.like_base,
    show_like_count: room.show_like_count,
    announcement: room.announcement,
    danmaku_config: { ...room.danmaku_config },
    ai_warmup_enabled: Boolean(room.ai_warmup_enabled),
    ai_warmup_frequency: room.ai_warmup_frequency ?? 'low',
    ai_warmup_yield_active: room.ai_warmup_yield_active !== false,
    warmup_scripts: scripts.map((s) => ({
      trigger_second: s.trigger_second,
      nickname: s.nickname,
      content: s.content,
    })),
  };
  onlineRangePreset.value = 'keep';
  onlineCustomMin.value = Math.max(0, room.online_base - 10);
  onlineCustomMax.value = room.online_base + 10;
  likeRangePreset.value = 'keep';
  likeCustomMin.value = Math.max(0, room.like_base - 10);
  likeCustomMax.value = room.like_base + 10;
  syncDelayPresetFromSeconds(form.value.push_delay_seconds);
  if (form.value.video_duration_seconds > 0) {
    durationProbeState.value = 'detected';
  } else if (form.value.stream_mode === 'recorded' && form.value.video_url.trim()) {
    durationProbeState.value = 'idle';
    void runRemoteDurationProbe(form.value.video_url);
  } else {
    durationProbeState.value = 'idle';
  }
  showAdvancedSettings.value = false;
  showModal.value = true;
}

async function onVideoFileSelect(ev: Event) {
  const file = (ev.target as HTMLInputElement).files?.[0];
  if (!file) return;
  const session = modalSessionId;
  const prevProbeState = durationProbeState.value;
  cancelDurationProbe();
  uploadingVideo.value = true;
  uploadPercent.value = 1;
  durationProbeState.value = 'probing';
  try {
    const duration = await probeLocalVideoDuration(file);
    const uploaded = await uploadLiveVideo(
      file,
      (info) => {
        if (session === modalSessionId) uploadPercent.value = info.percent;
      },
      duration || undefined,
    );
    if (session !== modalSessionId) return;
    form.value.video_source_type = uploaded.source_type;
    form.value.video_url = uploaded.media_url;
    form.value.video_asset_id = uploaded.media_id;
    form.value.video_oss_key = uploaded.oss_key ?? null;
    if (duration > 0) {
      form.value.video_duration_seconds = duration;
      durationProbeState.value = 'detected';
    } else {
      form.value.video_duration_seconds = 0;
      durationProbeState.value = 'failed';
    }
    toast.success(uploaded.source_type === 'oss' ? '视频已直传阿里云 OSS' : '视频已上传至媒体服务器');
  } catch (err) {
    if (session === modalSessionId) {
      durationProbeState.value = prevProbeState;
      toast.error(err instanceof ApiError ? err.message : '视频上传失败');
    }
  } finally {
    if (session === modalSessionId) uploadingVideo.value = false;
    (ev.target as HTMLInputElement).value = '';
  }
}

async function onCoverFileSelect(ev: Event) {
  const file = (ev.target as HTMLInputElement).files?.[0];
  if (!file) return;
  const session = modalSessionId;
  uploadingCover.value = true;
  try {
    const uploaded = await uploadLiveImage(file);
    if (session !== modalSessionId) return;
    form.value.cover_url = uploaded.media_url;
    toast.success('封面上传成功');
  } catch (err) {
    if (session === modalSessionId) {
      toast.error(err instanceof ApiError ? err.message : '封面上传失败');
    }
  } finally {
    if (session === modalSessionId) uploadingCover.value = false;
    (ev.target as HTMLInputElement).value = '';
  }
}

function onManualVideoUrlInput() {
  form.value.video_source_type = 'url';
  form.value.video_asset_id = null;
  form.value.video_oss_key = null;
  cancelDurationProbe();
  const url = form.value.video_url.trim();
  if (!url) {
    form.value.video_duration_seconds = 0;
    durationProbeState.value = 'idle';
    return;
  }
  durationProbeState.value = 'probing';
  durationProbeTimer = window.setTimeout(() => {
    durationProbeTimer = null;
    void runRemoteDurationProbe(form.value.video_url);
  }, 450);
}

onBeforeUnmount(() => {
  cancelDurationProbe();
  window.removeEventListener('mousedown', onWindowClick);
  window.removeEventListener('keydown', onWindowKeyDown);
});

function removeCompanyId(id: string) {
  form.value.allowed_company_ids = form.value.allowed_company_ids.filter((item) => item !== id);
}

function toggleCompanyId(id: string) {
  const idx = form.value.allowed_company_ids.indexOf(id);
  if (idx >= 0) form.value.allowed_company_ids.splice(idx, 1);
  else form.value.allowed_company_ids.push(id);
}

function addManualCompany() {
  const val = manualCompanyInput.value.trim();
  if (!val) return;
  if (!form.value.allowed_company_ids.includes(val)) {
    form.value.allowed_company_ids.push(val);
  }
  manualCompanyInput.value = '';
}

function addWarmupRow() {
  const lastSec = form.value.warmup_scripts.length
    ? form.value.warmup_scripts[form.value.warmup_scripts.length - 1]!.trigger_second + 20
    : 15;
  form.value.warmup_scripts.push({
    trigger_second: lastSec,
    nickname: '',
    content: '',
  });
}

function scrollToWarmupScripts() {
  warmupScriptsSectionRef.value?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function removeWarmupRow(idx: number) {
  form.value.warmup_scripts.splice(idx, 1);
}

async function generateAiWarmupScripts() {
  if (generatingAiScripts.value) return;
  if (!form.value.title.trim()) {
    toast.error('请先填写直播主题');
    return;
  }
  if (!form.value.video_url.trim() && !form.value.video_oss_key && !form.value.video_asset_id) {
    toast.error('请先上传录播视频或粘贴有效的视频链接');
    return;
  }
  if (
    form.value.warmup_scripts.length > 0 &&
    !window.confirm('AI 生成的新脚本将替换当前列表中的暖场脚本，确认继续吗？')
  ) {
    return;
  }
  generatingAiScripts.value = true;
  try {
    const res = await apiRequest<{ scripts: WarmupScriptItem[]; model?: string }>(
      '/live/admin/ai-warmup/generate-scripts',
      {
        method: 'POST',
        body: {
          title: form.value.title.trim(),
          speaker_name: form.value.speaker_name.trim(),
          description: form.value.description.trim(),
          video_url: form.value.video_url.trim(),
          video_asset_id: form.value.video_asset_id,
          video_oss_key: form.value.video_oss_key,
          video_duration_seconds: Math.max(0, Math.round(Number(form.value.video_duration_seconds) || 0)),
        },
      },
    );
    form.value.warmup_scripts = res.scripts.map((s) => ({
      trigger_second: s.trigger_second,
      nickname: s.nickname,
      content: s.content,
    }));
    toast.success(`AI 已结合视频语音生成 ${res.scripts.length} 条时间轴暖场脚本，可自由微调`);
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : 'AI 生成暖场脚本失败');
  } finally {
    generatingAiScripts.value = false;
  }
}

async function saveRoom() {
  if (!form.value.title.trim()) {
    toast.error('请填写直播主题');
    return;
  }
  if (!form.value.scheduled_start_local) {
    toast.error('请选择计划开播时间');
    return;
  }
  if (form.value.visibility_mode === 'companies' && form.value.allowed_company_ids.length === 0) {
    toast.error('已选择「仅指定客户企业可见」，请至少勾选或添加一个企业 ID');
    return;
  }
  saving.value = true;
  const wasEditing = Boolean(editingId.value);
  const resolvedOnlineBase = resolveBaseFromRange(
    onlineRangePreset.value,
    onlineCustomMin.value,
    onlineCustomMax.value,
    form.value.online_base,
  );
  const resolvedLikeBase = resolveBaseFromRange(
    likeRangePreset.value,
    likeCustomMin.value,
    likeCustomMax.value,
    form.value.like_base,
  );
  try {
    const payload = {
      ...(form.value.room_code.trim() ? { room_code: form.value.room_code.trim() } : {}),
      column_id: form.value.column_id || null,
      title: form.value.title.trim(),
      speaker_name: form.value.speaker_name.trim(),
      description: form.value.description.trim(),
      cover_url: form.value.cover_url.trim() || null,
      layout_mode: form.value.layout_mode,
      stream_mode: form.value.stream_mode,
      stream_app_name: form.value.stream_app_name.trim() || 'entlive-stream',
      custom_flv_url: form.value.custom_flv_url.trim() || null,
      custom_hls_url: form.value.custom_hls_url.trim() || null,
      auto_record_replay: form.value.auto_record_replay,
      push_delay_seconds: Math.max(0, Math.min(300, Math.round(Number(form.value.push_delay_seconds) || 0))),
      visibility_mode: form.value.visibility_mode,
      allowed_company_ids: form.value.visibility_mode === 'companies' ? form.value.allowed_company_ids : [],
      status: form.value.status,
      scheduled_start_at: new Date(form.value.scheduled_start_local).toISOString(),
      replay_enabled: form.value.replay_enabled,
      video_source_type: form.value.video_source_type,
      video_url: form.value.video_url.trim(),
      video_asset_id: form.value.video_asset_id,
      video_oss_key: form.value.video_oss_key,
      video_duration_seconds: Math.max(0, Math.round(Number(form.value.video_duration_seconds) || 0)),
      online_multiplier: 1,
      online_base: resolvedOnlineBase,
      show_online_count: form.value.show_online_count,
      like_multiplier: 1,
      like_base: resolvedLikeBase,
      show_like_count: form.value.show_like_count,
      announcement: form.value.announcement.trim(),
      danmaku_config: form.value.danmaku_config,
      ai_warmup_enabled: form.value.stream_mode === 'rtmp' ? form.value.ai_warmup_enabled : false,
      ai_warmup_frequency: form.value.ai_warmup_frequency,
      ai_warmup_yield_active: form.value.ai_warmup_yield_active,
    };

    let savedRoomId = editingId.value;
    if (editingId.value) {
      await apiRequest(`/live/admin/rooms/${editingId.value}`, { method: 'PUT', body: payload });
    } else {
      const created = await apiRequest<{ room: AdminLiveRoom }>('/live/admin/rooms', { method: 'POST', body: payload });
      savedRoomId = created.room.id;
      // 创建成功后立刻记录 editingId，避免后续暖场脚本保存失败重试时重复新建场次
      editingId.value = savedRoomId;
    }

    if (savedRoomId) {
      const validScripts = form.value.warmup_scripts
        .filter((s) => s.content.trim())
        .map((s) => ({
          trigger_second: Math.max(0, Math.round(Number(s.trigger_second) || 0)),
          nickname: s.nickname.trim(),
          content: s.content.trim(),
        }));
      await apiRequest(`/live/admin/rooms/${savedRoomId}/warmup-scripts`, {
        method: 'PUT',
        body: { scripts: validScripts },
      });
    }

    toast.success(
      wasEditing
        ? '场次已保存'
        : `场次创建成功（已随机生成在线基数 ${resolvedOnlineBase}、点赞基数 ${resolvedLikeBase}）`,
    );
    showModal.value = false;
    await loadData();
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : '保存失败');
  } finally {
    saving.value = false;
  }
}

async function toggleReplay(room: AdminLiveRoom) {
  if (rowBusyId.value) return;
  rowBusyId.value = room.id;
  try {
    await apiRequest(`/live/admin/rooms/${room.id}/status`, {
      method: 'POST',
      body: { action: 'toggle_replay', replay_enabled: !room.replay_enabled },
    });
    toast.success(!room.replay_enabled ? '已一键开放回放' : '已关闭回放');
    await loadData();
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : '操作失败');
  } finally {
    rowBusyId.value = null;
  }
}

async function deleteRoom(room: AdminLiveRoom) {
  if (rowBusyId.value) return;
  if (!window.confirm(`确认删除场次「${room.title}」吗？该场次评论与统计记录将一并清理。`)) return;
  rowBusyId.value = room.id;
  try {
    await apiRequest(`/live/admin/rooms/${room.id}`, { method: 'DELETE' });
    toast.success('场次已删除');
    await loadData();
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : '删除失败');
  } finally {
    rowBusyId.value = null;
  }
}

async function copyInvite(room: AdminLiveRoom) {
  const ok = await copyToClipboard(buildInviteNoticeText(room, siteBrand.value.site_name));
  if (ok) toast.success('已复制邀请文案与观看链接');
  else toast.error('复制失败，请手动复制直播间链接');
}

const wechatShareTarget = ref<AdminLiveRoom | null>(null);

function openWechatShare(room: AdminLiveRoom) {
  wechatShareTarget.value = room;
}

onMounted(() => {
  window.addEventListener('mousedown', onWindowClick);
  window.addEventListener('keydown', onWindowKeyDown);
  void loadData();
});
</script>

<template>
  <div class="tm-rooms-workspace">
    <!-- 左侧：腾讯会议桌面端标志性 2×2 快捷操作工作台 -->
    <aside class="tm-left-pane">
      <div class="tm-left-inner">
        <div class="tm-greeting">
          <h1>{{ siteBrand.site_name }}</h1>
          <p class="tm-date">{{ todayLabel }}</p>
        </div>

        <div class="tm-action-grid">
          <button type="button" class="tm-action-tile" @click="openCreate('rtmp')">
            <span class="tm-tile-icon tile-orange" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <rect x="2.5" y="5.5" width="13.5" height="13" rx="2.5" />
                <path d="m16 10 5.5-3.2v10.4L16 14" />
              </svg>
            </span>
            <span class="tm-tile-title">发起实时直播</span>
            <span class="tm-tile-sub">共享电脑屏幕开播</span>
          </button>

          <button type="button" class="tm-action-tile" @click="openCreate('recorded')">
            <span class="tm-tile-icon tile-blue" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <rect x="3" y="4.5" width="18" height="16.5" rx="2.5" />
                <path d="M8 2.5v4M16 2.5v4M3 9.5h18" />
                <path d="M12 13v4M10 15h4" />
              </svg>
            </span>
            <span class="tm-tile-title">预定录播直播</span>
            <span class="tm-tile-sub">上传视频模拟开播</span>
          </button>

          <button type="button" class="tm-action-tile" @click="enterQuickConsole">
            <span class="tm-tile-icon tile-emerald" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <line x1="4" y1="6" x2="20" y2="6" />
                <line x1="4" y1="12" x2="20" y2="12" />
                <line x1="4" y1="18" x2="20" y2="18" />
                <circle cx="9" cy="6" r="2.2" fill="currentColor" />
                <circle cx="15" cy="12" r="2.2" fill="currentColor" />
                <circle cx="10" cy="18" r="2.2" fill="currentColor" />
              </svg>
            </span>
            <span class="tm-tile-title">进入实时控场</span>
            <span class="tm-tile-sub">监看画面与公屏管理</span>
          </button>

          <button type="button" class="tm-action-tile" @click="router.push('/admin/columns')">
            <span class="tm-tile-icon tile-violet" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <rect x="3.5" y="4" width="7" height="7" rx="1.6" />
                <rect x="13.5" y="4" width="7" height="7" rx="1.6" />
                <rect x="3.5" y="13.5" width="7" height="7" rx="1.6" />
                <rect x="13.5" y="13.5" width="7" height="7" rx="1.6" />
              </svg>
            </span>
            <span class="tm-tile-title">系列专栏</span>
            <span class="tm-tile-sub">多场课程聚合编排</span>
          </button>
        </div>

        <div class="tm-summary-strip">
          <div class="tm-sum-item">
            <span class="tm-sum-num tabular-nums" :class="{ 'is-live': liveCount > 0 }">{{ liveCount }}</span>
            <span class="tm-sum-label">正在直播</span>
          </div>
          <div class="tm-sum-sep" />
          <div class="tm-sum-item">
            <span class="tm-sum-num tabular-nums">{{ previewCount }}</span>
            <span class="tm-sum-label">即将开播</span>
          </div>
          <div class="tm-sum-sep" />
          <div class="tm-sum-item">
            <span class="tm-sum-num tabular-nums">{{ rooms.length }}</span>
            <span class="tm-sum-label">全部场次</span>
          </div>
        </div>
      </div>
    </aside>

    <!-- 右侧：清爽日程列表区 -->
    <section class="tm-right-pane">
      <header class="tm-list-header">
        <div class="tm-seg-tabs" role="tablist">
          <button
            type="button"
            class="tm-seg-btn"
            :class="{ active: modeFilter === 'all' }"
            @click="modeFilter = 'all'"
          >
            全部 <span class="tm-seg-count tabular-nums">{{ rooms.length }}</span>
          </button>
          <button
            type="button"
            class="tm-seg-btn"
            :class="{ active: modeFilter === 'rtmp' }"
            @click="modeFilter = 'rtmp'"
          >
            共享屏幕 <span class="tm-seg-count tabular-nums">{{ rtmpCount }}</span>
          </button>
          <button
            type="button"
            class="tm-seg-btn"
            :class="{ active: modeFilter === 'recorded' }"
            @click="modeFilter = 'recorded'"
          >
            录播模拟 <span class="tm-seg-count tabular-nums">{{ recordedCount }}</span>
          </button>
        </div>

        <div class="tm-header-tools">
          <div class="tm-search-wrap">
            <svg class="tm-search-icon" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8">
              <circle cx="9" cy="9" r="5.5" />
              <path d="m13.5 13.5 3.5 3.5" stroke-linecap="round" />
            </svg>
            <input
              v-model="roomSearch"
              class="tm-search-input"
              placeholder="搜索主题、房号或主讲人"
            />
          </div>
          <button
            type="button"
            class="btn btn-ghost btn-sm tm-icon-btn"
            title="刷新场次列表"
            :disabled="loading"
            @click="loadData"
          >
            <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M16.5 10a6.5 6.5 0 1 1-1.6-4.3" />
              <path d="M16.5 3.5v3h-3" />
            </svg>
          </button>
        </div>
      </header>

      <div class="tm-agenda-scroll">
        <div v-if="loading" class="tm-empty-state">
          <p>正在加载直播日程...</p>
        </div>

        <div v-else-if="!filteredRooms.length" class="tm-empty-state">
          <div class="tm-empty-icon">
            <svg viewBox="0 0 24 24" width="32" height="32" fill="none" stroke="currentColor" stroke-width="1.5">
              <rect x="3" y="4.5" width="18" height="16.5" rx="2.5" />
              <path d="M8 2.5v4M16 2.5v4M3 9.5h18" />
            </svg>
          </div>
          <p>{{ rooms.length ? '没有匹配筛选条件的场次' : '暂无直播日程，点击左侧快捷方块即可创建' }}</p>
        </div>

        <div v-else class="tm-group-stack">
          <section v-for="group in roomGroups" :key="group.key" class="tm-group">
            <div class="tm-group-head">
              <span class="tm-group-dot" :class="group.dotClass" />
              <span class="tm-group-title">{{ group.title }}</span>
              <span class="tm-group-count tabular-nums">{{ group.items.length }}</span>
            </div>

            <div class="tm-card-list">
              <article
                v-for="room in group.items"
                :key="room.id"
                class="tm-room-card"
                :class="{ 'is-live-card': room.effective_status === 'live' }"
              >
                <div class="tm-card-main">
                  <div class="tm-card-top">
                    <h3 class="tm-card-title" :title="room.title">{{ room.title }}</h3>
                    <span class="pill" :class="resolveRoomStatusDisplay(room).pillClass">
                      <span v-if="resolveRoomStatusDisplay(room).showLiveDot" class="live-dot" />
                      {{ resolveRoomStatusDisplay(room).label }}
                    </span>
                    <span v-if="resolveRoomStatusDisplay(room).showReplayBadge" class="pill pill-replay">
                      可回放
                    </span>
                    <span
                      class="tm-mode-tag"
                      :class="room.stream_mode === 'rtmp' ? 'is-rtmp' : 'is-recorded'"
                    >
                      {{ room.stream_mode === 'rtmp' ? '共享屏幕' : '录播模拟' }}
                    </span>
                  </div>

                  <div class="tm-card-meta tabular-nums">
                    <span>{{ formatDateTime(room.scheduled_start_at) }}</span>
                    <span class="meta-dot">·</span>
                    <span>房号 {{ room.room_code }}</span>
                    <template v-if="room.speaker_name">
                      <span class="meta-dot">·</span>
                      <span>主讲 {{ room.speaker_name }}</span>
                    </template>
                    <template v-if="room.video_duration_seconds > 0">
                      <span class="meta-dot">·</span>
                      <span>{{ room.stream_mode === 'rtmp' ? '回放' : '时长' }} {{ formatDuration(room.video_duration_seconds) }}</span>
                    </template>
                    <span class="meta-dot">·</span>
                    <span>在线 {{ room.real_online_count }} / 显 {{ room.display_online_count ?? '隐藏' }}</span>
                    <template v-if="room.visibility_mode === 'companies'">
                      <span class="meta-dot">·</span>
                      <span class="meta-accent">仅指定 {{ room.allowed_company_ids.length }} 家企业</span>
                    </template>
                    <template v-else-if="room.visibility_mode === 'public'">
                      <span class="meta-dot">·</span>
                      <span class="meta-accent" style="color: #07c160;">微信公开可看</span>
                    </template>
                  </div>
                </div>

                <!-- 每张卡片仅保留 2 个高频主动作 + 1 个「···」更多菜单 -->
                <div class="tm-card-actions">
                  <template v-if="room.stream_mode === 'rtmp'">
                    <span
                      v-if="room.effective_status === 'live'"
                      class="live-occupied-badge"
                      :title="
                        room.active_broadcaster
                          ? `当前正由「${room.active_broadcaster.display_name}」直播中，不可重复开播`
                          : '当前场次正在直播中，不可重复开播'
                      "
                    >
                      <span class="live-dot" />
                      {{ room.active_broadcaster ? `${room.active_broadcaster.display_name} 直播中` : '正在直播中' }}
                    </span>
                    <a
                      v-else
                      :href="withFromQuery(`/studio/${room.room_code}`, '/admin/rooms')"
                      target="_blank"
                      class="btn btn-primary btn-sm"
                    >
                      立即开播
                    </a>
                  </template>
                  <button
                    v-else
                    type="button"
                    class="btn btn-sm"
                    :disabled="rowBusyId === room.id"
                    @click="toggleReplay(room)"
                  >
                    {{ room.replay_enabled ? '已开回放' : '开放回放' }}
                  </button>

                  <button
                    type="button"
                    class="btn btn-sm"
                    :class="{ 'btn-primary': room.stream_mode !== 'rtmp' || room.effective_status === 'live' }"
                    @click="router.push(`/admin/console/${room.id}`)"
                  >
                    进入控场
                  </button>

                  <div class="more-menu-wrap">
                    <button
                      type="button"
                      class="btn btn-ghost btn-sm tm-more-btn"
                      aria-label="更多操作"
                      :aria-expanded="openMenuRoomId === room.id"
                      @click.stop="toggleRoomMenu(room.id)"
                    >
                      <svg viewBox="0 0 20 20" width="16" height="16" fill="currentColor">
                        <circle cx="4" cy="10" r="1.6" />
                        <circle cx="10" cy="10" r="1.6" />
                        <circle cx="16" cy="10" r="1.6" />
                      </svg>
                    </button>

                    <div v-if="openMenuRoomId === room.id" class="tm-more-dropdown">
                      <button type="button" class="tm-drop-item" @click="closeRoomMenu(); openEdit(room)">
                        编辑场次
                      </button>
                      <a
                        v-if="isSuper && room.stream_mode === 'rtmp' && room.effective_status === 'live'"
                        :href="withFromQuery(`/studio/${room.room_code}`, '/admin/rooms')"
                        target="_blank"
                        class="tm-drop-item"
                        @click="closeRoomMenu()"
                      >
                        进入演播室（超管接管）
                      </a>
                      <button type="button" class="tm-drop-item" @click="closeRoomMenu(); copyInvite(room)">
                        复制分享通知
                      </button>
                      <button
                        v-if="room.visibility_mode === 'public'"
                        type="button"
                        class="tm-drop-item"
                        @click="closeRoomMenu(); openWechatShare(room)"
                      >
                        微信分享（二维码/链接）
                      </button>
                      <a
                        :href="withFromQuery(`/room/${room.room_code}`, '/admin/rooms')"
                        target="_blank"
                        class="tm-drop-item"
                        @click="closeRoomMenu()"
                      >
                        打开观众页 ↗
                      </a>
                      <router-link
                        :to="{ path: '/admin/stats', query: { roomId: room.id } }"
                        class="tm-drop-item"
                        @click="closeRoomMenu()"
                      >
                        会后数据复盘
                      </router-link>
                      <button
                        v-if="room.stream_mode === 'rtmp'"
                        type="button"
                        class="tm-drop-item"
                        :disabled="rowBusyId === room.id"
                        @click="closeRoomMenu(); toggleReplay(room)"
                      >
                        {{ room.replay_enabled ? '关闭回放' : '一键开放回放' }}
                      </button>
                      <template v-if="isSuper">
                        <div class="tm-drop-divider" />
                        <button
                          type="button"
                          class="tm-drop-item is-danger"
                          :disabled="rowBusyId === room.id"
                          @click="closeRoomMenu(); deleteRoom(room)"
                        >
                          删除场次
                        </button>
                      </template>
                    </div>
                  </div>
                </div>
              </article>
            </div>
          </section>
        </div>
      </div>
    </section>

    <!-- 新建/编辑场次弹窗（腾讯会议式极简主区 + 更多设置折叠） -->
    <div v-if="showModal" class="modal-backdrop" @click.self="showModal = false">
      <div class="modal-panel" style="max-width: 720px;">
        <div class="modal-header">
          <h3>{{ editingId ? '编辑直播场次' : '新建直播场次' }}</h3>
          <button class="btn btn-ghost btn-sm" @click="showModal = false">✕</button>
        </div>

        <div class="modal-body form-grid">
          <!-- 直播方式选择：共享屏幕直播 vs 录播模拟直播 -->
          <div class="mode-switch">
            <button
              type="button"
              class="mode-btn"
              :class="{ active: form.stream_mode === 'rtmp' }"
              @click="form.stream_mode = 'rtmp'"
            >
              <strong>🖥️ 共享屏幕直播</strong>
              <span>电脑共享屏幕与音麦实时开播，支持自动录回放</span>
            </button>
            <button
              type="button"
              class="mode-btn"
              :class="{ active: form.stream_mode === 'recorded' }"
              @click="form.stream_mode = 'recorded'"
            >
              <strong>🎬 录播模拟直播</strong>
              <span>上传提前录好的 MP4 视频，到点同步模拟直播</span>
            </button>
          </div>

          <!-- 核心必填区 -->
          <div class="field">
            <label>直播主题 *</label>
            <input v-model="form.title" class="input" placeholder="如：星火直播 AI 2026 春季新品发布会" />
          </div>

          <div class="grid-2">
            <div class="field">
              <label>计划开播时间 *</label>
              <DateTimePicker v-model="form.scheduled_start_local" placeholder="选择计划开播时间" />
            </div>
            <div class="field">
              <label>主讲人</label>
              <input v-model="form.speaker_name" class="input" placeholder="如：陈总 / 产品团队" />
            </div>
          </div>

          <!-- 模式专属核心项 -->
          <div v-if="form.stream_mode === 'recorded'" class="sub-box">
            <div class="sub-title">录播视频源</div>
            <div class="upload-row">
              <label class="btn btn-sm">
                {{ uploadingVideo ? `上传中 ${uploadPercent}%` : '上传本地 MP4 视频' }}
                <input type="file" accept="video/mp4" hidden :disabled="uploadingVideo" @change="onVideoFileSelect" />
              </label>
              <span class="hint">或直接在下方粘贴已有 MP4 / M3U8 视频地址</span>
            </div>
            <div v-if="uploadingVideo || uploadPercent > 0" class="progress-track">
              <div class="progress-fill" :style="{ width: `${uploadPercent}%` }" />
            </div>
            <div class="field" style="margin-top: 10px;">
              <input
                v-model="form.video_url"
                class="input"
                placeholder="https://.../video.mp4 或上传本地视频后自动填充"
                @input="onManualVideoUrlInput"
              />
            </div>

            <!-- 视频时长自动识别状态 / 失败兜底 -->
            <div class="duration-status-bar">
              <span v-if="durationProbeState === 'probing'" class="duration-pill is-probing">
                ⏳ 正在自动识别视频时长…
              </span>
              <span
                v-else-if="durationProbeState === 'detected' && form.video_duration_seconds > 0"
                class="duration-pill is-detected tabular-nums"
              >
                ✓ 已自动识别视频时长：{{ formatDuration(form.video_duration_seconds) }}（{{ form.video_duration_seconds }} 秒，播完将自动结束）
              </span>
              <div v-else-if="durationProbeState === 'failed'" class="duration-fallback">
                <div class="duration-fallback-head">
                  <span class="duration-pill is-warn">
                    ⚠️ 未能自动读取该外链视频时长（可能受跨域或防盗链限制）
                  </span>
                  <button
                    type="button"
                    class="btn btn-sm"
                    @click="runRemoteDurationProbe(form.video_url)"
                  >
                    重新识别
                  </button>
                </div>
                <div class="duration-fallback-row">
                  <span class="hint">可留空（由控场台手动结束），或手动补填总秒数：</span>
                  <div class="duration-fallback-input">
                    <DarkNumberInput
                      v-model="form.video_duration_seconds"
                      :min="0"
                      :max="86400"
                      :step="1"
                      aria-label="兜底视频总时长（秒）"
                    />
                    <span class="hint">秒</span>
                  </div>
                </div>
              </div>
              <span v-else class="hint">
                上传本地视频或填入有效链接后，将自动识别视频总时长用于同步结束判断。
              </span>
            </div>
          </div>

          <div v-else class="sub-box rtmp-simple-box">
            <label class="check-label" style="padding-bottom: 0;">
              <input v-model="form.auto_record_replay" type="checkbox" /> 停播后自动挂接云端回放
            </label>
            <span class="hint">保存后点击列表中的「立即开播」即可共享电脑屏幕开播</span>
          </div>

          <!-- 「更多设置」折叠面板：收纳非高频项 -->
          <div class="advanced-toggle-box">
            <button
              type="button"
              class="advanced-toggle-btn"
              :aria-expanded="showAdvancedSettings"
              @click="showAdvancedSettings = !showAdvancedSettings"
            >
              <span class="advanced-toggle-left">
                <strong>更多设置</strong>
                <span class="hint">房间号、专栏、封面、权限、弹幕、暖场脚本等</span>
              </span>
              <span class="advanced-toggle-right">
                <span v-if="advancedSummaryTags.length" class="advanced-summary-pills">
                  <span v-for="tag in advancedSummaryTags.slice(0, 3)" :key="tag" class="adv-pill">
                    {{ tag }}
                  </span>
                  <span v-if="advancedSummaryTags.length > 3" class="adv-pill">
                    +{{ advancedSummaryTags.length - 3 }}
                  </span>
                </span>
                <span class="advanced-chevron" :class="{ open: showAdvancedSettings }">▾</span>
              </span>
            </button>

            <div v-if="showAdvancedSettings" class="advanced-body">
              <div class="grid-3">
                <div class="field">
                  <label>房间号（留空自动生成）</label>
                  <input v-model="form.room_code" class="input" placeholder="如 10086" />
                </div>
                <div class="field">
                  <label>所属系列专栏</label>
                  <DarkSelect v-model="form.column_id" :options="columnSelectOptions" />
                </div>
                <div class="field">
                  <label>画面布局</label>
                  <DarkSelect v-model="form.layout_mode" :options="layoutModeOptions" />
                </div>
              </div>

              <div class="grid-2">
                <div class="field">
                  <label>初始状态</label>
                  <DarkSelect v-model="form.status" :options="statusSelectOptions" />
                </div>
                <div v-if="form.stream_mode === 'rtmp'" class="field">
                  <label>推流延迟缓冲时长</label>
                  <div class="delay-control-row">
                    <DarkSelect
                      v-model="delayPreset"
                      :options="delayOptions"
                      @change="onDelayPresetChange"
                    />
                    <div v-if="delayPreset === 'custom'" class="delay-custom-wrap">
                      <input
                        v-model.number="form.push_delay_seconds"
                        type="number"
                        min="0"
                        max="300"
                        class="input tabular-nums"
                        placeholder="0-300"
                      />
                      <span class="delay-unit">秒</span>
                    </div>
                  </div>
                </div>
                <div v-else class="field">
                  <label>初始顶部公告</label>
                  <input v-model="form.announcement" class="input" placeholder="可选：展示在互动区顶部的公告内容" />
                </div>
              </div>

              <div class="grid-2">
                <div class="field">
                  <label>封面图 URL（可上传或贴图链）</label>
                  <div style="display: flex; gap: 8px;">
                    <input v-model="form.cover_url" class="input" placeholder="封面图片地址" />
                    <label class="btn btn-sm">
                      {{ uploadingCover ? '上传中' : '上传' }}
                      <input type="file" accept="image/*" hidden :disabled="uploadingCover" @change="onCoverFileSelect" />
                    </label>
                  </div>
                </div>
                <div v-if="form.stream_mode === 'rtmp'" class="field">
                  <label>初始顶部公告</label>
                  <input v-model="form.announcement" class="input" placeholder="可选：展示在互动区顶部的公告内容" />
                </div>
              </div>

              <!-- 初始氛围基数（按区间随机生成） -->
              <div class="sub-box">
                <div class="sub-title">初始氛围基数（创建时在区间内随机生成，更自然）</div>
                <div class="grid-2">
                  <div class="field">
                    <label>在线人数基数区间</label>
                    <DarkSelect v-model="onlineRangePreset" :options="onlineRangeOptions" />
                    <div v-if="onlineRangePreset === 'custom'" class="range-custom-row">
                      <input v-model.number="onlineCustomMin" type="number" min="0" max="1000000" class="input tabular-nums" placeholder="最小值" />
                      <span class="range-sep">~</span>
                      <input v-model.number="onlineCustomMax" type="number" min="0" max="1000000" class="input tabular-nums" placeholder="最大值" />
                    </div>
                  </div>
                  <div class="field">
                    <label>点赞基数区间</label>
                    <DarkSelect v-model="likeRangePreset" :options="likeRangeOptions" />
                    <div v-if="likeRangePreset === 'custom'" class="range-custom-row">
                      <input v-model.number="likeCustomMin" type="number" min="0" max="10000000" class="input tabular-nums" placeholder="最小值" />
                      <span class="range-sep">~</span>
                      <input v-model.number="likeCustomMax" type="number" min="0" max="10000000" class="input tabular-nums" placeholder="最大值" />
                    </div>
                  </div>
                </div>
              </div>

              <!-- AI 拟真暖场（共享屏幕直播开播即生效，无需再进控场台单独开启） -->
              <div v-if="form.stream_mode === 'rtmp'" class="sub-box ai-warmup-box">
                <div class="ai-warmup-head">
                  <div class="sub-title" style="margin: 0;">🤖 AI 拟真暖场</div>
                  <span class="hint">开播后自动听讲生成拟真评论，控场台也可随时开关</span>
                </div>
                <div class="ai-warmup-main-row">
                  <label class="ai-warmup-check">
                    <input v-model="form.ai_warmup_enabled" type="checkbox" />
                    <span>开启 AI 听讲实时自动暖场</span>
                  </label>
                </div>
                <div class="ai-warmup-options-row" :class="{ 'is-dimmed': !form.ai_warmup_enabled }">
                  <label class="ai-warmup-check ai-warmup-yield-check">
                    <input v-model="form.ai_warmup_yield_active" type="checkbox" />
                    <span>观众活跃时自动退让（30秒≥3条真评跳过）</span>
                  </label>
                  <div class="ai-warmup-freq-field">
                    <span class="ai-warmup-freq-label">频率</span>
                    <div class="ai-warmup-freq-select">
                      <DarkSelect v-model="form.ai_warmup_frequency" :options="aiFreqOptions" />
                    </div>
                  </div>
                </div>
              </div>
              <div v-else class="sub-box ai-warmup-guide-box">
                <div class="ai-warmup-guide-text">
                  <strong>🤖 AI 拟真暖场</strong>
                  <span class="hint">录播模拟请下滑至底部「时间轴预设暖场」，点击「✨ AI 根据视频一键生成」按视频语音提前生成暖场脚本</span>
                </div>
                <button type="button" class="btn btn-sm" @click="scrollToWarmupScripts">直达生成区 ↓</button>
              </div>

              <div class="field">
                <label>直播简介</label>
                <textarea v-model="form.description" class="textarea" placeholder="介绍本场直播议程、适合人群与核心看点" />
              </div>

              <!-- 可见范围 -->
              <div class="sub-box">
                <div class="sub-title">观看权限范围</div>
                <div class="radio-row">
                  <label><input v-model="form.visibility_mode" type="radio" value="all" /> 系统内所有有效账号可见（主账号/子账号/体验号/演示号）</label>
                  <label><input v-model="form.visibility_mode" type="radio" value="companies" /> 仅指定客户企业可见</label>
                  <label><input v-model="form.visibility_mode" type="radio" value="public" /> 公开（微信扫码/链接外部观众可看）</label>
                </div>
                <div v-if="form.visibility_mode === 'companies'" class="company-picker">
                  <div class="company-dropdown-wrap">
                    <button
                      type="button"
                      class="company-dropdown-trigger"
                      :class="{ open: companyDropdownOpen }"
                      @click="companyDropdownOpen = !companyDropdownOpen"
                    >
                      <span class="company-trigger-text">
                        {{
                          form.allowed_company_ids.length
                            ? `已选择 ${form.allowed_company_ids.length} 家客户企业（点击继续搜索/修改）`
                            : `点击搜索并选择客户企业（共 ${companies.length} 家可选）`
                        }}
                      </span>
                      <span class="company-trigger-arrow">{{ companyDropdownOpen ? '▴' : '▾' }}</span>
                    </button>

                    <div v-if="companyDropdownOpen" class="company-dropdown-panel">
                      <div class="company-search-bar">
                        <input
                          v-model="companySearch"
                          class="input company-search-input"
                          placeholder="输入企业全称、简称或企业 ID 实时搜索..."
                          @click.stop
                        />
                        <button
                          v-if="companySearch"
                          type="button"
                          class="btn btn-sm btn-ghost"
                          @click="companySearch = ''"
                        >
                          清除
                        </button>
                      </div>

                      <div class="company-option-list">
                        <label
                          v-for="c in filteredCompanies"
                          :key="c.company_id"
                          class="company-option-item"
                          :class="{ selected: form.allowed_company_ids.includes(c.company_id) }"
                        >
                          <input
                            type="checkbox"
                            :checked="form.allowed_company_ids.includes(c.company_id)"
                            @change="toggleCompanyId(c.company_id)"
                          />
                          <span class="company-option-name">
                            {{ c.company_name }}
                            <span v-if="c.alias_name && c.alias_name !== c.company_name" class="company-option-alias">
                              · {{ c.alias_name }}
                            </span>
                          </span>
                          <span class="company-option-id tabular-nums">#{{ c.company_id }}</span>
                        </label>
                        <div v-if="!filteredCompanies.length" class="company-empty">
                          未找到匹配的客户企业，可在下方手动输入企业 ID 添加
                        </div>
                      </div>

                      <div class="company-manual-footer">
                        <input
                          v-model="manualCompanyInput"
                          class="input"
                          placeholder="手动输入企业 ID 添加（如 1002）"
                          @keydown.enter.prevent="addManualCompany"
                        />
                        <button type="button" class="btn btn-sm" @click="addManualCompany">添加</button>
                      </div>
                    </div>
                  </div>
                  <div class="hint" style="margin-top: 6px;">本公司系统账号默认拥有所有直播间观看权限，无需单独勾选。</div>

                  <div v-if="form.allowed_company_ids.length" class="selected-companies-row">
                    <span class="hint">已选（{{ form.allowed_company_ids.length }}）：</span>
                    <span v-for="cid in form.allowed_company_ids" :key="cid" class="selected-company-tag">
                      <span>{{ formatCompanyLabel(cid) }}</span>
                      <button type="button" class="tag-remove" title="移除" @click="removeCompanyId(cid)">×</button>
                    </span>
                    <button type="button" class="btn btn-sm btn-ghost" @click="clearSelectedCompanies">清空</button>
                  </div>
                </div>
              </div>

              <!-- 弹幕设置 -->
              <div class="sub-box">
                <div class="sub-title">弹幕样式配置</div>
                <div class="grid-4">
                  <label class="check-label">
                    <input v-model="form.danmaku_config.enabled" type="checkbox" /> 开启弹幕
                  </label>
                  <div class="field">
                    <label>显示区域</label>
                    <DarkSelect v-model="form.danmaku_config.area" :options="danmakuAreaOptions" />
                  </div>
                  <div class="field">
                    <label>滚动速度</label>
                    <DarkSelect v-model="form.danmaku_config.speed" :options="danmakuSpeedOptions" />
                  </div>
                  <div class="field">
                    <label>字号 / 透明度</label>
                    <div style="display: flex; gap: 6px;">
                      <input v-model.number="form.danmaku_config.fontSize" type="number" min="12" max="32" class="input" />
                      <input v-model.number="form.danmaku_config.opacity" type="number" min="0.2" max="1" step="0.1" class="input" />
                    </div>
                  </div>
                </div>
              </div>

              <!-- 时间轴暖场脚本 -->
              <div ref="warmupScriptsSectionRef" class="sub-box">
                <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 10px;">
                  <div class="sub-title" style="margin: 0;">时间轴预设暖场评论/弹幕（开播后按秒数自动触发）</div>
                  <div style="display: flex; align-items: center; gap: 8px;">
                    <button
                      v-if="form.stream_mode === 'recorded'"
                      type="button"
                      class="btn btn-primary btn-sm"
                      :disabled="generatingAiScripts || uploadingVideo"
                      @click="generateAiWarmupScripts"
                    >
                      {{ generatingAiScripts ? '⏳ AI 识别视频生成中...' : '✨ AI 根据视频一键生成' }}
                    </button>
                    <button type="button" class="btn btn-sm" @click="addWarmupRow">+ 添加一条</button>
                  </div>
                </div>
                <div v-if="!form.warmup_scripts.length" class="hint">暂无预设暖场脚本，可在控场台随时手动发送。</div>
                <div v-for="(item, idx) in form.warmup_scripts" :key="idx" class="warmup-row">
                  <div class="warmup-sec-group">
                    <span class="warmup-sec-affix">开播后</span>
                    <input
                      v-model.number="item.trigger_second"
                      type="number"
                      min="0"
                      class="input warmup-sec-input tabular-nums"
                      placeholder="15"
                      aria-label="开播后第几秒触发"
                    />
                    <span class="warmup-sec-affix">秒</span>
                  </div>
                  <input v-model="item.nickname" class="input" style="width: 140px;" placeholder="昵称(空则随机)" />
                  <input v-model="item.content" class="input" style="flex: 1;" placeholder="暖场评论内容" />
                  <button type="button" class="btn btn-danger btn-sm" @click="removeWarmupRow(idx)">删</button>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div class="modal-footer">
          <button class="btn" @click="showModal = false">取消</button>
          <button class="btn btn-primary" :disabled="saving" @click="saveRoom">
            {{ saving ? '保存中...' : '保存场次' }}
          </button>
        </div>
      </div>
    </div>

    <WechatShareModal
      :open="Boolean(wechatShareTarget)"
      :room-id="wechatShareTarget?.id || ''"
      :room-title="wechatShareTarget?.title || ''"
      :room-code="wechatShareTarget?.room_code || ''"
      :visibility-mode="wechatShareTarget?.visibility_mode"
      :site-name="siteBrand.site_name"
      @close="wechatShareTarget = null"
    />
  </div>
</template>

<style scoped>
.tm-rooms-workspace {
  height: 100%;
  min-height: 0;
  display: grid;
  grid-template-columns: 356px minmax(0, 1fr);
  background: var(--bg-canvas);
}

/* 左侧：腾讯会议桌面端快捷方块区 */
.tm-left-pane {
  border-right: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 28px 28px 36px;
}
.tm-left-inner {
  width: 100%;
  max-width: 286px;
  display: flex;
  flex-direction: column;
  gap: 28px;
}
.tm-greeting {
  text-align: center;
}
.tm-greeting h1 {
  margin: 0 0 6px;
  font-size: 20px;
  font-weight: 700;
  letter-spacing: -0.01em;
}
.tm-date {
  margin: 0;
  font-size: 13px;
  color: var(--text-muted);
}

.tm-action-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 20px 16px;
}
.tm-action-tile {
  border: none;
  background: transparent;
  padding: 10px 6px;
  border-radius: 14px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  transition: background 0.16s ease, transform 0.16s ease;
}
.tm-action-tile:hover {
  background: var(--bg-subtle-hover);
  transform: translateY(-2px);
}
.tm-tile-icon {
  width: 58px;
  height: 58px;
  border-radius: 16px;
  color: #fff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: transform 0.16s ease, box-shadow 0.16s ease;
}
.tm-tile-icon svg {
  width: 26px;
  height: 26px;
}
.tm-action-tile:hover .tm-tile-icon {
  transform: scale(1.04);
}
.tile-orange {
  background: linear-gradient(145deg, #ff6c2f, #e84412);
  box-shadow: 0 10px 22px rgba(255, 90, 31, 0.28);
}
.tile-blue {
  background: linear-gradient(145deg, #3b82f6, #2563eb);
  box-shadow: 0 10px 22px rgba(37, 99, 235, 0.25);
}
.tile-emerald {
  background: linear-gradient(145deg, #10b981, #059669);
  box-shadow: 0 10px 22px rgba(5, 150, 105, 0.24);
}
.tile-violet {
  background: linear-gradient(145deg, #6366f1, #4f46e5);
  box-shadow: 0 10px 22px rgba(79, 70, 229, 0.24);
}
.tm-tile-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}
.tm-tile-sub {
  font-size: 11px;
  color: var(--text-muted);
  line-height: 1.25;
}

.tm-summary-strip {
  display: flex;
  align-items: center;
  justify-content: space-around;
  padding: 14px 12px;
  border-radius: 12px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
}
.tm-sum-item {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
}
.tm-sum-num {
  font-size: 19px;
  font-weight: 700;
  color: var(--text-primary);
  line-height: 1.2;
}
.tm-sum-num.is-live {
  color: var(--danger);
}
.tm-sum-label {
  font-size: 11px;
  color: var(--text-muted);
}
.tm-sum-sep {
  width: 1px;
  height: 24px;
  background: var(--border-subtle);
}

/* 右侧：清爽日程列表区 */
.tm-right-pane {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.tm-list-header {
  height: 60px;
  padding: 0 24px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-shrink: 0;
}
.tm-seg-tabs {
  display: inline-flex;
  align-items: center;
  padding: 3px;
  border-radius: 10px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  gap: 2px;
}
.tm-seg-btn {
  border: none;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  padding: 5px 12px;
  border-radius: 7px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  transition: all 0.14s ease;
}
.tm-seg-btn:hover {
  color: var(--text-primary);
}
.tm-seg-btn.active {
  background: var(--bg-surface);
  color: var(--text-primary);
  font-weight: 600;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.14);
}
.tm-seg-count {
  font-size: 11px;
  color: var(--text-muted);
}
.tm-header-tools {
  display: flex;
  align-items: center;
  gap: 8px;
}
.tm-search-wrap {
  position: relative;
  width: 224px;
}
.tm-search-icon {
  position: absolute;
  left: 10px;
  top: 50%;
  transform: translateY(-50%);
  width: 14px;
  height: 14px;
  color: var(--text-muted);
  pointer-events: none;
}
.tm-search-input {
  width: 100%;
  height: 34px;
  padding: 0 12px 0 30px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-input);
  color: var(--text-primary);
  font-size: 12px;
  outline: none;
  transition: border-color 0.15s ease;
}
.tm-search-input:focus {
  border-color: var(--accent);
}
.tm-icon-btn {
  width: 34px;
  height: 34px;
  padding: 0;
}

.tm-agenda-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 20px 24px 36px;
}
.tm-empty-state {
  height: 100%;
  min-height: 280px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  color: var(--text-muted);
  font-size: 13px;
}
.tm-empty-icon {
  width: 56px;
  height: 56px;
  border-radius: 16px;
  background: var(--bg-subtle);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-muted);
}

.tm-group-stack {
  display: flex;
  flex-direction: column;
  gap: 22px;
}
.tm-group-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 10px;
  padding: 0 2px;
}
.tm-group-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
}
.tm-group-dot.dot-live {
  background: var(--danger);
}
.tm-group-dot.dot-preview {
  background: var(--amber);
}
.tm-group-dot.dot-muted {
  background: var(--text-muted);
}
.tm-group-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
}
.tm-group-count {
  font-size: 11px;
  color: var(--text-muted);
}

.tm-card-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.tm-room-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 14px 16px;
  border-radius: 12px;
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  box-shadow: var(--shadow-card);
  transition: border-color 0.15s ease, transform 0.15s ease;
}
.tm-room-card:hover {
  border-color: var(--border-strong);
}
.tm-room-card.is-live-card {
  border-color: var(--pill-live-border);
}

.tm-card-main {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.tm-card-top {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex-wrap: wrap;
}
.tm-card-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 420px;
}
.tm-mode-tag {
  font-size: 11px;
  padding: 1px 8px;
  border-radius: 6px;
  font-weight: 500;
  white-space: nowrap;
}
.tm-mode-tag.is-rtmp {
  background: var(--sky-soft);
  color: var(--pill-assistant-text);
}
.tm-mode-tag.is-recorded {
  background: var(--bg-subtle-hover);
  color: var(--text-secondary);
}

.tm-card-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 12px;
  color: var(--text-muted);
}
.meta-dot {
  opacity: 0.45;
}
.meta-accent {
  color: var(--accent-text);
}

.tm-card-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
.live-occupied-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 11px;
  border-radius: 8px;
  font-size: 12px;
  font-weight: 500;
  color: var(--pill-live-text, #ef4444);
  background: var(--pill-live-bg, rgba(239, 68, 68, 0.1));
  border: 1px solid var(--pill-live-border, rgba(239, 68, 68, 0.28));
  white-space: nowrap;
  user-select: none;
  cursor: not-allowed;
}
.more-menu-wrap {
  position: relative;
}
.tm-more-btn {
  width: 30px;
  height: 30px;
  padding: 0;
  border-radius: 8px;
}
.tm-more-dropdown {
  position: absolute;
  right: 0;
  top: 36px;
  width: 152px;
  padding: 5px;
  border-radius: 10px;
  background: var(--bg-menu);
  border: 1px solid var(--border-strong);
  box-shadow: var(--shadow-menu);
  z-index: 60;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.tm-drop-item {
  width: 100%;
  border: none;
  background: transparent;
  color: var(--text-primary);
  font-size: 13px;
  text-align: left;
  padding: 8px 12px;
  border-radius: 7px;
  display: block;
  transition: background 0.12s ease;
}
.tm-drop-item:hover:not(:disabled) {
  background: var(--bg-subtle-hover);
}
.tm-drop-item.is-danger {
  color: var(--danger-text);
}
.tm-drop-item.is-danger:hover:not(:disabled) {
  background: var(--danger-soft);
}
.tm-drop-divider {
  height: 1px;
  background: var(--border-subtle);
  margin: 3px 0;
}

/* 新建/编辑弹窗表单（全面适配深/浅双主题） */
.form-grid {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.grid-2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}
.grid-3 {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 12px;
}
.rtmp-top-row {
  align-items: end;
}
.delay-control-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.delay-custom-wrap {
  display: flex;
  align-items: center;
  gap: 4px;
  width: 112px;
  flex-shrink: 0;
}
.delay-unit {
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
}
.rtmp-check-field {
  justify-content: flex-end;
}
.rtmp-check-field .check-label {
  height: 38px;
  padding-bottom: 0;
}
.grid-4 {
  display: grid;
  grid-template-columns: 110px 1fr 1fr 1.2fr;
  gap: 12px;
  align-items: end;
}
.sub-box {
  padding: 14px;
  border-radius: 10px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
}
.sub-title {
  font-size: 14px;
  font-weight: 600;
  margin-bottom: 10px;
}
.upload-row {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.hint {
  font-size: 12px;
  color: var(--text-muted);
}
.duration-status-bar {
  margin-top: 10px;
}
.duration-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border-radius: 8px;
  font-size: 12px;
  line-height: 1.4;
}
.duration-pill.is-probing {
  background: var(--sky-soft);
  border: 1px solid var(--pill-assistant-border);
  color: var(--pill-assistant-text);
}
.duration-pill.is-detected {
  background: var(--emerald-soft);
  border: 1px solid var(--pill-replay-border);
  color: var(--pill-replay-text);
}
.duration-pill.is-warn {
  background: var(--amber-soft);
  border: 1px solid var(--pill-preview-border);
  color: var(--pill-preview-text);
}
.duration-fallback {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--amber-soft);
  border: 1px solid var(--pill-preview-border);
}
.duration-fallback-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.duration-fallback-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.duration-fallback-input {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  width: 150px;
}
.progress-track {
  height: 6px;
  border-radius: 999px;
  background: var(--bg-subtle-hover);
  margin-top: 10px;
  overflow: hidden;
}
.progress-fill {
  height: 100%;
  background: linear-gradient(90deg, #ff5a1f, #fb923c);
  transition: width 0.2s ease;
}
.radio-row {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  font-size: 14px;
}
.range-custom-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 6px;
}
.range-sep {
  color: var(--text-secondary);
  font-weight: 600;
}
.ai-warmup-box {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.ai-warmup-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.ai-warmup-main-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.ai-warmup-check {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  color: var(--text-primary);
  cursor: pointer;
  user-select: none;
  line-height: 1.45;
}
.ai-warmup-check input[type='checkbox'] {
  width: 16px;
  height: 16px;
  margin: 0;
  flex-shrink: 0;
  accent-color: var(--accent);
}
.ai-warmup-options-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding-top: 8px;
  border-top: 1px dashed var(--border-subtle);
  transition: opacity 0.15s ease;
}
.ai-warmup-options-row.is-dimmed {
  opacity: 0.62;
}
.ai-warmup-yield-check {
  flex: 1 1 260px;
  min-width: 0;
}
.ai-warmup-freq-field {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
.ai-warmup-freq-label {
  font-size: 13px;
  color: var(--text-secondary);
  white-space: nowrap;
}
.ai-warmup-freq-select {
  width: 168px;
}
.ai-warmup-guide-box {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.ai-warmup-guide-text {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  flex: 1 1 260px;
  min-width: 0;
  font-size: 13px;
  color: var(--text-primary);
}
.company-picker {
  margin-top: 12px;
}
.company-dropdown-wrap {
  position: relative;
}
.company-dropdown-trigger {
  width: 100%;
  min-height: 40px;
  padding: 9px 13px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-strong);
  background: var(--bg-input);
  color: var(--text-primary);
  font-size: 14px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  text-align: left;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}
.company-dropdown-trigger:hover,
.company-dropdown-trigger.open {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px rgba(255, 90, 31, 0.12);
}
.company-trigger-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.company-trigger-arrow {
  flex-shrink: 0;
  color: var(--text-muted);
  font-size: 13px;
}
.company-dropdown-panel {
  margin-top: 6px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-strong);
  background: var(--bg-menu);
  box-shadow: var(--shadow-menu);
  overflow: hidden;
}
.company-search-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
}
.company-search-input {
  flex: 1;
  min-width: 0;
}
.company-option-list {
  max-height: 220px;
  overflow-y: auto;
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.company-option-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  cursor: pointer;
  font-size: 14px;
  color: var(--text-primary);
  transition: background 0.12s ease;
}
.company-option-item:hover {
  background: var(--bg-subtle-hover);
}
.company-option-item.selected {
  background: var(--accent-soft);
  color: var(--accent-text);
  font-weight: 500;
}
.company-option-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.company-option-alias {
  color: var(--text-secondary);
  font-size: 13px;
}
.company-option-id {
  flex-shrink: 0;
  font-size: 12px;
  color: var(--text-muted);
}
.company-empty {
  padding: 18px 12px;
  text-align: center;
  font-size: 13px;
  color: var(--text-muted);
}
.company-manual-footer {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px;
  border-top: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
}
.check-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 14px;
  padding-bottom: 8px;
}
.selected-companies-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 10px;
}
.selected-company-tag {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  border-radius: 999px;
  background: var(--accent-soft);
  border: 1px solid rgba(255, 90, 31, 0.35);
  font-size: 13px;
  color: var(--accent-text);
}
.tag-remove {
  border: none;
  background: transparent;
  color: var(--danger-text);
  font-size: 14px;
  line-height: 1;
  padding: 0 2px;
}
.warmup-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}
.warmup-sec-group {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.warmup-sec-affix {
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
}
.warmup-sec-input {
  width: 72px;
  text-align: center;
}
.rtmp-simple-box {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.advanced-toggle-box {
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
  overflow: hidden;
}
.advanced-toggle-btn {
  width: 100%;
  border: none;
  background: transparent;
  padding: 11px 14px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  text-align: left;
  color: var(--text-primary);
  transition: background 0.14s ease;
}
.advanced-toggle-btn:hover {
  background: var(--bg-subtle-hover);
}
.advanced-toggle-left {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.advanced-toggle-left strong {
  font-size: 13px;
  font-weight: 600;
}
.advanced-toggle-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
.advanced-summary-pills {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}
.adv-pill {
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent-text);
  font-size: 11px;
  font-weight: 500;
}
.advanced-chevron {
  font-size: 14px;
  color: var(--text-muted);
  transition: transform 0.18s ease;
}
.advanced-chevron.open {
  transform: rotate(180deg);
}
.advanced-body {
  padding: 14px;
  border-top: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.mode-switch {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}
.mode-btn {
  text-align: left;
  padding: 12px 14px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-input);
  display: flex;
  flex-direction: column;
  gap: 4px;
  transition: border-color 0.14s ease, background 0.14s ease;
}
.mode-btn strong {
  font-size: 13px;
  color: var(--text-primary);
}
.mode-btn span {
  font-size: 11px;
  color: var(--text-muted);
  line-height: 1.45;
}
.mode-btn.active {
  border-color: var(--accent);
  background: var(--accent-soft);
}

@media (max-width: 1180px) {
  .tm-rooms-workspace {
    grid-template-columns: 1fr;
    height: auto;
  }
  .tm-left-pane {
    border-right: none;
    border-bottom: 1px solid var(--border-subtle);
    padding: 24px 20px;
  }
  .tm-left-inner {
    max-width: 560px;
    gap: 18px;
  }
  .tm-action-grid {
    grid-template-columns: repeat(4, 1fr);
    gap: 10px;
  }
  .tm-agenda-scroll {
    overflow: visible;
  }
}

@media (max-width: 768px) {
  .tm-action-grid {
    grid-template-columns: 1fr 1fr;
  }
  .tm-list-header {
    height: auto;
    padding: 12px 16px;
    flex-wrap: wrap;
  }
  .tm-search-wrap {
    width: 100%;
    flex: 1;
  }
  .tm-room-card {
    flex-direction: column;
    align-items: flex-start;
  }
  .tm-card-actions {
    width: 100%;
    justify-content: flex-end;
  }
  .grid-2,
  .grid-3,
  .grid-4,
  .mode-switch {
    grid-template-columns: 1fr;
  }
  .ai-warmup-options-row {
    flex-direction: column;
    align-items: stretch;
  }
  .ai-warmup-yield-check {
    flex: none;
  }
  .ai-warmup-freq-field {
    width: 100%;
    justify-content: space-between;
  }
  .ai-warmup-freq-select {
    flex: 1;
    min-width: 0;
    width: auto;
  }
}
</style>
