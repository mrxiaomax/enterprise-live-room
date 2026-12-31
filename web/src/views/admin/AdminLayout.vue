<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, provide, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { ApiError, apiRequest } from '../../api/client';
import { useAdminTheme } from '../../composables/useAdminTheme';
import { clearLobbyCache, lobbyCache } from '../../composables/useLobbyState';
import { useSiteBrand } from '../../composables/useSiteBrand';
import type { AdminActor } from '../../types';

const route = useRoute();
const router = useRouter();
const { siteBrand, loadSiteBrand } = useSiteBrand();
const { adminTheme, mountAdminTheme, unmountAdminTheme, toggleAdminTheme } = useAdminTheme();

const actor = ref<AdminActor | null>(null);
const loading = ref(true);
const showUserMenu = ref(false);
const userWrapRef = ref<HTMLElement | null>(null);

const isConsoleRoute = computed(() => route.path.startsWith('/admin/console'));
const isRoomsRoute = computed(() => route.path === '/admin/rooms');

provide('adminActor', actor);

type NavIconKey = 'rooms' | 'columns' | 'console' | 'moderation' | 'stats' | 'settings';

const navItems = computed<Array<{ to: string; label: string; title: string; icon: NavIconKey }>>(() => {
  if (actor.value?.role === 'super') {
    return [
      { to: '/admin/rooms', label: '直播', title: '场次管理', icon: 'rooms' },
      { to: '/admin/console', label: '控场', title: '实时控场台', icon: 'console' },
      { to: '/admin/columns', label: '专栏', title: '系列专栏', icon: 'columns' },
      { to: '/admin/stats', label: '统计', title: '观看统计', icon: 'stats' },
      { to: '/admin/moderation', label: '风控', title: '敏感词与黑名单', icon: 'moderation' },
      { to: '/admin/settings', label: '设置', title: '场控与站点品牌', icon: 'settings' },
    ];
  }
  return [
    { to: '/admin/rooms', label: '直播', title: '场次管理', icon: 'rooms' },
    { to: '/admin/console', label: '控场', title: '实时控场台', icon: 'console' },
    { to: '/admin/stats', label: '统计', title: '观看统计', icon: 'stats' },
    { to: '/admin/settings', label: '品牌', title: '站点品牌配置', icon: 'settings' },
  ];
});

const avatarInitial = computed(() => {
  const raw = (actor.value?.display_name || actor.value?.username || '管').trim();
  return raw.slice(0, 1).toUpperCase();
});

function enforceOperatorRouteGuard(path: string) {
  if (
    actor.value?.role === 'operator' &&
    !path.startsWith('/admin/rooms') &&
    !path.startsWith('/admin/console') &&
    !path.startsWith('/admin/stats') &&
    !path.startsWith('/admin/settings')
  ) {
    void router.replace('/admin/rooms');
  }
}

async function loadMe() {
  loading.value = true;
  try {
    const data = await apiRequest<{ actor: AdminActor }>('/live/admin/me');
    actor.value = data.actor;
    enforceOperatorRouteGuard(route.path);
  } catch (err) {
    if (err instanceof ApiError && err.code === 'LIVE_SESSION_KICKED') {
      clearLobbyCache();
      await router.replace({ path: '/login', query: { redirect: route.fullPath, kicked: '1' } });
    } else {
      await router.replace('/admin/login');
    }
  } finally {
    loading.value = false;
  }
}

watch(
  () => route.path,
  (nextPath) => {
    showUserMenu.value = false;
    enforceOperatorRouteGuard(nextPath);
  },
);

function onDocClick(ev: MouseEvent) {
  if (!showUserMenu.value) return;
  if (userWrapRef.value && !userWrapRef.value.contains(ev.target as Node)) {
    showUserMenu.value = false;
  }
}

async function logout() {
  showUserMenu.value = false;
  lobbyCache.adminEntry = null;
  const logoutPath = actor.value?.role === 'super' ? '/live/admin/logout' : '/live/operator/logout';
  const res = await apiRequest<{ ok?: boolean; viewer_logged_out?: boolean }>(logoutPath, {
    method: 'POST',
  }).catch(() => null);
  if (res?.viewer_logged_out) {
    clearLobbyCache();
    await router.replace('/login');
    return;
  }
  await router.replace('/admin/login');
}

