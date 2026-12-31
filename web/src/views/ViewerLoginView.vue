<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import QRCode from 'qrcode';

import { ApiError, apiRequest, formatDateTime } from '../api/client';
import BrandLogo from '../components/BrandLogo.vue';
import ThemeToggleBtn from '../components/ThemeToggleBtn.vue';
import { clearLobbyCache } from '../composables/useLobbyState';
import { useSiteBrand } from '../composables/useSiteBrand';
import { useToast } from '../composables/useToast';
import { buildWechatOaStartUrl, isWechatBrowser } from '../composables/useWechatShare';

const route = useRoute();
const router = useRouter();
const toast = useToast();
const { siteBrand, loadSiteBrand } = useSiteBrand();

const username = ref('');
const password = ref('');
const submitting = ref(false);
const inWechat = isWechatBrowser();
const oaQrDataUrl = ref('');

function resolveInitialError(): string {
  if (route.query.kicked === '1') {
    return '该账号已在另一台设备登录，当前设备已下线，请重新登录';
  }
  const oaErr = typeof route.query.oa_error === 'string' ? route.query.oa_error : '';
  if (oaErr === 'declined') return '您取消了微信授权，可点击下方按钮重新一键进入，或使用系统账号登录';
  if (oaErr === 'expired') return '微信授权已过期，请点击下方按钮重新进入';
  if (oaErr === 'not_public') return '该场直播仅限内部系统账号观看，请使用系统账号登录';
  if (oaErr === 'failed' || oaErr === 'unavailable') return '微信授权暂时不可用，请重试或使用系统账号登录';
  return '';
}

const errorText = ref(resolveInitialError());

interface RoomPublicPreview {
  room_code: string;
  title: string;
  speaker_name: string;
  description: string;
  cover_url: string | null;
  scheduled_start_at: string;
  effective_status: string;
  visibility_mode?: string;
  is_public?: boolean;
  wechat_oa_enabled?: boolean;
}
const previewRoom = ref<RoomPublicPreview | null>(null);
const canUseWechatOa = computed(() =>
  Boolean(previewRoom.value?.is_public && previewRoom.value?.wechat_oa_enabled),
);

function startWechatOaLogin() {
  if (!previewRoom.value) return;
  window.location.href = buildWechatOaStartUrl(previewRoom.value.room_code, redirectPath.value);
}

const redirectPath = computed(() => {
  const raw = typeof route.query.redirect === 'string' ? route.query.redirect : '/';
  return raw.startsWith('/') && !raw.startsWith('//') ? raw : '/';
});

const devQuickAccounts = [
  { label: '星火直播主账号', username: 'demo-boss', password: 'Password123!' },
  { label: '星火直播子账号', username: 'demo-sales', password: 'Password123!' },
  { label: '星火制造(其他企业)', username: 'demo-partner', password: 'Password123!' },
  { label: '体验号', username: 'demo-trial', password: 'Password123!' },
  { label: '演示号', username: 'demo-sandbox', password: 'Password123!' },
];

function fillDevAccount(u: string, p: string) {
  username.value = u;
  password.value = p;
}

async function handleLogin() {
  errorText.value = '';
  if (!username.value.trim() || !password.value) {
    errorText.value = '请输入系统账号和密码';
    return;
  }
  submitting.value = true;
  try {
    await apiRequest('/live/auth/login', {
      method: 'POST',
      body: { username: username.value.trim(), password: password.value },
    });
    clearLobbyCache();
    toast.success('登录成功，欢迎进入直播间');
    await router.replace(redirectPath.value);
  } catch (err) {
    errorText.value = err instanceof ApiError ? err.message : '登录失败，请稍后重试';
  } finally {
    submitting.value = false;
  }
}

onMounted(async () => {
  await loadSiteBrand();
  // 如果是从直播间分享链接跳过来，展示该场次预告卡片
  const redirectPathname = redirectPath.value.split('?')[0]?.split('#')[0] ?? '/';
  const match = /^\/(?:room\/)?([A-Za-z0-9_-]{3,32})$/.exec(redirectPathname);
  if (match && match[1] && !['login', 'admin', 'column'].includes(match[1])) {
    try {
      const data = await apiRequest<{ room: RoomPublicPreview }>(`/live/rooms/${encodeURIComponent(match[1])}/public`);
      previewRoom.value = data.room;
      if (data.room.is_public && data.room.wechat_oa_enabled && !inWechat) {
        const roomUrl = `${window.location.origin}/room/${encodeURIComponent(data.room.room_code)}`;
        oaQrDataUrl.value = await QRCode.toDataURL(roomUrl, { width: 220, margin: 1 }).catch(() => '');
      }
    } catch {
      // ignore
    }
  }
});
</script>

