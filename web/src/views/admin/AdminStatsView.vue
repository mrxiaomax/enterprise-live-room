<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { ApiError, apiRequest, formatDateTime, formatWatchMinutes } from '../../api/client';
import DarkSelect, { type DarkSelectOption } from '../../components/DarkSelect.vue';
import { useToast } from '../../composables/useToast';
import type { AdminLiveRoom, RoomStatsResponse } from '../../types';
import { downloadCsv, downloadXlsx, type XlsxSheetInput } from '../../utils/xlsxExport';

const route = useRoute();
const router = useRouter();
const toast = useToast();

const rooms = ref<AdminLiveRoom[]>([]);
const selectedRoomId = ref('');
const stats = ref<RoomStatsResponse | null>(null);
const loading = ref(false);
const loadError = ref('');
let statsSeq = 0;

// 复盘交互状态
const activeTab = ref<'companies' | 'viewers' | 'messages'>('companies');
const excludeOwnCompany = ref(false);
const searchKeyword = ref('');
const companyAttendanceFilter = ref<'all' | 'attended' | 'absent'>('all');
const viewerAccountFilter = ref<string>('all');
const viewerSortBy = ref<'watch' | 'messages' | 'recent'>('watch');
const messageStatusFilter = ref<'all' | 'visible' | 'shadow_hidden'>('all');

function accountTypeLabel(type: string | null | undefined): string {
  if (!type) return '--';
  const map: Record<string, string> = {
    main: '主账号',
    sub: '子账号',
    trial: '体验号',
    demo: '演示号',
    wechat: '微信观众',
  };
  return map[type] ?? type;
}

function visibilityLabel(mode: string): string {
  if (mode === 'companies') return '仅指定客户企业';
  if (mode === 'public') return '公开（微信可看）';
  return '全系统账号';
}

function roomStatusLabel(status: string): string {
  const map: Record<string, string> = {
    draft: '草稿',
    scheduled: '预告中',
    live: '直播中',
    ended: '已结束',
  };
  return map[status] ?? status;
}

function formatDurationClock(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds || 0));
  if (safe === 0) return '0 秒';
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  if (h > 0) return `${h}小时${m}分${s}秒`;
  if (m > 0) return `${m}分${s}秒`;
  return `${s}秒`;
}

function formatPercent(part: number, total: number): string {
  if (!total || total <= 0) return '0%';
  return `${Math.round((part / total) * 100)}%`;
}

const roomOptions = computed<DarkSelectOption<string>[]>(() =>
  rooms.value.map((r) => ({
    value: r.id,
    label: `[${r.stream_mode === 'rtmp' ? '共享屏幕' : '录播模拟'} · ${r.room_code}] ${r.title}`,
  })),
);

const ownViewerCount = computed(() =>
  (stats.value?.viewers ?? []).filter((v) => v.is_own_company).length,
);

// 按「排除本公司内部账号」开关过滤后的基础数据集
const scopedViewers = computed(() => {
  const list = stats.value?.viewers ?? [];
  return excludeOwnCompany.value ? list.filter((v) => !v.is_own_company) : list;
});

const scopedCompanies = computed(() => {
  const list = stats.value?.companies ?? [];
  return excludeOwnCompany.value ? list.filter((c) => !c.is_own_company) : list;
});

const scopedMessages = computed(() => {
  const list = stats.value?.messages ?? [];
  return excludeOwnCompany.value ? list.filter((m) => !m.is_own_company) : list;
});

// 动态 KPI（随 excludeOwnCompany 开关实时重算）
const computedKpi = computed(() => {
  const summary = stats.value?.summary;
  const viewers = scopedViewers.value;
  const companies = scopedCompanies.value;
  const messages = scopedMessages.value;

  const uniqueViewers = viewers.length;
  const totalEnters = viewers.reduce((sum, v) => sum + v.enter_count, 0);
  const totalWatchSeconds = viewers.reduce((sum, v) => sum + v.total_watch_seconds, 0);
  const avgWatchSeconds = uniqueViewers > 0 ? Math.round(totalWatchSeconds / uniqueViewers) : 0;
  const deepViewers = viewers.filter((v) => v.total_watch_seconds >= 600).length;

  const attendedCustomerCompanies = companies.filter(
    (c) => c.attended && c.company_key !== 'wechat' && c.company_key !== 'unknown',
  ).length;
  const invitedCount = summary?.invited_company_count ?? 0;
  const attendedInvitedCount = companies.filter((c) => c.is_invited && c.attended).length;

  const visibleViewerMsgs = messages.filter((m) => m.status === 'visible').length;
  const hiddenViewerMsgs = messages.filter((m) => m.status === 'shadow_hidden').length;
  const commentedUsers = new Set(messages.map((m) => m.sender_user_id).filter(Boolean)).size;

  return {
    uniqueViewers,
    totalEnters: excludeOwnCompany.value ? totalEnters : Math.max(summary?.total_enter_count ?? 0, totalEnters),
    totalWatchSeconds,
    avgWatchSeconds,
    deepViewers,
    deepViewerRate: formatPercent(deepViewers, uniqueViewers),
    attendedCustomerCompanies,
    invitedCount,
    attendedInvitedCount,
    invitedRate: formatPercent(attendedInvitedCount, invitedCount),
    totalViewerMsgs: messages.length,
    visibleViewerMsgs,
    hiddenViewerMsgs,
    commentedUsers,
    interactionRate: formatPercent(commentedUsers, uniqueViewers),
  };
});

