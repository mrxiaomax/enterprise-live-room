<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { ApiError, apiRequest, formatDateTime, formatDuration } from '../api/client';
import BrandLogo from '../components/BrandLogo.vue';
import ThemeToggleBtn from '../components/ThemeToggleBtn.vue';
import ViewerShareModal from '../components/ViewerShareModal.vue';
import { resolveBackTarget, withFromQuery } from '../composables/useBackNavigation';
import { clearLobbyCache } from '../composables/useLobbyState';
import { useSiteBrand } from '../composables/useSiteBrand';
import { useToast } from '../composables/useToast';
import type { LiveColumnItem, LiveRoomSummary } from '../types';
import { resolveRoomStatusDisplay } from '../utils/roomStatus';

const route = useRoute();
const router = useRouter();
const toast = useToast();
const { siteBrand, loadSiteBrand } = useSiteBrand();

const loading = ref(true);
const loadError = ref('');
const column = ref<LiveColumnItem | null>(null);
const rooms = ref<LiveRoomSummary[]>([]);
const openMenuRoomId = ref<string | null>(null);
const shareModalRoom = ref<LiveRoomSummary | null>(null);
const backTarget = computed(() => resolveBackTarget(route.query.from));
let loadSeq = 0;

function toggleCardMenu(roomId: string) {
  openMenuRoomId.value = openMenuRoomId.value === roomId ? null : roomId;
}

function openShareModal(room: LiveRoomSummary) {
  openMenuRoomId.value = null;
  shareModalRoom.value = room;
}

function onWindowClick(ev: MouseEvent) {
  const target = ev.target as HTMLElement | null;
  if (openMenuRoomId.value && !target?.closest('.ep-more-wrap')) {
    openMenuRoomId.value = null;
  }
}

function onWindowKeyDown(ev: KeyboardEvent) {
  if (ev.key === 'Escape' && openMenuRoomId.value) {
    openMenuRoomId.value = null;
  }
}

