<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { onBeforeRouteLeave, useRouter } from 'vue-router';

import {
  ApiError,
  apiRequest,
  formatDateTime,
  formatDuration,
} from '../api/client';
import BrandLogo from '../components/BrandLogo.vue';
import ThemeToggleBtn from '../components/ThemeToggleBtn.vue';
import ViewerShareModal from '../components/ViewerShareModal.vue';
import { clearLobbyCache, lobbyCache } from '../composables/useLobbyState';
import { useSiteBrand } from '../composables/useSiteBrand';
import { useToast } from '../composables/useToast';
import type { LiveColumnItem, LiveRoomSummary, LobbyAdminEntry, ViewerProfile } from '../types';
import { resolveRoomStatusDisplay } from '../utils/roomStatus';

const router = useRouter();
const toast = useToast();
const { siteBrand, applySiteBrand } = useSiteBrand();

const loading = ref(!lobbyCache.hasData);
const viewer = ref<ViewerProfile | null>(lobbyCache.viewer);
const adminEntry = ref<LobbyAdminEntry | null>(lobbyCache.adminEntry);
const liveRooms = ref<LiveRoomSummary[]>(lobbyCache.liveRooms);
const upcomingRooms = ref<LiveRoomSummary[]>(lobbyCache.upcomingRooms);
const replayRooms = ref<LiveRoomSummary[]>(lobbyCache.replayRooms);
const columns = ref<LiveColumnItem[]>(lobbyCache.columns);

const activeTab = ref<'all' | 'live' | 'upcoming' | 'columns' | 'replays' | 'ended'>(lobbyCache.activeTab);
const keyword = ref(lobbyCache.keyword);
const openMenuRoomId = ref<string | null>(null);
const shareModalRoom = ref<LiveRoomSummary | null>(null);
let loggingOut = false;
let lobbyLoadSeq = 0;

function toggleCardMenu(roomId: string) {
  openMenuRoomId.value = openMenuRoomId.value === roomId ? null : roomId;
}

function openShareModal(room: LiveRoomSummary) {
  openMenuRoomId.value = null;
  shareModalRoom.value = room;
}

function onWindowClick(ev: MouseEvent) {
  const target = ev.target as HTMLElement | null;
  if (openMenuRoomId.value && !target?.closest('.card-more-wrap')) {
    openMenuRoomId.value = null;
  }
}

function onWindowKeyDown(ev: KeyboardEvent) {
  if (ev.key === 'Escape' && openMenuRoomId.value) {
    openMenuRoomId.value = null;
  }
}

function filterRooms(list: LiveRoomSummary[]): LiveRoomSummary[] {
  const q = keyword.value.trim().toLowerCase();
  if (!q) return list;
  return list.filter(
    (r) =>
      r.title.toLowerCase().includes(q) ||
      r.speaker_name.toLowerCase().includes(q) ||
      r.room_code.toLowerCase().includes(q) ||
      r.description.toLowerCase().includes(q),
  );
}

const replayableRooms = computed(() => replayRooms.value.filter((r) => r.effective_status === 'replay'));
const endedRooms = computed(() => replayRooms.value.filter((r) => r.effective_status !== 'replay'));

const filteredLive = computed(() => filterRooms(liveRooms.value));
const filteredUpcoming = computed(() => filterRooms(upcomingRooms.value));
const filteredReplays = computed(() => filterRooms(replayableRooms.value));
const filteredEnded = computed(() => filterRooms(endedRooms.value));
const filteredColumns = computed(() => {
  const q = keyword.value.trim().toLowerCase();
  if (!q) return columns.value;
  return columns.value.filter(
    (c) => c.title.toLowerCase().includes(q) || c.description.toLowerCase().includes(q),
  );
});

const featuredRoom = computed<LiveRoomSummary | null>(() => {
  return liveRooms.value[0] ?? upcomingRooms.value[0] ?? replayableRooms.value[0] ?? endedRooms.value[0] ?? null;
});