// 观看时长分布 4 档
const durationBuckets = computed(() => {
  const viewers = scopedViewers.value;
  const total = viewers.length;
  const b1 = viewers.filter((v) => v.total_watch_seconds < 60).length;
  const b2 = viewers.filter((v) => v.total_watch_seconds >= 60 && v.total_watch_seconds < 600).length;
  const b3 = viewers.filter((v) => v.total_watch_seconds >= 600 && v.total_watch_seconds < 1800).length;
  const b4 = viewers.filter((v) => v.total_watch_seconds >= 1800).length;
  return [
    { label: '不足 1 分钟', count: b1, pct: total ? Math.round((b1 / total) * 100) : 0, tone: 'muted' },
    { label: '1 – 10 分钟', count: b2, pct: total ? Math.round((b2 / total) * 100) : 0, tone: 'info' },
    { label: '10 – 30 分钟', count: b3, pct: total ? Math.round((b3 / total) * 100) : 0, tone: 'warm' },
    { label: '30 分钟以上', count: b4, pct: total ? Math.round((b4 / total) * 100) : 0, tone: 'accent' },
  ];
});

// 表格筛选结果
const filteredCompanies = computed(() => {
  const kw = searchKeyword.value.trim().toLowerCase();
  return scopedCompanies.value.filter((c) => {
    if (companyAttendanceFilter.value === 'attended' && !c.attended) return false;
    if (companyAttendanceFilter.value === 'absent' && c.attended) return false;
    if (!kw) return true;
    return (
      c.company_name.toLowerCase().includes(kw) ||
      (c.alias_name ?? '').toLowerCase().includes(kw) ||
      (c.company_id ?? '').toLowerCase().includes(kw)
    );
  });
});

const filteredViewers = computed(() => {
  const kw = searchKeyword.value.trim().toLowerCase();
  const list = scopedViewers.value.filter((v) => {
    if (viewerAccountFilter.value !== 'all' && v.account_type !== viewerAccountFilter.value) return false;
    if (!kw) return true;
    return (
      v.display_name.toLowerCase().includes(kw) ||
      v.username.toLowerCase().includes(kw) ||
      (v.company_name || '').toLowerCase().includes(kw) ||
      (v.company_id || '').toLowerCase().includes(kw)
    );
  });
  return [...list].sort((a, b) => {
    if (viewerSortBy.value === 'messages') {
      return b.message_count - a.message_count || b.total_watch_seconds - a.total_watch_seconds;
    }
    if (viewerSortBy.value === 'recent') {
      return b.last_heartbeat_at.localeCompare(a.last_heartbeat_at);
    }
    return b.total_watch_seconds - a.total_watch_seconds || b.last_heartbeat_at.localeCompare(a.last_heartbeat_at);
  });
});

const filteredMessages = computed(() => {
  const kw = searchKeyword.value.trim().toLowerCase();
  return scopedMessages.value.filter((m) => {
    if (messageStatusFilter.value !== 'all' && m.status !== messageStatusFilter.value) return false;
    if (!kw) return true;
    return (
      m.sender_name.toLowerCase().includes(kw) ||
      (m.sender_username ?? '').toLowerCase().includes(kw) ||
      m.company_name.toLowerCase().includes(kw) ||
      m.content.toLowerCase().includes(kw)
    );
  });
});

async function loadRooms() {
  try {
    const data = await apiRequest<{ rooms: AdminLiveRoom[] }>('/live/admin/rooms');
    rooms.value = data.rooms;
    const queryRoomId = typeof route.query.roomId === 'string' ? route.query.roomId : '';
    if (queryRoomId && rooms.value.some((r) => r.id === queryRoomId)) {
      selectedRoomId.value = queryRoomId;
    } else if (!selectedRoomId.value && rooms.value.length) {
      selectedRoomId.value = rooms.value[0]!.id;
    }
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : '加载场次列表失败');
  }
}