onMounted(async () => {
  mountAdminTheme();
  document.addEventListener('mousedown', onDocClick);
  await loadSiteBrand();
  await loadMe();
});

onBeforeUnmount(() => {
  document.removeEventListener('mousedown', onDocClick);
  unmountAdminTheme();
});
</script>

<template>
  <div v-if="loading" class="admin-loading">正在校验管理后台权限...</div>
  <div v-else-if="actor" class="admin-shell">
    <!-- 腾讯会议桌面端风格：72px 极简左侧图标栏 -->
    <aside class="rail">
      <router-link
        to="/admin/rooms"
        class="rail-logo"
        :title="siteBrand.site_name"
      >
        <img v-if="siteBrand.logo_url" :src="siteBrand.logo_url" :alt="siteBrand.site_name" class="rail-logo-img" />
        <span v-else class="rail-logo-badge" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none">
            <path
              d="M12.7 2.6c.4 3.2-1.8 5.2-3.4 6.9-1.4 1.5-2.3 3-2.3 5a5.5 5.5 0 0 0 11 0c0-2.6-1.3-4.6-2.8-6.4-.3 1.4-1.2 2.4-2.1 2.9.8-2.3.8-5.7-.4-8.4Z"
              fill="currentColor"
            />
          </svg>
        </span>
      </router-link>

      <nav class="rail-nav" aria-label="后台导航">
        <router-link
          v-for="item in navItems"
          :key="item.to"
          :to="item.to"
          class="rail-item"
          :class="{ active: route.path.startsWith(item.to) }"
          :title="item.title"
        >
          <span class="rail-icon" aria-hidden="true">
            <!-- 直播 / 场次 -->
            <svg v-if="item.icon === 'rooms'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <rect x="2.5" y="5.5" width="14" height="13" rx="2.5" />
              <path d="m16.5 10 5-3v10l-5-3" />
            </svg>
            <!-- 实时控场台 -->
            <svg v-else-if="item.icon === 'console'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <line x1="4" y1="6" x2="20" y2="6" />
              <line x1="4" y1="12" x2="20" y2="12" />
              <line x1="4" y1="18" x2="20" y2="18" />
              <circle cx="9" cy="6" r="2" fill="var(--bg-rail)" />
              <circle cx="15" cy="12" r="2" fill="var(--bg-rail)" />
              <circle cx="10" cy="18" r="2" fill="var(--bg-rail)" />
            </svg>
            <!-- 系列专栏 -->
            <svg v-else-if="item.icon === 'columns'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <rect x="3.5" y="4" width="7" height="7" rx="1.6" />
              <rect x="13.5" y="4" width="7" height="7" rx="1.6" />
              <rect x="3.5" y="13.5" width="7" height="7" rx="1.6" />
              <rect x="13.5" y="13.5" width="7" height="7" rx="1.6" />
            </svg>
            <!-- 观看统计 -->
            <svg v-else-if="item.icon === 'stats'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M4 19.5h16" />
              <rect x="5.5" y="12" width="3" height="7.5" rx="1" />
              <rect x="10.5" y="7" width="3" height="12.5" rx="1" />
              <rect x="15.5" y="10" width="3" height="9.5" rx="1" />
            </svg>
            <!-- 敏感词与风控 -->
            <svg v-else-if="item.icon === 'moderation'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 3 5 6v5.5c0 4.6 3 8.2 7 9.5 4-1.3 7-4.9 7-9.5V6l-7-3Z" />
              <path d="m9.5 12 1.8 1.8 3.6-3.8" />
            </svg>
            <!-- 设置 -->
            <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
            </svg>
          </span>
          <span class="rail-label">{{ item.label }}</span>
        </router-link>
      </nav>

      <!-- 底部：主题切换 + 返回观看大厅 + 账号头像 -->
      <div class="rail-footer">
        <button
          type="button"
          class="rail-util-btn"
          :title="adminTheme === 'dark' ? '切换为浅色主题' : '切换为深色主题'"
          @click="toggleAdminTheme"
        >
          <svg v-if="adminTheme === 'dark'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="12" r="4" />
            <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
          </svg>
          <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79Z" />
          </svg>
        </button>

        <router-link to="/" class="rail-util-btn" title="返回观看大厅">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M3 10.5 12 3l9 7.5" />
            <path d="M5 9.5V20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9.5" />
          </svg>
        </router-link>

        <div ref="userWrapRef" class="rail-user-wrap">
          <button
            type="button"
            class="rail-avatar"
            :class="{ active: showUserMenu }"
            :title="`${actor.display_name}（${actor.username}）`"
            @click="showUserMenu = !showUserMenu"
          >
            {{ avatarInitial }}
            <span class="avatar-dot" :class="actor.role === 'super' ? 'is-super' : 'is-op'" />
          </button>

          <div v-if="showUserMenu" class="user-popover">
            <div class="user-pop-head">
              <div class="pop-avatar">{{ avatarInitial }}</div>
              <div class="pop-meta">
                <div class="pop-name">{{ actor.display_name }}</div>
                <div class="pop-user">{{ actor.username }}</div>
              </div>
            </div>
            <div class="pop-role-row">
              <span class="role-tag" :class="actor.role === 'super' ? 'tag-super' : 'tag-op'">
                {{ actor.role === 'super' ? '平台超管' : `${actor.badge_label} · 场控` }}
              </span>
              <span class="pop-theme-hint">{{ adminTheme === 'dark' ? '深色模式' : '浅色模式' }}</span>
            </div>
            <div class="pop-divider" />
            <button type="button" class="pop-action" @click="toggleAdminTheme">
              <span>{{ adminTheme === 'dark' ? '切换为浅色主题' : '切换为深色主题' }}</span>
            </button>
            <router-link to="/" class="pop-action" @click="showUserMenu = false">
              <span>前往观看大厅</span>
            </router-link>
            <button type="button" class="pop-action is-danger" @click="logout">
              <span>退出管理后台</span>
            </button>
          </div>
        </div>
      </div>
    </aside>

    <main
      class="admin-content"
      :class="{
        'is-console-viewport': isConsoleRoute,
        'is-rooms-viewport': isRoomsRoute,
      }"
    >
      <router-view />
    </main>
  </div>