<template>
  <div class="login-page">
    <header class="login-topbar">
      <BrandLogo
        :name="siteBrand.site_name"
        :logo-url="siteBrand.logo_url"
        :subtitle="siteBrand.site_subtitle"
      />
      <ThemeToggleBtn show-label />
    </header>

    <main class="login-shell">
      <section class="login-showcase">
        <template v-if="previewRoom">
          <div class="showcase-tag">
            <span
              class="pill"
              :class="{
                'pill-live': previewRoom.effective_status === 'live',
                'pill-preview': previewRoom.effective_status === 'preview',
                'pill-replay': previewRoom.effective_status === 'replay',
                'pill-ended': previewRoom.effective_status === 'ended',
              }"
            >
              <span v-if="previewRoom.effective_status === 'live'" class="live-dot" />
              {{
                previewRoom.effective_status === 'live'
                  ? '正在直播'
                  : previewRoom.effective_status === 'replay'
                    ? '精彩回放'
                    : previewRoom.effective_status === 'ended'
                      ? '直播已结束'
                      : '开播预告'
              }}
            </span>
            <span class="room-code-chip tabular-nums">房间号 {{ previewRoom.room_code }}</span>
          </div>
          <h1 class="showcase-title">{{ previewRoom.title }}</h1>
          <p v-if="previewRoom.speaker_name" class="showcase-meta">主讲人：{{ previewRoom.speaker_name }}</p>
          <p class="showcase-meta">开播时间：{{ formatDateTime(previewRoom.scheduled_start_at) }}</p>
          <p v-if="previewRoom.description" class="showcase-desc">{{ previewRoom.description }}</p>
          <div v-if="previewRoom.cover_url" class="showcase-cover">
            <img :src="previewRoom.cover_url" :alt="previewRoom.title" />
          </div>
        </template>

        <template v-else>
          <div class="showcase-kicker">ENTERPRISE LIVE CINEMA</div>
          <h1 class="showcase-title">{{ siteBrand.site_name }}</h1>
          <p class="showcase-desc">
            面向企业全员与合作伙伴的高清直播与培训平台。支持线上宣讲、产品发布、课程培训与高清回放，独立直播会话登录，不影响 PC 客户端与手机 App 在线状态。
          </p>
          <div class="feature-grid">
            <div class="feature-tile">
              <div class="feature-title">单设备无冲突</div>
              <div class="feature-sub">使用现有系统账号登录，绝不挤掉 PC 与手机端在线态</div>
            </div>
            <div class="feature-tile">
              <div class="feature-title">准时同步开播</div>
              <div class="feature-sub">横竖屏高清影院体验，实时弹幕与公屏互动</div>
            </div>
            <div class="feature-tile">
              <div class="feature-title">专栏与回放</div>
              <div class="feature-sub">系统化系列专栏沉淀，随时支持倍速回看复习</div>
            </div>
          </div>
        </template>
      </section>

      <section class="login-card card">
        <div v-if="canUseWechatOa" class="wechat-entry-box">
          <template v-if="inWechat">
            <div class="wechat-entry-head">
              <span class="wechat-entry-badge">微信观众快速入场</span>
              <p>授权微信头像与昵称即可直接观看本场公开直播</p>
            </div>
            <button type="button" class="btn wechat-oa-btn" @click="startWechatOaLogin">
              微信一键授权进入直播间
            </button>
          </template>
          <template v-else-if="oaQrDataUrl">
            <div class="wechat-qr-row">
              <img :src="oaQrDataUrl" alt="微信扫码观看直播" class="wechat-qr-img" />
              <div class="wechat-qr-info">
                <span class="wechat-entry-badge">外部观众免注册</span>
                <div class="wechat-qr-title">手机微信扫一扫直接观看</div>
                <p>微信内打开将自动授权昵称头像并进入直播间，无需系统账号</p>
              </div>
            </div>
          </template>
          <div class="login-divider"><span>或使用系统账号登录</span></div>
        </div>

        <div class="card-head">
          <h2>系统账号登录</h2>
          <p>支持主账号、子账号、体验号与演示号直接登录观看</p>
        </div>

        <form class="login-form" @submit.prevent="handleLogin">
          <div class="field">
            <label for="viewer-username">系统账号</label>
            <input
              id="viewer-username"
              v-model="username"
              class="input"
              placeholder="请输入您的系统账号"
              autocomplete="username"
            />
          </div>
          <div class="field">
            <label for="viewer-password">登录密码</label>
            <input
              id="viewer-password"
              v-model="password"
              type="password"
              class="input"
              placeholder="请输入登录密码"
              autocomplete="current-password"
            />
          </div>

          <div v-if="errorText" class="error-banner">{{ errorText }}</div>

          <button type="submit" class="btn btn-primary submit-btn" :disabled="submitting">
            {{ submitting ? '正在验证账号...' : '登录进入直播间' }}
          </button>

          <p class="login-hint">
            直播间采用单设备登录（同账号在新设备登录将自动顶掉旧设备），与 PC 客户端 / 手机 App 独立，不影响客户端在线态。
          </p>
        </form>

        <div v-if="siteBrand.allow_dev_auth" class="dev-box">
          <div class="dev-title">本地验收快捷账号（点击一键填充）</div>
          <div class="dev-chips">
            <button
              v-for="acc in devQuickAccounts"
              :key="acc.username"
              type="button"
              class="dev-chip"
              @click="fillDevAccount(acc.username, acc.password)"
            >
              {{ acc.label }}
            </button>
          </div>
        </div>
      </section>
    </main>
  </div>