async function loadStats(roomId: string) {
  if (!roomId) return;
  const seq = ++statsSeq;
  loading.value = true;
  loadError.value = '';
  try {
    const res = await apiRequest<RoomStatsResponse>(`/live/admin/rooms/${encodeURIComponent(roomId)}/stats`);
    if (seq !== statsSeq) return;
    stats.value = res;
  } catch (err) {
    if (seq !== statsSeq) return;
    stats.value = null;
    const msg = err instanceof ApiError ? err.message : '加载观看统计失败';
    loadError.value = msg;
    toast.error(msg);
  } finally {
    if (seq === statsSeq) loading.value = false;
  }
}

function buildExportFileBase(): string {
  const s = stats.value?.summary;
  if (!s) return 'live-report';
  const cleanTitle = s.title.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 24);
  const scopeTag = excludeOwnCompany.value ? '-仅客户' : '';
  return `直播复盘-${s.room_code}-${cleanTitle}${scopeTag}`;
}

function exportFullExcel() {
  if (!stats.value) return;
  const s = stats.value.summary;
  const kpi = computedKpi.value;

  const summarySheet: XlsxSheetInput = {
    name: '场次复盘概览',
    headers: ['统计指标', '数值', '说明'],
    rows: [
      ['直播主题', s.title, `房间号 ${s.room_code}`],
      ['主讲人', s.speaker_name || '--', ''],
      ['直播形式', s.stream_mode === 'rtmp' ? '共享屏幕实时直播' : '录播模拟直播', roomStatusLabel(s.status)],
      ['观看权限范围', visibilityLabel(s.visibility_mode), excludeOwnCompany.value ? '当前报表已排除本公司内部账号' : '包含全部观看账号'],
      ['计划开播时间', formatDateTime(s.scheduled_start_at), ''],
      ['实际开播时间', s.actual_started_at ? formatDateTime(s.actual_started_at) : '--', ''],
      ['结束时间', s.ended_at ? formatDateTime(s.ended_at) : '--', s.duration_seconds > 0 ? `直播时长 ${formatDurationClock(s.duration_seconds)}` : ''],
      ['独立观众数 (UV)', kpi.uniqueViewers, '去重后的真实观看人数'],
      ['累计观看人次 (PV)', kpi.totalEnters, '观众累计进入次数'],
      ['峰值真实在线', s.peak_real_online, `当前在线 ${s.real_online_now} 人`],
      ['参会客户企业数', kpi.attendedCustomerCompanies, kpi.invitedCount > 0 ? `受邀 ${kpi.invitedCount} 家，到会 ${kpi.attendedInvitedCount} 家（到会率 ${kpi.invitedRate}）` : '不含微信未绑定企业'],
      ['人均观看时长', formatWatchMinutes(kpi.avgWatchSeconds), `全员累计 ${formatDurationClock(kpi.totalWatchSeconds)}`],
      ['深度观看人数 (≥10分钟)', kpi.deepViewers, `占独立观众 ${kpi.deepViewerRate}`],
      ['真实点赞数', s.real_like_count, '不含展示基数与倍率'],
      ['真实观众评论数', kpi.totalViewerMsgs, `发言观众 ${kpi.commentedUsers} 人（互动率 ${kpi.interactionRate}），其中屏蔽 ${kpi.hiddenViewerMsgs} 条`],
    ],
  };

  const companiesSheet: XlsxSheetInput = {
    name: '企业参会汇总',
    headers: [
      '企业名称',
      '企业简称',
      '企业ID',
      '企业属性',
      '到会状态',
      '参会人数(UV)',
      '进入人次(PV)',
      '累计观看时长',
      '累计观看(秒)',
      '人均观看时长',
      '最长观看时长',
      '真实评论数',
      '首次进入时间',
      '最后活跃时间',
    ],
    rows: scopedCompanies.value.map((c) => [
      c.company_name,
      c.alias_name || '',
      c.company_id || '',
      c.is_own_company ? '本公司' : c.is_invited ? '受邀客户企业' : c.company_key === 'wechat' ? '外部微信观众' : '系统客户企业',
      c.attended ? '已到会' : '未到会',
      c.viewer_count,
      c.total_enter_count,
      formatWatchMinutes(c.total_watch_seconds),
      c.total_watch_seconds,
      formatWatchMinutes(c.avg_watch_seconds),
      formatWatchMinutes(c.max_watch_seconds),
      c.message_count,
      c.first_entered_at ? formatDateTime(c.first_entered_at) : '--',
      c.last_heartbeat_at ? formatDateTime(c.last_heartbeat_at) : '--',
    ]),
  };

  const viewersSheet: XlsxSheetInput = {
    name: '观众观看明细',
    headers: [
      '姓名',
      '账号',
      '所属企业',
      '企业ID',
      '账号类型',
      '是否本公司',
      '进入次数',
      '累计观看时长',
      '累计观看(秒)',
      '真实评论数',
      '首次进入时间',
      '最后活跃时间',
    ],
    rows: scopedViewers.value.map((v) => [
      v.display_name,
      v.username,
      v.company_name || (v.account_type === 'wechat' ? '微信外部观众' : ''),
      v.company_id || '',
      accountTypeLabel(v.account_type),
      v.is_own_company ? '是' : '否',
      v.enter_count,
      formatWatchMinutes(v.total_watch_seconds),
      v.total_watch_seconds,
      v.message_count,
      formatDateTime(v.first_entered_at),
      formatDateTime(v.last_heartbeat_at),
    ]),
  };

  const messagesSheet: XlsxSheetInput = {
    name: '真实互动记录',
    headers: [
      '发言时间',
      '观众姓名',
      '账号',
      '所属企业',
      '账号类型',
      '评论内容',
      '审核状态',
      '拦截来源',
      '拦截原因',
    ],
    rows: scopedMessages.value.map((m) => [
      formatDateTime(m.created_at),
      m.sender_name,
      m.sender_username || '',
      m.company_name || '',
      accountTypeLabel(m.account_type),
      m.content,
      m.status === 'shadow_hidden' ? '已屏蔽(仅自见)' : '正常展示',
      m.moderation_source === 'ai' ? 'AI 审核' : m.moderation_source === 'keyword' ? '敏感词' : '',
      m.moderation_reason || '',
    ]),
  };

  downloadXlsx(buildExportFileBase(), [summarySheet, companiesSheet, viewersSheet, messagesSheet]);
  toast.success('已导出完整会后复盘 Excel（4 个工作表）');
}