</template>

<style scoped>
.admin-loading {
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-secondary);
  background: var(--bg-canvas);
}

.admin-shell {
  min-height: 100vh;
  display: grid;
  grid-template-columns: 72px 1fr;
  background: var(--bg-canvas);
  color: var(--text-primary);
  transition: background 0.18s ease, color 0.18s ease;
}

.rail {
  background: var(--bg-rail);
  border-right: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 14px 8px 16px;
  position: sticky;
  top: 0;
  height: 100vh;
  z-index: 40;
  user-select: none;
}

.rail-logo {
  width: 40px;
  height: 40px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 12px;
  margin-bottom: 18px;
  transition: transform 0.15s ease;
}
.rail-logo:hover {
  transform: scale(1.04);
}
.rail-logo-img {
  width: 36px;
  height: 36px;
  border-radius: 10px;
  object-fit: cover;
}
.rail-logo-badge {
  width: 36px;
  height: 36px;
  border-radius: 11px;
  background: linear-gradient(135deg, #ff6a2b, #e84412);
  color: #fff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 6px 16px rgba(255, 90, 31, 0.28);
}

.rail-nav {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  flex: 1;
  width: 100%;
}

.rail-item {
  width: 54px;
  height: 52px;
  border-radius: 12px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  color: var(--text-secondary);
  transition: background 0.15s ease, color 0.15s ease;
}
.rail-item:hover {
  background: var(--bg-subtle-hover);
  color: var(--text-primary);
}
.rail-item.active {
  background: var(--accent-soft);
  color: var(--accent);
}
.rail-icon {
  width: 20px;
  height: 20px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.rail-icon svg {
  width: 20px;
  height: 20px;
}
.rail-label {
  font-size: 11px;
  font-weight: 500;
  line-height: 1;
}
.rail-item.active .rail-label {
  font-weight: 600;
}

.rail-footer {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding-top: 12px;
  border-top: 1px solid var(--border-subtle);
  width: 100%;
}

.rail-util-btn {
  width: 38px;
  height: 38px;
  border-radius: 10px;
  border: none;
  background: transparent;
  color: var(--text-secondary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: background 0.15s ease, color 0.15s ease;
}
.rail-util-btn svg {
  width: 18px;
  height: 18px;
}
.rail-util-btn:hover {
  background: var(--bg-subtle-hover);
  color: var(--text-primary);
}

.rail-user-wrap {
  position: relative;
  margin-top: 2px;
}
.rail-avatar {
  position: relative;
  width: 36px;
  height: 36px;
  border-radius: 50%;
  border: 2px solid transparent;
  background: linear-gradient(135deg, #3b82f6, #2563eb);
  color: #fff;
  font-size: 14px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: border-color 0.15s ease, transform 0.15s ease;
}
.rail-avatar:hover,
.rail-avatar.active {
  border-color: var(--accent);
  transform: scale(1.04);
}
.avatar-dot {
  position: absolute;
  right: -1px;
  bottom: -1px;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  border: 2px solid var(--bg-rail);
}
.avatar-dot.is-super {
  background: #ff5a1f;
}
.avatar-dot.is-op {
  background: #38bdf8;
}

.user-popover {
  position: absolute;
  left: 52px;
  bottom: 0;
  width: 224px;
  padding: 12px;
  border-radius: 14px;
  background: var(--bg-menu);
  border: 1px solid var(--border-strong);
  box-shadow: var(--shadow-menu);
  z-index: 200;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.user-pop-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 2px 4px;
}
.pop-avatar {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  background: linear-gradient(135deg, #3b82f6, #2563eb);
  color: #fff;
  font-size: 14px;
  font-weight: 700;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.pop-meta {
  min-width: 0;
}
.pop-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pop-user {
  font-size: 11px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pop-role-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 4px 2px;
}
.role-tag {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 999px;
  font-weight: 600;
}
.tag-super {
  background: var(--accent-soft);
  color: var(--accent-text);
}
.tag-op {
  background: var(--sky-soft);
  color: var(--sky);
}
.pop-theme-hint {
  font-size: 11px;
  color: var(--text-muted);
}
.pop-divider {
  height: 1px;
  background: var(--border-subtle);
  margin: 4px 0;
}
.pop-action {
  width: 100%;
  border: none;
  background: transparent;
  color: var(--text-primary);
  font-size: 13px;
  text-align: left;
  padding: 7px 10px;
  border-radius: 8px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  transition: background 0.12s ease;
}
.pop-action:hover {
  background: var(--bg-subtle-hover);
}
.pop-action.is-danger {
  color: var(--danger-text);
}
.pop-action.is-danger:hover {
  background: var(--danger-soft);
}

.admin-content {
  min-width: 0;
  padding: 24px 32px 48px;
  overflow-x: hidden;
}
.admin-content.is-rooms-viewport {
  height: 100vh;
  padding: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
.admin-content.is-console-viewport {
  height: 100vh;
  padding: 12px 18px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

@media (max-width: 1180px) {
  .admin-content.is-console-viewport,
  .admin-content.is-rooms-viewport {
    height: auto;
    overflow: visible;
  }
  .admin-content.is-console-viewport {
    padding: 16px;
  }
}

@media (max-width: 860px) {
  .admin-shell {
    grid-template-columns: 1fr;
  }
  .rail {
    position: sticky;
    top: 0;
    height: auto;
    flex-direction: row;
    padding: 8px 12px;
    border-right: none;
    border-bottom: 1px solid var(--border-subtle);
    gap: 8px;
  }
  .rail-logo {
    margin-bottom: 0;
    flex-shrink: 0;
  }
  .rail-nav {
    flex-direction: row;
    overflow-x: auto;
    justify-content: flex-start;
  }
  .rail-item {
    width: auto;
    height: 36px;
    flex-direction: row;
    padding: 0 10px;
    flex-shrink: 0;
  }
  .rail-footer {
    flex-direction: row;
    width: auto;
    padding-top: 0;
    border-top: none;
    flex-shrink: 0;
  }
  .user-popover {
    left: auto;
    right: 0;
    bottom: auto;
    top: 44px;
  }
  .admin-content {
    padding: 16px;
  }
}
</style>
