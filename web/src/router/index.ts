import { createRouter, createWebHistory } from 'vue-router';

import { apiRequest } from '../api/client';

const LobbyView = () => import('../views/LobbyView.vue');
const ViewerLoginView = () => import('../views/ViewerLoginView.vue');
const ColumnView = () => import('../views/ColumnView.vue');
const RoomView = () => import('../views/RoomView.vue');
const StudioView = () => import('../views/StudioView.vue');
const AdminLoginView = () => import('../views/admin/AdminLoginView.vue');
const AdminLayout = () => import('../views/admin/AdminLayout.vue');
const AdminRoomsView = () => import('../views/admin/AdminRoomsView.vue');
const AdminColumnsView = () => import('../views/admin/AdminColumnsView.vue');
const AdminConsoleView = () => import('../views/admin/AdminConsoleView.vue');
const AdminModerationView = () => import('../views/admin/AdminModerationView.vue');
const AdminStatsView = () => import('../views/admin/AdminStatsView.vue');
const AdminSettingsView = () => import('../views/admin/AdminSettingsView.vue');

export const router = createRouter({
  history: createWebHistory(),
  scrollBehavior(to, _from, savedPosition) {
    // 观看大厅自行精准恢复下滑位置（兼容浏览器后退与页面内「返回大厅」按钮）
    if (to.name === 'lobby') return false;
    if (savedPosition) return savedPosition;
    return { top: 0 };
  },
  routes: [
    { path: '/', name: 'lobby', component: LobbyView },
    { path: '/login', name: 'viewer-login', component: ViewerLoginView },
    { path: '/column/:columnId', name: 'column', component: ColumnView },
    { path: '/room/:roomCode', name: 'room', component: RoomView },
    { path: '/studio/:roomCode', name: 'studio', component: StudioView },
    { path: '/admin/login', name: 'admin-login', component: AdminLoginView },
    {
      path: '/admin',
      component: AdminLayout,
      redirect: '/admin/rooms',
      children: [
        { path: 'rooms', name: 'admin-rooms', component: AdminRoomsView },
        { path: 'columns', name: 'admin-columns', component: AdminColumnsView },
        { path: 'console/:roomId?', name: 'admin-console', component: AdminConsoleView },
        { path: 'moderation', name: 'admin-moderation', component: AdminModerationView },
        { path: 'stats', name: 'admin-stats', component: AdminStatsView },
        { path: 'settings', name: 'admin-settings', component: AdminSettingsView },
      ],
    },
    // 支持未来上线短链域名 live.entlive.com/<房间号> 直接访问房间
    { path: '/:roomCode([A-Za-z0-9_-]{3,32})', name: 'room-short', component: RoomView },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
});

// 微信小程序 <web-view> 携带一次性 wx_ticket 进入时，先静默换取同域 Cookie 会话再清理 URL 参数
router.beforeEach(async (to) => {
  const rawTicket = to.query.wx_ticket;
  const ticket = typeof rawTicket === 'string' ? rawTicket.trim() : '';
  if (!ticket) return true;
  try {
    await apiRequest('/live/auth/wechat/exchange', {
      method: 'POST',
      body: { ticket },
    });
  } catch {
    // 凭证失效或已消费时放行到页面，若已有有效会话可继续观看，否则由页面提示重新进入
  }
  const nextQuery = { ...to.query };
  delete nextQuery.wx_ticket;
  return { path: to.path, query: nextQuery, hash: to.hash, replace: true };
});