</template>

<style scoped>
.login-page {
  min-height: 100vh;
  background:
    radial-gradient(ellipse 70% 50% at 15% 15%, rgba(255, 90, 31, 0.14), transparent 60%),
    radial-gradient(ellipse 60% 50% at 85% 85%, rgba(56, 189, 248, 0.1), transparent 60%),
    var(--bg-canvas);
  display: flex;
  flex-direction: column;
}
.login-topbar {
  max-width: 1200px;
  width: 100%;
  margin: 0 auto;
  padding: 20px 24px;
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.login-shell {
  flex: 1;
  max-width: 1120px;
  width: 100%;
  margin: 0 auto;
  padding: 24px 24px 48px;
  display: grid;
  grid-template-columns: 1.15fr 0.85fr;
  gap: 44px;
  align-items: center;
}
.showcase-kicker {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.16em;
  color: var(--accent);
  margin-bottom: 12px;
}
.showcase-tag {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 14px;
}
.room-code-chip {
  font-size: 12px;
  color: var(--text-secondary);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  padding: 3px 10px;
  border-radius: 999px;
}
.showcase-title {
  margin: 0 0 14px;
  font-size: 32px;
  line-height: 1.25;
  font-weight: 700;
}
.showcase-meta {
  margin: 0 0 6px;
  font-size: 14px;
  color: var(--text-secondary);
}
.showcase-desc {
  margin: 10px 0 22px;
  color: var(--text-secondary);
  font-size: 14px;
  line-height: 1.7;
}
.showcase-cover {
  border-radius: 14px;
  overflow: hidden;
  border: 1px solid var(--border-subtle);
  max-height: 260px;
}
.showcase-cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.feature-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 12px;
  margin-top: 24px;
}
.feature-tile {
  padding: 14px;
  border-radius: 12px;
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  box-shadow: var(--shadow-card);
}
.feature-title {
  font-weight: 600;
  font-size: 13px;
  margin-bottom: 4px;
}
.feature-sub {
  font-size: 12px;
  color: var(--text-muted);
  line-height: 1.5;
}
.login-card {
  padding: 28px;
}
.card-head h2 {
  margin: 0 0 6px;
  font-size: 20px;
}
.card-head p {
  margin: 0 0 22px;
  font-size: 13px;
  color: var(--text-secondary);
}
.login-form {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.submit-btn {
  width: 100%;
  padding: 11px 16px;
  font-size: 14px;
}
.error-banner {
  padding: 9px 12px;
  border-radius: 8px;
  background: var(--danger-soft);
  border: 1px solid rgba(239, 68, 68, 0.35);
  color: var(--danger-text);
  font-size: 12px;
}
.login-hint {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
  text-align: center;
}
.dev-box {
  margin-top: 20px;
  padding-top: 16px;
  border-top: 1px dashed var(--border-strong);
}
.dev-title {
  font-size: 12px;
  color: var(--text-secondary);
  margin-bottom: 10px;
}
.dev-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.dev-chip {
  padding: 5px 10px;
  border-radius: 999px;
  border: 1px solid var(--border-strong);
  background: var(--bg-subtle);
  color: var(--text-secondary);
  font-size: 12px;
}
.dev-chip:hover {
  border-color: var(--accent);
  color: var(--accent-text);
}
.wechat-entry-box {
  margin-bottom: 18px;
}
.wechat-entry-head {
  margin-bottom: 12px;
}
.wechat-entry-head p {
  margin: 6px 0 0;
  font-size: 13px;
  color: var(--text-secondary);
}
.wechat-entry-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 10px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 700;
  color: #07c160;
  background: rgba(7, 193, 96, 0.14);
}
.wechat-oa-btn {
  width: 100%;
  height: 44px;
  border: none;
  border-radius: 10px;
  background: #07c160;
  color: #fff;
  font-size: 15px;
  font-weight: 700;
  cursor: pointer;
}
.wechat-oa-btn:hover {
  background: #06ad56;
}
.wechat-qr-row {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 12px;
  border-radius: 12px;
  border: 1px solid rgba(7, 193, 96, 0.28);
  background: rgba(7, 193, 96, 0.06);
}
.wechat-qr-img {
  width: 96px;
  height: 96px;
  border-radius: 8px;
  background: #fff;
  padding: 4px;
  flex-shrink: 0;
}
.wechat-qr-info {
  min-width: 0;
}
.wechat-qr-title {
  margin-top: 6px;
  font-size: 15px;
  font-weight: 700;
  color: var(--text-primary);
}
.wechat-qr-info p {
  margin: 4px 0 0;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--text-secondary);
}
.login-divider {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 16px;
  color: var(--text-muted);
  font-size: 12px;
}
.login-divider::before,
.login-divider::after {
  content: '';
  flex: 1;
  height: 1px;
  background: var(--border-subtle);
}
@media (max-width: 900px) {
  .login-shell {
    grid-template-columns: 1fr;
    gap: 24px;
  }
  .feature-grid {
    grid-template-columns: 1fr;
  }
  .showcase-title {
    font-size: 24px;
  }
}
</style>