function exportCurrentTabCsv() {
  if (!stats.value) return;
  const base = buildExportFileBase();
  if (activeTab.value === 'companies') {
    downloadCsv(
      `${base}-企业参会汇总.csv`,
      ['企业名称', '企业简称', '企业ID', '到会状态', '参会人数', '进入人次', '累计观看时长(秒)', '人均观看时长(秒)', '真实评论数', '首次进入', '最后活跃'],
      filteredCompanies.value.map((c) => [
        c.company_name,
        c.alias_name || '',
        c.company_id || '',
        c.attended ? '已到会' : '未到会',
        c.viewer_count,
        c.total_enter_count,
        c.total_watch_seconds,
        c.avg_watch_seconds,
        c.message_count,
        c.first_entered_at ? formatDateTime(c.first_entered_at) : '',
        c.last_heartbeat_at ? formatDateTime(c.last_heartbeat_at) : '',
      ]),
    );
    return;
  }
  if (activeTab.value === 'messages') {
    downloadCsv(
      `${base}-真实互动记录.csv`,
      ['发言时间', '观众姓名', '账号', '所属企业', '评论内容', '审核状态', '拦截来源', '拦截原因'],
      filteredMessages.value.map((m) => [
        formatDateTime(m.created_at),
        m.sender_name,
        m.sender_username || '',
        m.company_name || '',
        m.content,
        m.status === 'shadow_hidden' ? '已屏蔽' : '正常',
        m.moderation_source === 'ai' ? 'AI 审核' : m.moderation_source === 'keyword' ? '敏感词' : '',
        m.moderation_reason || '',
      ]),
    );
    return;
  }
  downloadCsv(
    `${base}-观众观看明细.csv`,
    ['账号', '姓名', '所属企业', '账号类型', '进入次数', '累计观看时长(秒)', '真实评论数', '首次进入', '最后活跃'],
    filteredViewers.value.map((v) => [
      v.username,
      v.display_name,
      v.company_name || v.company_id || '',
      accountTypeLabel(v.account_type),
      v.enter_count,
      v.total_watch_seconds,
      v.message_count,
      formatDateTime(v.first_entered_at),
      formatDateTime(v.last_heartbeat_at),
    ]),
  );
}

watch(selectedRoomId, (id) => {
  if (!id) return;
  if (route.query.roomId !== id) {
    void router.replace({ path: '/admin/stats', query: { roomId: id } });
  }
  void loadStats(id);
});

watch(
  () => route.query.roomId,
  (nextRoomId) => {
    if (typeof nextRoomId === 'string' && nextRoomId && nextRoomId !== selectedRoomId.value) {
      if (rooms.value.some((r) => r.id === nextRoomId)) {
        selectedRoomId.value = nextRoomId;
      }
    }
  },
);

onMounted(async () => {
  await loadRooms();
});
</script>