const hasVisibleContent = computed(() => {
  if (activeTab.value === 'live') return filteredLive.value.length > 0;
  if (activeTab.value === 'upcoming') return filteredUpcoming.value.length > 0;
  if (activeTab.value === 'columns') return filteredColumns.value.length > 0;
  if (activeTab.value === 'replays') return filteredReplays.value.length > 0;
  if (activeTab.value === 'ended') return filteredEnded.value.length > 0;
  return (
    filteredLive.value.length > 0 ||
    filteredUpcoming.value.length > 0 ||
    filteredColumns.value.length > 0 ||
    filteredReplays.value.length > 0 ||
    filteredEnded.value.length > 0
  );
});

async function loadLobby(silent = false) {
  const seq = ++lobbyLoadSeq;
  if (!silent) loading.value = true;
  try {
    const data = await apiRequest<{
      site: { site_name: string; site_subtitle: string; logo_url: string | null };
      viewer: ViewerProfile;
      admin_entry?: LobbyAdminEntry | null;
      live: LiveRoomSummary[];
      upcoming: LiveRoomSummary[];
      replays: LiveRoomSummary[];
      columns: LiveColumnItem[];
    }>('/live/lobby');
    if (loggingOut || seq !== lobbyLoadSeq) return;
    applySiteBrand(data.site);
    viewer.value = data.viewer;
    adminEntry.value = data.admin_entry ?? null;
    liveRooms.value = data.live;
    upcomingRooms.value = data.upcoming;
    replayRooms.value = data.replays;
    columns.value = data.columns;

    lobbyCache.viewer = data.viewer;
    lobbyCache.adminEntry = data.admin_entry ?? null;
    lobbyCache.liveRooms = data.live;
    lobbyCache.upcomingRooms = data.upcoming;
    lobbyCache.replayRooms = data.replays;
    lobbyCache.columns = data.columns;
    lobbyCache.hasData = true;
  } catch (err) {
    if (loggingOut || seq !== lobbyLoadSeq) return;
    if (err instanceof ApiError && err.status === 401) {
      loggingOut = true;
      clearLobbyCache();
      await router.replace({
        path: '/login',
        query: {
          redirect: '/',
          ...(err.code === 'LIVE_SESSION_KICKED' ? { kicked: '1' } : {}),
        },
      });
      return;
    }
    if (!silent) toast.error(err instanceof ApiError ? err.message : '加载大厅失败');
  } finally {
    if (!silent && seq === lobbyLoadSeq) loading.value = false;
  }
}

function saveLobbyViewState() {
  if (loggingOut) return;
  lobbyCache.scrollY = window.scrollY || document.documentElement.scrollTop || 0;
  lobbyCache.activeTab = activeTab.value;
  lobbyCache.keyword = keyword.value;
}

function restoreLobbyScroll() {
  if (lobbyCache.scrollY <= 0) return;
  const targetY = lobbyCache.scrollY;
  void nextTick(() => {
    window.scrollTo({ top: targetY, behavior: 'instant' as ScrollBehavior });
    requestAnimationFrame(() => {
      window.scrollTo({ top: targetY, behavior: 'instant' as ScrollBehavior });
    });
  });
}

function onWindowScroll() {
  lobbyCache.scrollY = window.scrollY || document.documentElement.scrollTop || 0;
}

onBeforeRouteLeave(() => {
  saveLobbyViewState();
});

async function logout() {
  loggingOut = true;
  lobbyLoadSeq += 1;
  clearLobbyCache();
  await apiRequest('/live/auth/logout', { method: 'POST' }).catch(() => {});
  await router.replace('/login');
}

onMounted(() => {
  window.addEventListener('scroll', onWindowScroll, { passive: true });
  window.addEventListener('mousedown', onWindowClick);
  window.addEventListener('keydown', onWindowKeyDown);
  if (lobbyCache.hasData) {
    restoreLobbyScroll();
    // 后台静默刷新最新直播状态与在线人数，不重置当前位置与筛选条件
    void loadLobby(true);
  } else {
    void loadLobby(false).then(() => {
      restoreLobbyScroll();
    });
  }
});

onBeforeUnmount(() => {
  saveLobbyViewState();
  window.removeEventListener('scroll', onWindowScroll);
  window.removeEventListener('mousedown', onWindowClick);
  window.removeEventListener('keydown', onWindowKeyDown);
});
</script>