async function loadColumn() {
  const seq = ++loadSeq;
  loading.value = true;
  loadError.value = '';
  column.value = null;
  rooms.value = [];
  try {
    const id = String(route.params.columnId || '');
    const data = await apiRequest<{ column: LiveColumnItem; rooms: LiveRoomSummary[] }>(
      `/live/columns/${encodeURIComponent(id)}`,
    );
    if (seq !== loadSeq) return;
    column.value = data.column;
    rooms.value = data.rooms;
  } catch (err) {
    if (seq !== loadSeq) return;
    if (err instanceof ApiError && err.status === 401) {
      clearLobbyCache();
      await router.replace({
        path: '/login',
        query: {
          redirect: route.fullPath,
          ...(err.code === 'LIVE_SESSION_KICKED' ? { kicked: '1' } : {}),
        },
      });
      return;
    }
    const msg = err instanceof ApiError ? err.message : '加载专栏失败';
    loadError.value = msg;
    toast.error(msg);
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

watch(
  () => route.params.columnId,
  () => {
    void loadColumn();
  },
);

onMounted(async () => {
  window.addEventListener('mousedown', onWindowClick);
  window.addEventListener('keydown', onWindowKeyDown);
  await loadSiteBrand();
  await loadColumn();
});

onBeforeUnmount(() => {
  window.removeEventListener('mousedown', onWindowClick);
  window.removeEventListener('keydown', onWindowKeyDown);
});
</script>

<template>
  <div class="column-page">
    <header class="topbar">
      <div class="topbar-inner">
        <div class="topbar-left">
          <router-link :to="backTarget.path" class="back-btn" :title="backTarget.title">{{ backTarget.label }}</router-link>
          <span class="divider" />
          <router-link to="/">
            <BrandLogo :name="siteBrand.site_name" :logo-url="siteBrand.logo_url" compact />
          </router-link>
        </div>
        <ThemeToggleBtn />
      </div>
    </header>

    <main class="col-main">
      <div v-if="loading" class="empty-state">正在加载专栏内容...</div>
      <div v-else-if="loadError || !column" class="empty-state">
        <p style="margin: 0 0 14px;">{{ loadError || '专栏不存在或已下架' }}</p>
        <router-link :to="backTarget.path" class="btn btn-primary btn-sm">{{ backTarget.title }}</router-link>
      </div>
      <template v-else>
        <section class="col-hero card">
          <div v-if="column.cover_url" class="col-cover">
            <img :src="column.cover_url" :alt="column.title" />
          </div>
          <div class="col-info">
            <span class="pill pill-preview">系列专栏 · 共 {{ rooms.length }} 场</span>
            <h1>{{ column.title }}</h1>
            <p>{{ column.description || '本专栏收录系列主题直播与精彩回放。' }}</p>
          </div>
        </section>

        <section class="episode-list">
          <article
            v-for="(room, idx) in rooms"
            :key="room.id"
            class="episode-item card"
          >
            <router-link
              :to="withFromQuery(`/room/${room.room_code}`, `/column/${column.id}`)"
              class="ep-main-link"
            >
              <div class="ep-index tabular-nums">{{ String(idx + 1).padStart(2, '0') }}</div>
              <div class="ep-thumb">
                <img v-if="room.cover_url" :src="room.cover_url" :alt="room.title" />
                <div v-else class="ep-thumb-placeholder">{{ room.room_code }}</div>
              </div>
              <div class="ep-body">
                <div class="ep-top">
                  <span class="pill" :class="resolveRoomStatusDisplay(room).pillClass">
                    <span v-if="resolveRoomStatusDisplay(room).showLiveDot" class="live-dot" />
                    {{ resolveRoomStatusDisplay(room).label }}
                  </span>
                  <span v-if="resolveRoomStatusDisplay(room).showReplayBadge" class="pill pill-replay">
                    可回放
                  </span>
                  <span class="ep-time tabular-nums">{{ formatDateTime(room.scheduled_start_at) }}</span>
                </div>
                <h3>{{ room.title }}</h3>
                <p class="ep-meta">
                  <span v-if="room.speaker_name">主讲：{{ room.speaker_name }}</span>
                  <span v-if="room.video_duration_seconds > 0">时长 {{ formatDuration(room.video_duration_seconds) }}</span>
                </p>
              </div>
            </router-link>
            <div class="ep-actions">
              <router-link
                :to="withFromQuery(`/room/${room.room_code}`, `/column/${column.id}`)"
                class="btn btn-sm"
              >
                进入
              </router-link>
              <div class="ep-more-wrap">
                <button
                  type="button"
                  class="ep-more-btn"
                  aria-label="更多操作"
                  :aria-expanded="openMenuRoomId === room.id"
                  @click.stop="toggleCardMenu(room.id)"
                >
                  <svg viewBox="0 0 20 20" width="16" height="16" fill="currentColor">
                    <circle cx="10" cy="4.2" r="1.6" />
                    <circle cx="10" cy="10" r="1.6" />
                    <circle cx="10" cy="15.8" r="1.6" />
                  </svg>
                </button>
                <div v-if="openMenuRoomId === room.id" class="ep-more-menu">
                  <button type="button" class="ep-more-item" @click.stop="openShareModal(room)">
                    分享直播间
                  </button>
                </div>
              </div>
            </div>
          </article>

          <div v-if="!rooms.length" class="empty-state">该专栏暂无可见场次</div>
        </section>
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
.column-page {
  min-height: 100vh;
  background: var(--bg-canvas);
}
.topbar {
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-topbar);
  backdrop-filter: blur(12px);
}
.topbar-inner {
  height: 54px;
  padding: 0 18px;
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.topbar-left {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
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
.col-main {
  max-width: 1080px;
  margin: 0 auto;
  padding: 24px 20px 60px;
}
.col-hero {
  display: flex;
  gap: 24px;
  padding: 22px;
  margin-bottom: 24px;
  align-items: center;
}
.col-cover {
  width: 240px;
  aspect-ratio: 16 / 9;
  border-radius: 10px;
  overflow: hidden;
  flex-shrink: 0;
}
.col-cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.col-info h1 {
  margin: 10px 0 8px;
  font-size: 24px;
}
.col-info p {
  margin: 0;
  color: var(--text-secondary);
}
.episode-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.episode-item {
  position: relative;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 14px 18px;
  transition: border-color 0.15s ease;
}
.episode-item:hover {
  border-color: var(--border-strong);
}
.ep-main-link {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 16px;
}
.ep-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.ep-more-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
}
.ep-more-btn {
  width: 30px;
  height: 30px;
  border-radius: 7px;
  border: none;
  background: transparent;
  color: var(--text-muted);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background 0.14s ease, color 0.14s ease;
}
.ep-more-btn:hover {
  background: var(--bg-subtle-hover);
  color: var(--text-primary);
}
.ep-more-menu {
  position: absolute;
  right: 0;
  top: calc(100% + 6px);
  z-index: 30;
  min-width: 124px;
  padding: 5px;
  border-radius: 10px;
  background: var(--bg-menu, var(--bg-surface));
  border: 1px solid var(--border-strong);
  box-shadow: var(--shadow-menu, 0 12px 32px rgba(0, 0, 0, 0.24));
}
.ep-more-item {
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
.ep-more-item:hover {
  background: var(--accent-soft);
  color: var(--accent-text);
}
.ep-index {
  font-size: 18px;
  font-weight: 700;
  color: var(--text-muted);
  width: 30px;
}
.ep-thumb {
  width: 144px;
  aspect-ratio: 16 / 9;
  border-radius: 8px;
  overflow: hidden;
  background: var(--bg-elevated);
  flex-shrink: 0;
}
.ep-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.ep-thumb-placeholder {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-muted);
  font-size: 12px;
}
.ep-body {
  flex: 1;
  min-width: 0;
}
.ep-top {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 6px;
}
.ep-time {
  font-size: 12px;
  color: var(--text-muted);
}
.ep-body h3 {
  margin: 0 0 4px;
  font-size: 15px;
}
.ep-meta {
  margin: 0;
  display: flex;
  gap: 14px;
  font-size: 12px;
  color: var(--text-secondary);
}
.empty-state {
  text-align: center;
  padding: 60px 20px;
  color: var(--text-muted);
}
@media (max-width: 700px) {
  .col-hero {
    flex-direction: column;
    align-items: flex-start;
  }
  .col-cover {
    width: 100%;
  }
  .ep-thumb,
  .ep-index {
    display: none;
  }
}
</style>