<template>
  <div class="tm-page">
    <div class="page-head">
      <div>
        <h1>会后数据统计与复盘</h1>
        <p class="page-sub">真实观看、客户企业参会、时长留存与互动明细，不受展示基数与暖场脚本影响</p>
      </div>
      <div class="stats-toolbar">
        <DarkSelect
          v-model="selectedRoomId"
          :options="roomOptions"
          placeholder="选择直播场次"
          class="stats-room-select"
        />
        <button class="btn" :disabled="!selectedRoomId || loading" @click="loadStats(selectedRoomId)">刷新</button>
        <button class="btn" :disabled="!stats" @click="exportCurrentTabCsv">导出当前表 CSV</button>
        <button class="btn btn-primary" :disabled="!stats" @click="exportFullExcel">导出完整 Excel</button>
      </div>
    </div>

    <div v-if="loading" class="card empty-box">加载复盘数据中...</div>

    <div v-else-if="!stats" class="card empty-box">
      {{ loadError || (rooms.length ? '请选择直播场次查看复盘数据' : '暂无可统计的直播场次') }}
    </div>

    <template v-else>
      <!-- 场次上下文信息条 + 排除本公司开关 -->
      <div class="card room-meta-bar">
        <div class="room-meta-left">
          <div class="room-meta-title-row">
            <span class="room-meta-title">{{ stats.summary.title }}</span>
            <span class="meta-pill">{{ roomStatusLabel(stats.summary.status) }}</span>
            <span class="meta-pill">{{ stats.summary.stream_mode === 'rtmp' ? '共享屏幕' : '录播模拟' }}</span>
            <span class="meta-pill">{{ visibilityLabel(stats.summary.visibility_mode) }}</span>
          </div>
          <div class="room-meta-sub">
            <span>房号 {{ stats.summary.room_code }}</span>
            <span>· 主讲 {{ stats.summary.speaker_name || '--' }}</span>
            <span>· 开播 {{ formatDateTime(stats.summary.actual_started_at || stats.summary.scheduled_start_at) }}</span>
            <span v-if="stats.summary.ended_at">· 结束 {{ formatDateTime(stats.summary.ended_at) }}</span>
            <span v-if="stats.summary.duration_seconds > 0">· 时长 {{ formatDurationClock(stats.summary.duration_seconds) }}</span>
          </div>
        </div>
        <label class="own-filter-toggle">
          <input v-model="excludeOwnCompany" type="checkbox" />
          <span>排除本公司内部账号</span>
          <span v-if="ownViewerCount > 0" class="own-filter-count">({{ ownViewerCount }} 人)</span>
        </label>
      </div>

      <!-- 核心 KPI 卡片 -->
      <div class="kpi-grid">
        <div class="card kpi-card">
          <div class="kpi-label">独立观众数 (UV)</div>
          <div class="kpi-val tabular-nums">{{ computedKpi.uniqueViewers }}</div>
          <div class="kpi-sub tabular-nums">累计进入 {{ computedKpi.totalEnters }} 人次 (PV)</div>
        </div>

        <div class="card kpi-card">
          <div class="kpi-label">参会客户企业</div>
          <div class="kpi-val tabular-nums">
            <template v-if="computedKpi.invitedCount > 0">
              {{ computedKpi.attendedInvitedCount }}
              <span class="kpi-val-dim">/ {{ computedKpi.invitedCount }}</span>
            </template>
            <template v-else>{{ computedKpi.attendedCustomerCompanies }}</template>
          </div>
          <div class="kpi-sub tabular-nums">
            <template v-if="computedKpi.invitedCount > 0">
              受邀企业到会率 {{ computedKpi.invitedRate }}
            </template>
            <template v-else>已去重系统企业数</template>
          </div>
        </div>

        <div class="card kpi-card">
          <div class="kpi-label">峰值真实在线</div>
          <div class="kpi-val tabular-nums">{{ stats.summary.peak_real_online }}</div>
          <div class="kpi-sub tabular-nums">当前实时在线 {{ stats.summary.real_online_now }} 人</div>
        </div>

        <div class="card kpi-card">
          <div class="kpi-label">人均观看时长</div>
          <div class="kpi-val tabular-nums">{{ formatWatchMinutes(computedKpi.avgWatchSeconds) }}</div>
          <div class="kpi-sub tabular-nums">全员累计 {{ formatDurationClock(computedKpi.totalWatchSeconds) }}</div>
        </div>

        <div class="card kpi-card">
          <div class="kpi-label">深度观看 (≥10分钟)</div>
          <div class="kpi-val tabular-nums">{{ computedKpi.deepViewers }}</div>
          <div class="kpi-sub tabular-nums">占独立观众 {{ computedKpi.deepViewerRate }}</div>
        </div>

        <div class="card kpi-card">
          <div class="kpi-label">真实观众互动</div>
          <div class="kpi-val tabular-nums">
            {{ computedKpi.totalViewerMsgs }}
            <span v-if="computedKpi.hiddenViewerMsgs > 0" class="kpi-danger-tag">
              ({{ computedKpi.hiddenViewerMsgs }}屏蔽)
            </span>
          </div>
          <div class="kpi-sub tabular-nums">
            {{ computedKpi.commentedUsers }} 人发言 ({{ computedKpi.interactionRate }}) · 点赞 {{ stats.summary.real_like_count }}
          </div>
        </div>
      </div>

      <!-- 观看时长分布概览 -->
      <div class="card dist-card">
        <div class="dist-head">
          <span class="dist-title">观众观看时长分布</span>
          <span class="dist-hint">快速识别高意向深度观看客户</span>
        </div>
        <div class="dist-grid">
          <div v-for="bucket in durationBuckets" :key="bucket.label" class="dist-item">
            <div class="dist-row-top">
              <span class="dist-label">{{ bucket.label }}</span>
              <span class="dist-num tabular-nums">{{ bucket.count }} 人 ({{ bucket.pct }}%)</span>
            </div>
            <div class="dist-track">
              <div class="dist-fill" :class="`tone-${bucket.tone}`" :style="{ width: `${bucket.pct}%` }" />
            </div>
          </div>
        </div>
      </div>

      <!-- 三视角明细表 -->
      <div class="card detail-card">
        <div class="detail-header">
          <div class="tab-bar">
            <button
              type="button"
              class="tab-btn"
              :class="{ active: activeTab === 'companies' }"
              @click="activeTab = 'companies'"
            >
              企业参会汇总
              <span class="tab-badge tabular-nums">{{ scopedCompanies.length }}</span>
            </button>
            <button
              type="button"
              class="tab-btn"
              :class="{ active: activeTab === 'viewers' }"
              @click="activeTab = 'viewers'"
            >
              观众观看明细
              <span class="tab-badge tabular-nums">{{ scopedViewers.length }}</span>
            </button>
            <button
              type="button"
              class="tab-btn"
              :class="{ active: activeTab === 'messages' }"
              @click="activeTab = 'messages'"
            >
              真实互动记录
              <span class="tab-badge tabular-nums">{{ scopedMessages.length }}</span>
            </button>
          </div>

          <div class="detail-filters">
            <input
              v-model="searchKeyword"
              type="text"
              class="input filter-search"
              placeholder="搜索企业、姓名、账号或评论..."
            />

            <select
              v-if="activeTab === 'companies' && stats.summary.visibility_mode === 'companies'"
              v-model="companyAttendanceFilter"
              class="input filter-select"
            >
              <option value="all">全部状态</option>
              <option value="attended">仅已到会</option>
              <option value="absent">仅未到会</option>
            </select>

            <template v-if="activeTab === 'viewers'">
              <select v-model="viewerAccountFilter" class="input filter-select">
                <option value="all">全部账号类型</option>
                <option value="main">主账号</option>
                <option value="sub">子账号</option>
                <option value="trial">体验号</option>
                <option value="demo">演示号</option>
                <option value="wechat">微信观众</option>
              </select>
              <select v-model="viewerSortBy" class="input filter-select">
                <option value="watch">按观看时长排序</option>
                <option value="messages">按评论条数排序</option>
                <option value="recent">按最后活跃排序</option>
              </select>
            </template>

            <select
              v-if="activeTab === 'messages'"
              v-model="messageStatusFilter"
              class="input filter-select"
            >
              <option value="all">全部评论状态</option>
              <option value="visible">仅正常展示</option>
              <option value="shadow_hidden">仅已屏蔽</option>
            </select>
          </div>
        </div>

        <!-- Tab 1: 企业参会汇总 -->
        <div v-if="activeTab === 'companies'" class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>客户企业</th>
                <th>到会状态</th>
                <th>参会人数</th>
                <th>进入人次</th>
                <th>累计观看时长</th>
                <th>人均观看</th>
                <th>真实评论</th>
                <th>首次进入 / 最后活跃</th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="!filteredCompanies.length">
                <td colspan="8" class="empty-cell">暂无匹配的企业参会记录</td>
              </tr>
              <tr v-for="c in filteredCompanies" :key="c.company_key">
                <td>
                  <div class="cell-primary">
                    <span>{{ c.company_name }}</span>
                    <span v-if="c.alias_name" class="alias-tag">{{ c.alias_name }}</span>
                    <span v-if="c.is_own_company" class="role-tag is-own">本公司</span>
                    <span v-else-if="c.is_invited" class="role-tag is-invited">受邀</span>
                  </div>
                  <div v-if="c.company_id" class="cell-sub">ID #{{ c.company_id }}</div>
                </td>
                <td>
                  <span class="status-pill" :class="c.attended ? 'is-ok' : 'is-absent'">
                    {{ c.attended ? '已到会' : '未到会' }}
                  </span>
                </td>
                <td class="tabular-nums">{{ c.viewer_count }}</td>
                <td class="tabular-nums">{{ c.total_enter_count }}</td>
                <td class="tabular-nums cell-accent">
                  {{ c.attended ? formatWatchMinutes(c.total_watch_seconds) : '--' }}
                </td>
                <td class="tabular-nums">
                  {{ c.attended ? formatWatchMinutes(c.avg_watch_seconds) : '--' }}
                </td>
                <td class="tabular-nums">{{ c.message_count }}</td>
                <td class="tabular-nums cell-time">
                  <template v-if="c.first_entered_at">
                    <div>{{ formatDateTime(c.first_entered_at) }}</div>
                    <div class="cell-sub">{{ c.last_heartbeat_at ? formatDateTime(c.last_heartbeat_at) : '--' }}</div>
                  </template>
                  <template v-else>--</template>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <!-- Tab 2: 观众观看明细 -->
        <div v-else-if="activeTab === 'viewers'" class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>姓名 / 账号</th>
                <th>所属客户企业</th>
                <th>账号类型</th>
                <th>进入次数</th>
                <th>累计观看时长</th>
                <th>真实评论</th>
                <th>首次进入</th>
                <th>最后活跃</th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="!filteredViewers.length">
                <td colspan="8" class="empty-cell">暂无匹配的观众观看记录</td>
              </tr>
              <tr v-for="v in filteredViewers" :key="v.viewer_user_id">
                <td>
                  <div class="cell-primary">
                    <span>{{ v.display_name }}</span>
                    <span v-if="v.is_own_company" class="role-tag is-own">本公司</span>
                  </div>
                  <div class="cell-sub">{{ v.username }}</div>
                </td>
                <td>{{ v.company_name || (v.account_type === 'wechat' ? '微信外部观众' : v.company_id ? `企业 ${v.company_id}` : '--') }}</td>
                <td>{{ accountTypeLabel(v.account_type) }}</td>
                <td class="tabular-nums">{{ v.enter_count }}</td>
                <td class="tabular-nums cell-accent">
                  {{ formatWatchMinutes(v.total_watch_seconds) }}
                </td>
                <td class="tabular-nums">{{ v.message_count }}</td>
                <td class="tabular-nums">{{ formatDateTime(v.first_entered_at) }}</td>
                <td class="tabular-nums">{{ formatDateTime(v.last_heartbeat_at) }}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <!-- Tab 3: 真实互动记录 -->
        <div v-else class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>发言时间</th>
                <th>发言人 / 账号</th>
                <th>所属企业</th>
                <th>评论内容</th>
                <th>审核状态</th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="!filteredMessages.length">
                <td colspan="5" class="empty-cell">暂无匹配的真实观众评论记录</td>
              </tr>
              <tr v-for="m in filteredMessages" :key="m.id">
                <td class="tabular-nums cell-nowrap">{{ formatDateTime(m.created_at) }}</td>
                <td>
                  <div class="cell-primary">
                    <span>{{ m.sender_name }}</span>
                    <span v-if="m.is_own_company" class="role-tag is-own">本公司</span>
                  </div>
                  <div v-if="m.sender_username" class="cell-sub">{{ m.sender_username }}</div>
                </td>
                <td>{{ m.company_name || '--' }}</td>
                <td class="msg-content-cell">{{ m.content }}</td>
                <td>
                  <span class="status-pill" :class="m.status === 'shadow_hidden' ? 'is-danger' : 'is-ok'">
                    {{ m.status === 'shadow_hidden' ? '已屏蔽' : '正常' }}
                  </span>
                  <div v-if="m.moderation_reason" class="cell-sub">
                    {{ m.moderation_source === 'ai' ? 'AI' : '敏感词' }}：{{ m.moderation_reason }}
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.tm-page {
  max-width: 1220px;
  margin: 0 auto;
}
.page-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
  margin-bottom: 18px;
}
.page-head h1 {
  margin: 0 0 4px;
  font-size: 22px;
  font-weight: 700;
}
.page-sub {
  margin: 0;
  color: var(--text-muted);
  font-size: 14px;
}
.stats-toolbar {
  display: flex;
  gap: 10px;
  align-items: center;
  flex-wrap: wrap;
  min-width: 0;
  max-width: 100%;
}
.stats-room-select {
  width: 340px;
  max-width: 100%;
}
.room-meta-bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
  padding: 14px 18px;
  margin-bottom: 16px;
}
.room-meta-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 4px;
}
.room-meta-title {
  font-size: 16px;
  font-weight: 700;
}
.meta-pill {
  font-size: 12px;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  color: var(--text-secondary);
}
.room-meta-sub {
  font-size: 13px;
  color: var(--text-muted);
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.own-filter-toggle {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  color: var(--text-primary);
  cursor: pointer;
  user-select: none;
  padding: 6px 12px;
  border-radius: 8px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
}
.own-filter-toggle input {
  width: 15px;
  height: 15px;
  accent-color: var(--accent-solid);
}
.own-filter-count {
  font-size: 12px;
  color: var(--text-muted);
}
.kpi-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(185px, 1fr));
  gap: 14px;
  margin-bottom: 16px;
}
.kpi-card {
  padding: 16px;
}
.kpi-label {
  font-size: 13px;
  color: var(--text-secondary);
  margin-bottom: 6px;
}
.kpi-val {
  font-size: 24px;
  font-weight: 700;
  line-height: 1.2;
}
.kpi-val-dim {
  font-size: 15px;
  font-weight: 500;
  color: var(--text-muted);
}
.kpi-danger-tag {
  font-size: 12px;
  font-weight: 600;
  color: var(--danger-text);
  margin-left: 4px;
}
.kpi-sub {
  margin-top: 6px;
  font-size: 12px;
  color: var(--text-muted);
}
.dist-card {
  padding: 16px 18px;
  margin-bottom: 16px;
}
.dist-head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 12px;
  margin-bottom: 12px;
}
.dist-title {
  font-size: 15px;
  font-weight: 600;
}
.dist-hint {
  font-size: 12px;
  color: var(--text-muted);
}
.dist-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 14px;
}
.dist-row-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 13px;
  margin-bottom: 6px;
}
.dist-label {
  color: var(--text-secondary);
}
.dist-num {
  font-weight: 600;
  color: var(--text-primary);
}
.dist-track {
  height: 8px;
  border-radius: 999px;
  background: var(--bg-elevated);
  overflow: hidden;
}
.dist-fill {
  height: 100%;
  border-radius: 999px;
  transition: width 0.25s ease;
}
.dist-fill.tone-muted {
  background: var(--text-muted);
  opacity: 0.45;
}
.dist-fill.tone-info {
  background: #3b82f6;
}
.dist-fill.tone-warm {
  background: #f59e0b;
}
.dist-fill.tone-accent {
  background: #10b981;
}
.detail-card {
  overflow: hidden;
}
.detail-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  padding: 12px 16px;
  border-bottom: 1px solid var(--border-subtle);
}
.tab-bar {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.tab-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 8px 14px;
  border-radius: 8px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-secondary);
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.15s ease;
}
.tab-btn:hover {
  background: var(--bg-elevated);
  color: var(--text-primary);
}
.tab-btn.active {
  background: var(--accent-soft, rgba(255, 106, 0, 0.12));
  color: var(--accent-text);
  border-color: var(--accent-border, rgba(255, 106, 0, 0.3));
}
.tab-badge {
  font-size: 12px;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--bg-elevated);
  color: var(--text-secondary);
}
.tab-btn.active .tab-badge {
  background: var(--accent-solid);
  color: #fff;
}
.detail-filters {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
}
.filter-search {
  width: 230px;
  max-width: 100%;
}
.filter-select {
  width: auto;
  min-width: 130px;
}
.table-wrap {
  overflow-x: auto;
}
.empty-cell {
  text-align: center;
  padding: 36px;
  color: var(--text-muted);
}
.cell-primary {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-weight: 600;
}
.cell-sub {
  font-size: 12px;
  color: var(--text-muted);
  margin-top: 2px;
}
.cell-accent {
  font-weight: 600;
  color: var(--accent-text);
}
.cell-nowrap {
  white-space: nowrap;
}
.cell-time {
  font-size: 13px;
}
.msg-content-cell {
  max-width: 420px;
  word-break: break-word;
  line-height: 1.5;
}
.alias-tag {
  font-size: 12px;
  font-weight: 500;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--bg-elevated);
  color: var(--text-secondary);
}
.role-tag {
  font-size: 11px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 4px;
}
.role-tag.is-own {
  background: rgba(99, 102, 241, 0.14);
  color: #6366f1;
}
.role-tag.is-invited {
  background: rgba(16, 185, 129, 0.14);
  color: #10b981;
}
.status-pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}
.status-pill.is-ok {
  background: rgba(16, 185, 129, 0.14);
  color: #10b981;
}
.status-pill.is-absent {
  background: rgba(245, 158, 11, 0.14);
  color: #d97706;
}
.status-pill.is-danger {
  background: rgba(239, 68, 68, 0.14);
  color: var(--danger-text);
}
.empty-box {
  padding: 40px;
  text-align: center;
  color: var(--text-muted);
}

@media (max-width: 900px) {
  .dist-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (max-width: 600px) {
  .dist-grid {
    grid-template-columns: 1fr;
  }
  .filter-search {
    width: 100%;
  }
}
</style>