<template>
  <div class="lobby-page">
    <header class="topbar">
      <div class="topbar-inner">
        <router-link to="/" class="brand-link">
          <BrandLogo
            :name="siteBrand.site_name"
            :logo-url="siteBrand.logo_url"
            :subtitle="siteBrand.site_subtitle"
          />
        </router-link>

        <div class="search-wrap">
          <input
            v-model="keyword"
            class="input search-input"
            placeholder="搜索直播主题、主讲人或房间号..."
          />
        </div>

        <div class="topbar-right">
          <div v-if="viewer" class="viewer-pill">
            <img
              v-if="viewer.avatar_url"
              :src="viewer.avatar_url"
              :alt="viewer.display_name"
              class="viewer-avatar"
              style="object-fit: cover;"
            />
            <span v-else class="viewer-avatar">{{ viewer.display_name.slice(0, 1) }}</span>
            <div class="viewer-meta">
              <div class="viewer-name">{{ viewer.display_name }}</div>
              <div v-if="viewer.company_name" class="viewer-company">{{ viewer.company_name }}</div>
            </div>
          </div>
          <ThemeToggleBtn />
          <router-link v-if="adminEntry && viewer?.account_type !== 'wechat'" :to="adminEntry.path" class="btn btn-sm">{{ adminEntry.label }}</router-link>
          <button v-if="viewer?.account_type !== 'wechat'" class="btn btn-ghost btn-sm" @click="logout">退出</button>
        </div>
      </div>
    </header>

    <main class="lobby-main">
      <!-- 顶部主推焦点横幅 -->
      <section v-if="featuredRoom && !keyword.trim()" class="hero-card">
        <div
          class="hero-backdrop"
          :style="featuredRoom.cover_url ? { backgroundImage: `url(${featuredRoom.cover_url})` } : undefined"
        />
        <div class="hero-content">
          <div class="hero-badges">
            <span class="pill" :class="resolveRoomStatusDisplay(featuredRoom).pillClass">
              <span v-if="resolveRoomStatusDisplay(featuredRoom).showLiveDot" class="live-dot" />
              {{ resolveRoomStatusDisplay(featuredRoom).label }}
            </span>
            <span v-if="resolveRoomStatusDisplay(featuredRoom).showReplayBadge" class="pill pill-replay">
              可回放
            </span>
            <span class="hero-chip tabular-nums">房间号 {{ featuredRoom.room_code }}</span>
            <span
              v-if="featuredRoom.effective_status === 'live' && featuredRoom.display_online_count !== null"
              class="hero-chip tabular-nums"
            >
              {{ featuredRoom.display_online_count }} 人在线
            </span>
          </div>

          <h1 class="hero-title">{{ featuredRoom.title }}</h1>
          <p class="hero-desc">{{ featuredRoom.description || '企业高清线上直播专场，点击立即进入观看与实时互动。' }}</p>

          <div class="hero-meta-row">
            <span v-if="featuredRoom.speaker_name">主讲：{{ featuredRoom.speaker_name }}</span>
            <span>时间：{{ formatDateTime(featuredRoom.scheduled_start_at) }}</span>
          </div>

          <div class="hero-actions">
            <router-link :to="`/room/${featuredRoom.room_code}`" class="btn btn-primary hero-cta">
              {{
                featuredRoom.effective_status === 'live'
                  ? '立即进入直播间'
                  : featuredRoom.effective_status === 'preview'
                    ? '进入预告页'
                    : featuredRoom.effective_status === 'replay'
                      ? '观看回放'
                      : '查看场次详情'
              }}
            </router-link>
            <button type="button" class="btn" @click="openShareModal(featuredRoom)">分享直播间</button>
          </div>
        </div>
      </section>

      <!-- 分类切换栏 -->
      <nav class="tab-bar">
        <button
          v-for="tab in [
            { id: 'all', label: '全部推荐' },
            { id: 'live', label: `正在直播 (${filteredLive.length})` },
            { id: 'upcoming', label: `开播预告 (${filteredUpcoming.length})` },
            { id: 'columns', label: `系列专栏 (${filteredColumns.length})` },
            { id: 'replays', label: `往期回放 (${filteredReplays.length})` },
            { id: 'ended', label: `已结束 (${filteredEnded.length})` },
          ]"
          :key="tab.id"
          class="tab-btn"
          :class="{ active: activeTab === tab.id }"
          @click="activeTab = tab.id as typeof activeTab"
        >
          {{ tab.label }}
        </button>
      </nav>

      <div v-if="loading" class="empty-state">正在加载直播大厅...</div>

      <template v-else>
        <!-- 正在直播 -->
        <section v-if="(activeTab === 'all' || activeTab === 'live') && filteredLive.length" class="section-block">
          <div class="section-head">
            <h2><span class="live-dot" /> 正在直播</h2>
          </div>
          <div class="room-grid">
            <article v-for="room in filteredLive" :key="room.id" class="room-card card">
              <router-link :to="`/room/${room.room_code}`" class="thumb-link">
                <div class="thumb-box">
                  <img v-if="room.cover_url" :src="room.cover_url" :alt="room.title" />
                  <div v-else class="thumb-fallback">
                    <span class="fb-brand">{{ siteBrand.site_name }}</span>
                    <span class="fb-code tabular-nums">ROOM {{ room.room_code }}</span>
                  </div>
                  <div class="thumb-top-left">
                    <span class="pill" :class="resolveRoomStatusDisplay(room).pillClass">
                      <span v-if="resolveRoomStatusDisplay(room).showLiveDot" class="live-dot" />
                      {{ resolveRoomStatusDisplay(room).label }}
                    </span>
                    <span v-if="room.layout_mode === 'portrait'" class="pill pill-ended">竖屏</span>
                  </div>
                  <div v-if="room.display_online_count !== null" class="thumb-bottom-right tabular-nums">
                    {{ room.display_online_count }} 人观看
                  </div>
                </div>
                <div class="room-body">
                  <h3 class="room-title">{{ room.title }}</h3>
                  <div class="room-meta">
                    <span class="room-speaker">{{ room.speaker_name || '主讲嘉宾' }}</span>
                    <div class="room-meta-right">
                      <span class="tabular-nums">房号 {{ room.room_code }}</span>
                      <div class="card-more-wrap" @click.prevent.stop>
                        <button
                          type="button"
                          class="card-more-btn"
                          aria-label="更多操作"
                          :aria-expanded="openMenuRoomId === room.id"
                          @click.prevent.stop="toggleCardMenu(room.id)"
                        >
                          <svg viewBox="0 0 20 20" width="16" height="16" fill="currentColor">
                            <circle cx="10" cy="4.2" r="1.6" />
                            <circle cx="10" cy="10" r="1.6" />
                            <circle cx="10" cy="15.8" r="1.6" />
                          </svg>
                        </button>
                        <div v-if="openMenuRoomId === room.id" class="card-more-menu">
                          <button type="button" class="card-more-item" @click.prevent.stop="openShareModal(room)">
                            分享直播间
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </router-link>
            </article>
          </div>
        </section>

        <!-- 开播预告 -->
        <section v-if="(activeTab === 'all' || activeTab === 'upcoming') && filteredUpcoming.length" class="section-block">
          <div class="section-head">
            <h2>开播预告</h2>
          </div>
          <div class="room-grid">
            <article v-for="room in filteredUpcoming" :key="room.id" class="room-card card">
              <router-link :to="`/room/${room.room_code}`" class="thumb-link">
                <div class="thumb-box">
                  <img v-if="room.cover_url" :src="room.cover_url" :alt="room.title" />
                  <div v-else class="thumb-fallback">
                    <span class="fb-brand">{{ siteBrand.site_name }}</span>
                    <span class="fb-code tabular-nums">ROOM {{ room.room_code }}</span>
                  </div>
                  <div class="thumb-top-left">
                    <span class="pill" :class="resolveRoomStatusDisplay(room).pillClass">
                      {{ resolveRoomStatusDisplay(room).label }}
                    </span>
                  </div>
                  <div class="thumb-bottom-right tabular-nums">
                    {{ formatDateTime(room.scheduled_start_at) }}
                  </div>
                </div>
                <div class="room-body">
                  <h3 class="room-title">{{ room.title }}</h3>
                  <div class="room-meta">
                    <span class="room-speaker">{{ room.speaker_name || '主讲嘉宾' }}</span>
                    <div class="room-meta-right">
                      <span class="tabular-nums">房号 {{ room.room_code }}</span>
                      <div class="card-more-wrap" @click.prevent.stop>
                        <button
                          type="button"
                          class="card-more-btn"
                          aria-label="更多操作"
                          :aria-expanded="openMenuRoomId === room.id"
                          @click.prevent.stop="toggleCardMenu(room.id)"
                        >
                          <svg viewBox="0 0 20 20" width="16" height="16" fill="currentColor">
                            <circle cx="10" cy="4.2" r="1.6" />
                            <circle cx="10" cy="10" r="1.6" />
                            <circle cx="10" cy="15.8" r="1.6" />
                          </svg>
                        </button>
                        <div v-if="openMenuRoomId === room.id" class="card-more-menu">
                          <button type="button" class="card-more-item" @click.prevent.stop="openShareModal(room)">
                            分享直播间
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </router-link>
            </article>
          </div>
        </section>

        <!-- 系列专栏 -->
        <section v-if="(activeTab === 'all' || activeTab === 'columns') && filteredColumns.length" class="section-block">
          <div class="section-head">
            <h2>系列专栏</h2>
          </div>
          <div class="column-grid">
            <router-link
              v-for="col in filteredColumns"
              :key="col.id"
              :to="`/column/${col.id}`"
              class="column-card card"
            >
              <div class="column-cover">
                <img v-if="col.cover_url" :src="col.cover_url" :alt="col.title" />
                <div v-else class="thumb-fallback">
                  <span class="fb-brand">系列专栏</span>
                </div>
                <span class="column-count-badge">共 {{ col.room_count ?? 0 }} 期</span>
              </div>
              <div class="column-body">
                <h3>{{ col.title }}</h3>
                <p>{{ col.description || '点击查看该专栏下的全部直播与回放场次' }}</p>
              </div>
            </router-link>
          </div>
        </section>

        <!-- 往期回放 -->
        <section v-if="(activeTab === 'all' || activeTab === 'replays') && filteredReplays.length" class="section-block">
          <div class="section-head">
            <h2>往期回放</h2>
          </div>
          <div class="room-grid">
            <article v-for="room in filteredReplays" :key="room.id" class="room-card card">
              <router-link :to="`/room/${room.room_code}`" class="thumb-link">
                <div class="thumb-box">
                  <img v-if="room.cover_url" :src="room.cover_url" :alt="room.title" />
                  <div v-else class="thumb-fallback">
                    <span class="fb-brand">{{ siteBrand.site_name }}</span>
                    <span class="fb-code tabular-nums">ROOM {{ room.room_code }}</span>
                  </div>
                  <div class="thumb-top-left">
                    <span class="pill" :class="resolveRoomStatusDisplay(room).pillClass">
                      {{ resolveRoomStatusDisplay(room).label }}
                    </span>
                    <span v-if="resolveRoomStatusDisplay(room).showReplayBadge" class="pill pill-replay">
                      可回放
                    </span>
                  </div>
                  <div v-if="room.video_duration_seconds > 0" class="thumb-bottom-right tabular-nums">
                    {{ formatDuration(room.video_duration_seconds) }}
                  </div>
                </div>
                <div class="room-body">
                  <h3 class="room-title">{{ room.title }}</h3>
                  <div class="room-meta">
                    <span class="room-speaker">{{ room.speaker_name || '主讲嘉宾' }}</span>
                    <div class="room-meta-right">
                      <span class="tabular-nums">{{ formatDateTime(room.scheduled_start_at) }}</span>
                      <div class="card-more-wrap" @click.prevent.stop>
                        <button
                          type="button"
                          class="card-more-btn"
                          aria-label="更多操作"
                          :aria-expanded="openMenuRoomId === room.id"
                          @click.prevent.stop="toggleCardMenu(room.id)"
                        >
                          <svg viewBox="0 0 20 20" width="16" height="16" fill="currentColor">
                            <circle cx="10" cy="4.2" r="1.6" />
                            <circle cx="10" cy="10" r="1.6" />
                            <circle cx="10" cy="15.8" r="1.6" />
                          </svg>
                        </button>
                        <div v-if="openMenuRoomId === room.id" class="card-more-menu">
                          <button type="button" class="card-more-item" @click.prevent.stop="openShareModal(room)">
                            分享直播间
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </router-link>
            </article>
          </div>
        </section>

        <!-- 已结束（无回放） -->
        <section v-if="(activeTab === 'all' || activeTab === 'ended') && filteredEnded.length" class="section-block">
          <div class="section-head">
            <h2>已结束</h2>
          </div>
          <div class="room-grid">
            <article v-for="room in filteredEnded" :key="room.id" class="room-card card">
              <router-link :to="`/room/${room.room_code}`" class="thumb-link">
                <div class="thumb-box">
                  <img v-if="room.cover_url" :src="room.cover_url" :alt="room.title" />
                  <div v-else class="thumb-fallback">
                    <span class="fb-brand">{{ siteBrand.site_name }}</span>
                    <span class="fb-code tabular-nums">ROOM {{ room.room_code }}</span>
                  </div>
                  <div class="thumb-top-left">
                    <span class="pill" :class="resolveRoomStatusDisplay(room).pillClass">
                      {{ resolveRoomStatusDisplay(room).label }}
                    </span>
                  </div>
                  <div v-if="room.video_duration_seconds > 0" class="thumb-bottom-right tabular-nums">
                    {{ formatDuration(room.video_duration_seconds) }}
                  </div>
                </div>
                <div class="room-body">
                  <h3 class="room-title">{{ room.title }}</h3>
                  <div class="room-meta">
                    <span class="room-speaker">{{ room.speaker_name || '主讲嘉宾' }}</span>
                    <div class="room-meta-right">
                      <span class="tabular-nums">{{ formatDateTime(room.scheduled_start_at) }}</span>
                      <div class="card-more-wrap" @click.prevent.stop>
                        <button
                          type="button"
                          class="card-more-btn"
                          aria-label="更多操作"
                          :aria-expanded="openMenuRoomId === room.id"
                          @click.prevent.stop="toggleCardMenu(room.id)"
                        >
                          <svg viewBox="0 0 20 20" width="16" height="16" fill="currentColor">
                            <circle cx="10" cy="4.2" r="1.6" />
                            <circle cx="10" cy="10" r="1.6" />
                            <circle cx="10" cy="15.8" r="1.6" />
                          </svg>
                        </button>
                        <div v-if="openMenuRoomId === room.id" class="card-more-menu">
                          <button type="button" class="card-more-item" @click.prevent.stop="openShareModal(room)">
                            分享直播间
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </router-link>
            </article>
          </div>
        </section>

        <div v-if="!hasVisibleContent" class="empty-state">
          {{
            keyword.trim()
              ? '未找到匹配的直播场次或专栏'
              : activeTab === 'live'
                ? '当前暂无正在直播的场次'
                : activeTab === 'upcoming'
                  ? '当前暂无开播预告'
                  : activeTab === 'columns'
                    ? '当前暂无系列专栏'
                    : activeTab === 'replays'
                      ? '当前暂无往期回放'
                      : activeTab === 'ended'
                        ? '当前暂无已结束场次'
                        : '暂无可观看的直播场次或专栏'
          }}
        </div>
      </template>
    </main>

    <ViewerShareModal
      :room="shareModalRoom"
      :site-name="siteBrand.site_name"
      @close="shareModalRoom = null"
    />
  </div>
