<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';

import { ApiError, apiRequest } from '../../api/client';
import BrandLogo from '../../components/BrandLogo.vue';
import ThemeToggleBtn from '../../components/ThemeToggleBtn.vue';
import { lobbyCache } from '../../composables/useLobbyState';
import { useSiteBrand } from '../../composables/useSiteBrand';
import { useToast } from '../../composables/useToast';

const router = useRouter();
const toast = useToast();
const { siteBrand, loadSiteBrand } = useSiteBrand();

const roleTab = ref<'super' | 'operator'>('super');
const username = ref('admin');
const password = ref('');
const submitting = ref(false);
const errorText = ref('');

function switchTab(tab: 'super' | 'operator') {
  roleTab.value = tab;
  errorText.value = '';
  username.value = tab === 'super' ? 'admin' : '';
  password.value = '';
}

async function handleSubmit() {
  errorText.value = '';
  submitting.value = true;
  try {
    if (roleTab.value === 'super') {
      await apiRequest('/live/admin/login', {
        method: 'POST',
        body: { username: username.value.trim() || 'admin', password: password.value },
      });
      lobbyCache.adminEntry = null;
      toast.success('平台超管登录成功');
      await router.replace('/admin/rooms');
    } else {
      if (!username.value.trim() || !password.value) {
        errorText.value = '请输入场控/助教账号和密码';
        return;
      }
      await apiRequest('/live/operator/login', {
        method: 'POST',
        body: { username: username.value.trim(), password: password.value },
      });
      lobbyCache.adminEntry = null;
      toast.success('场控助教登录成功');
      await router.replace('/admin/console');
    }
  } catch (err) {
    errorText.value = err instanceof ApiError ? err.message : '登录失败，请核对账号密码';
  } finally {
    submitting.value = false;
  }
}

onMounted(() => {
  void loadSiteBrand();
});
</script>

<template>
  <div class="admin-login-page">
    <div class="login-theme-float">
      <ThemeToggleBtn show-label />
    </div>
    <div class="admin-login-card card">
      <div class="head">
        <BrandLogo :name="siteBrand.site_name" :logo-url="siteBrand.logo_url" />
        <p class="head-sub">直播管理与实时控场后台</p>
      </div>

      <div class="role-tabs">
        <button
          type="button"
          class="role-tab"
          :class="{ active: roleTab === 'super' }"
          @click="switchTab('super')"
        >
          平台超管
        </button>
        <button
          type="button"
          class="role-tab"
          :class="{ active: roleTab === 'operator' }"
          @click="switchTab('operator')"
        >
          场控 / 助教
        </button>
      </div>

      <form class="form" @submit.prevent="handleSubmit">
        <div class="field">
          <label>{{ roleTab === 'super' ? '超管账号' : '场控 / 助教账号' }}</label>
          <input
            v-model="username"
            class="input"
            :placeholder="roleTab === 'super' ? '默认 admin' : '请输入超管分配的场控账号'"
          />
        </div>
        <div class="field">
          <label>登录密码</label>
          <input
            v-model="password"
            type="password"
            class="input"
            :placeholder="roleTab === 'super' ? '请输入平台超管密码' : '请输入密码'"
          />
        </div>

        <div v-if="errorText" class="err-box">{{ errorText }}</div>

        <button type="submit" class="btn btn-primary submit-btn" :disabled="submitting">
          {{ submitting ? '登录中...' : roleTab === 'super' ? '以平台超管进入后台' : '以场控/助教进入控场台' }}
        </button>
      </form>

      <div v-if="siteBrand.allow_dev_auth && roleTab === 'operator'" class="dev-tip">
        本地演示场控账号：<code>assistant01</code> / <code>123456</code>
      </div>

      <div class="foot-link">
        <router-link to="/">← 返回观众观看大厅</router-link>
      </div>
    </div>
  </div>
</template>

<style scoped>
.admin-login-page {
  position: relative;
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  background:
    radial-gradient(circle at 30% 20%, rgba(255, 90, 31, 0.14), transparent 50%),
    var(--bg-canvas);
}
.login-theme-float {
  position: fixed;
  top: 20px;
  right: 24px;
  z-index: 20;
}
.admin-login-card {
  width: 100%;
  max-width: 420px;
  padding: 28px;
}
.head {
  margin-bottom: 20px;
}
.head-sub {
  margin: 8px 0 0;
  color: var(--text-secondary);
  font-size: 13px;
}
.role-tabs {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
  padding: 4px;
  border-radius: 10px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  margin-bottom: 18px;
}
.role-tab {
  padding: 8px;
  border-radius: 7px;
  border: none;
  background: transparent;
  color: var(--text-secondary);
  font-size: 13px;
  font-weight: 600;
}
.role-tab.active {
  background: var(--bg-surface);
  color: var(--text-primary);
  box-shadow: var(--shadow-card);
}
.form {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.submit-btn {
  width: 100%;
  padding: 10px 16px;
}
.err-box {
  padding: 8px 12px;
  border-radius: 8px;
  background: var(--danger-soft);
  border: 1px solid rgba(239, 68, 68, 0.35);
  color: var(--danger-text);
  font-size: 12px;
}
.dev-tip {
  margin-top: 14px;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--sky-soft);
  border: 1px solid var(--pill-assistant-border);
  font-size: 12px;
  color: var(--pill-assistant-text);
}
.foot-link {
  margin-top: 18px;
  text-align: center;
  font-size: 12px;
  color: var(--text-muted);
}
.foot-link a:hover {
  color: var(--text-primary);
}
</style>