</template>

<style scoped>
.lobby-page {
  min-height: 100vh;
  background: var(--bg-canvas);
}
.topbar {
  position: sticky;
  top: 0;
  z-index: 40;
  background: var(--bg-topbar);
  backdrop-filter: blur(12px);
  border-bottom: 1px solid var(--border-subtle);
}
.topbar-inner {
  max-width: 1320px;
  margin: 0 auto;
  padding: 12px 24px;
  display: flex;
  align-items: center;
  gap: 20px;
}
.search-wrap {
  flex: 1;
  max-width: 380px;
  margin-left: auto;
}
.search-input {
  border-radius: 999px;
  padding: 8px 16px;
}
.topbar-right {
  display: flex;
  align-items: center;
  gap: 10px;
}
.viewer-pill {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 10px 4px 4px;
  border-radius: 999px;
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
}
.viewer-avatar {
  width: 26px;
  height: 26px;
  border-radius: 50%;
  background: linear-gradient(135deg, #38bdf8, #2563eb);
  color: #fff;
  font-size: 12px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.viewer-name {
  font-size: 12px;
  font-weight: 600;
  line-height: 1.2;
}
.viewer-company {
  font-size: 10px;
  color: var(--text-muted);
  line-height: 1.2;
}

.lobby-main {
  max-width: 1320px;
  margin: 0 auto;
  padding: 24px 24px 64px;
}

.hero-card {
  position: relative;
  border-radius: 18px;
  overflow: hidden;
  border: 1px solid var(--border-strong);
  background: linear-gradient(135deg, #161f33 0%, #0d1322 100%);
  color: #f8fafc;
  min-height: 260px;
  margin-bottom: 28px;
}
.hero-card .pill-live {
  background: rgba(239, 68, 68, 0.22);
  color: #fda4af;
  border-color: rgba(239, 68, 68, 0.42);
}
.hero-card .pill-preview {
  background: rgba(245, 158, 11, 0.2);
  color: #fcd34d;
  border-color: rgba(245, 158, 11, 0.4);
}
.hero-card .pill-replay {
  background: rgba(16, 185, 129, 0.2);
  color: #6ee7b7;
  border-color: rgba(16, 185, 129, 0.4);
}
.hero-card .pill-ended {
  background: rgba(148, 163, 184, 0.2);
  color: #cbd5e1;
  border-color: rgba(148, 163, 184, 0.35);
}
.hero-backdrop {
  position: absolute;
  inset: 0;
  background-size: cover;
  background-position: center;
  opacity: 0.28;
  filter: blur(2px);
}
.hero-backdrop::after {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(90deg, rgba(9, 13, 22, 0.96) 0%, rgba(9, 13, 22, 0.78) 55%, rgba(9, 13, 22, 0.35) 100%);
}
.hero-content {
  position: relative;
  z-index: 2;
  padding: 32px 36px;
  max-width: 680px;
}
.hero-badges {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin-bottom: 14px;
}
.hero-chip {
  font-size: 12px;
  color: #cbd5e1;
  background: rgba(255, 255, 255, 0.08);
  padding: 2px 10px;
  border-radius: 999px;
}
.hero-title {
  margin: 0 0 10px;
  font-size: 28px;
  line-height: 1.25;
  color: #ffffff;
}
.hero-desc {
  margin: 0 0 14px;
  color: rgba(226, 232, 240, 0.86);
  font-size: 14px;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.hero-meta-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 20px;
  font-size: 13px;
  color: #cbd5e1;
  margin-bottom: 20px;
}
.hero-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
}
.hero-actions .btn:not(.btn-primary) {
  background: rgba(255, 255, 255, 0.12);
  border-color: rgba(255, 255, 255, 0.22);
  color: #f8fafc;
}
.hero-actions .btn:not(.btn-primary):hover {
  background: rgba(255, 255, 255, 0.2);
  border-color: rgba(255, 255, 255, 0.32);
}
.hero-cta {
  padding: 10px 22px;
  font-size: 14px;
}

.tab-bar {
  display: flex;
  gap: 8px;
  overflow-x: auto;
  padding-bottom: 18px;
  margin-bottom: 10px;
}
.tab-btn {
  padding: 7px 16px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
}
.tab-btn.active {
  background: var(--accent-soft);
  border-color: rgba(255, 90, 31, 0.5);
  color: var(--accent-text);
  font-weight: 600;
}

.section-block {
  margin-bottom: 36px;
}
.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 16px;
}
.section-head h2 {
  margin: 0;
  font-size: 18px;
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.room-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 18px;
}
.room-card {
  position: relative;
  overflow: visible;
  transition: transform 0.16s ease, border-color 0.16s ease;
  display: flex;
  flex-direction: column;
}
.room-card:hover {
  transform: translateY(-2px);
  border-color: var(--border-strong);
}
.thumb-link {
  display: block;
  flex: 1;
}
.thumb-box {
  position: relative;
  aspect-ratio: 16 / 9;
  background: linear-gradient(135deg, #1b253b, #0e1525);
  border-radius: var(--radius-md, 12px) var(--radius-md, 12px) 0 0;
  overflow: hidden;
}
.thumb-box img,
.column-cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.thumb-fallback {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  background: radial-gradient(circle at 30% 25%, rgba(255, 90, 31, 0.16), transparent 55%), linear-gradient(135deg, #1b253b, #0e1525);
  padding: 16px;
  text-align: center;
}
.fb-brand {
  font-size: 14px;
  font-weight: 700;
  color: rgba(248, 250, 252, 0.55);
  letter-spacing: 0.06em;
}
.fb-code {
  font-size: 11px;
  color: rgba(148, 163, 184, 0.5);
  letter-spacing: 0.12em;
}
.thumb-top-left {
  position: absolute;
  top: 10px;
  left: 10px;
  display: flex;
  gap: 6px;
}
.thumb-bottom-right {
  position: absolute;
  right: 10px;
  bottom: 10px;
  padding: 2px 8px;
  border-radius: 6px;
  background: rgba(6, 10, 18, 0.78);
  font-size: 11px;
  color: #e2e8f0;
}
.room-body {
  padding: 14px;
}
.room-title {
  margin: 0 0 8px;
  font-size: 15px;
  font-weight: 600;
  line-height: 1.4;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.room-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: var(--text-muted);
}
.room-speaker {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.room-meta-right {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.card-more-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
}
.card-more-btn {
  width: 26px;
  height: 26px;
  margin-right: -6px;
  border-radius: 6px;
  border: none;
  background: transparent;
  color: var(--text-muted);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background 0.14s ease, color 0.14s ease;
}
.card-more-btn:hover {
  background: var(--bg-subtle-hover);
  color: var(--text-primary);
}
.card-more-menu {
  position: absolute;
  right: 0;
  bottom: calc(100% + 6px);
  z-index: 30;
  min-width: 124px;
  padding: 5px;
  border-radius: 10px;
  background: var(--bg-menu, var(--bg-surface));
  border: 1px solid var(--border-strong);
  box-shadow: var(--shadow-menu, 0 12px 32px rgba(0, 0, 0, 0.24));
}
.card-more-item {
  width: 100%;
  padding: 8px 12px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: var(--text-primary);
  font-size: 13px;
  font-weight: 500;
  text-align: left;
  white-space: nowrap;
  cursor: pointer;
  transition: background 0.12s ease, color 0.12s ease;
}
.card-more-item:hover {
  background: var(--accent-soft);
  color: var(--accent-text);
}

.column-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(320px, 1fr));
  gap: 18px;
}
.column-card {
  display: grid;
  grid-template-columns: 128px 1fr;
  overflow: hidden;
  transition: border-color 0.15s ease, transform 0.15s ease;
}
.column-card:hover {
  border-color: var(--border-strong);
  transform: translateY(-2px);
}
.column-cover {
  position: relative;
  min-height: 112px;
  background: linear-gradient(135deg, #1d2842, #101727);
}
.column-count-badge {
  position: absolute;
  left: 8px;
  bottom: 8px;
  padding: 2px 7px;
  border-radius: 6px;
  background: rgba(9, 13, 22, 0.8);
  font-size: 11px;
  color: #e2e8f0;
}
.column-body {
  padding: 14px;
  min-width: 0;
}
.column-body h3 {
  margin: 0 0 6px;
  font-size: 15px;
}
.column-body p {
  margin: 0;
  font-size: 12px;
  color: var(--text-secondary);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.empty-state {
  text-align: center;
  padding: 64px 20px;
  color: var(--text-muted);
}

@media (max-width: 768px) {
  .topbar-inner {
    flex-wrap: wrap;
    padding: 10px 14px;
  }
  .search-wrap {
    order: 3;
    max-width: none;
    width: 100%;
    margin-left: 0;
  }
  .viewer-meta {
    display: none;
  }
  .hero-content {
    padding: 22px 18px;
  }
  .hero-title {
    font-size: 20px;
  }
  .lobby-main {
    padding: 16px 14px 48px;
  }
}
</style>
