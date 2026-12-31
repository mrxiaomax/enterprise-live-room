<script setup lang="ts">
import { computed, inject, onMounted, ref, type Ref } from 'vue';

import { ApiError, apiRequest, uploadLiveImage } from '../../api/client';
import BrandLogo from '../../components/BrandLogo.vue';
import DarkSelect, { type DarkSelectOption } from '../../components/DarkSelect.vue';
import { useSiteBrand } from '../../composables/useSiteBrand';
import { useToast } from '../../composables/useToast';
import type { AdminActor, LiveCompanyAccountItem, LiveOperatorItem } from '../../types';

const toast = useToast();
const { applySiteBrand } = useSiteBrand();
const adminActor = inject<Ref<AdminActor | null>>('adminActor', ref(null));
const isSuper = computed(() => adminActor.value?.role === 'super');

const brandForm = ref({
  site_name: '星火企业直播间',
  site_subtitle: '企业专属高清直播与培训平台',
  logo_url: '',
});
const savingBrand = ref(false);
const loading = ref(true);
const opBusy = ref(false);

const operators = ref<LiveOperatorItem[]>([]);
const companyAccounts = ref<LiveCompanyAccountItem[]>([]);
const showOpModal = ref(false);
const opForm = ref({
  username: '',
  display_name: '',
  badge_label: '助教' as '主持人' | '助教',
});

const badgeOptions: DarkSelectOption<'主持人' | '助教'>[] = [
  { value: '助教', label: '助教' },
  { value: '主持人', label: '主持人' },
];

const companyAccountOptions = computed<DarkSelectOption<string>[]>(() =>
  companyAccounts.value.map((acc) => {
    const roleLabel = acc.account_type === 'main' ? '主账号' : '子账号';
    const statusHint = acc.is_super
      ? `${roleLabel} · 已有超管权限`
      : acc.already_operator
        ? `${roleLabel} · 已授权`
        : roleLabel;
    return {
      value: acc.username,
      label: `${acc.display_name}（${acc.username}）`,
      hint: statusHint,
      disabled: acc.is_super || acc.already_operator,
    };
  }),
);

function onSelectCompanyAccount(username: string) {
  const matched = companyAccounts.value.find((a) => a.username === username);
  if (matched) {
    opForm.value.display_name = matched.display_name;
  }
}

function openGrantModal() {
  const firstAvailable = companyAccounts.value.find((a) => !a.is_super && !a.already_operator);
  opForm.value = {
    username: firstAvailable?.username ?? '',
    display_name: firstAvailable?.display_name ?? '',
    badge_label: '助教',
  };
  showOpModal.value = true;
}

async function loadAll() {
  loading.value = true;
  try {
    if (isSuper.value) {
      const [sData, oData, aData] = await Promise.all([
        apiRequest<{ site_name: string; site_subtitle: string; logo_url: string | null }>('/live/admin/site'),
        apiRequest<{ operators: LiveOperatorItem[] }>('/live/admin/operators'),
        apiRequest<{ accounts: LiveCompanyAccountItem[] }>('/live/admin/company-accounts'),
      ]);
      brandForm.value = {
        site_name: sData.site_name,
        site_subtitle: sData.site_subtitle,
        logo_url: sData.logo_url ?? '',
      };
      operators.value = oData.operators;
      companyAccounts.value = aData.accounts;
    } else {
      const sData = await apiRequest<{ site_name: string; site_subtitle: string; logo_url: string | null }>('/live/admin/site');
      brandForm.value = {
        site_name: sData.site_name,
        site_subtitle: sData.site_subtitle,
        logo_url: sData.logo_url ?? '',
      };
    }
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : '加载配置失败');
  } finally {
    loading.value = false;
  }
}

async function onLogoUpload(ev: Event) {
  const file = (ev.target as HTMLInputElement).files?.[0];
  if (!file) return;
  try {
    const res = await uploadLiveImage(file);
    brandForm.value.logo_url = res.media_url;
    toast.success('Logo 上传成功');
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : '上传失败');
  } finally {
    (ev.target as HTMLInputElement).value = '';
  }
}

async function saveBrand() {
  if (!brandForm.value.site_name.trim()) {
    toast.error('站点名称不能为空');
    return;
  }
  savingBrand.value = true;
  try {
    const saved = await apiRequest<{ site_name: string; site_subtitle: string; logo_url: string | null }>(
      '/live/admin/site',
      {
        method: 'PUT',
        body: {
          site_name: brandForm.value.site_name.trim(),
          site_subtitle: brandForm.value.site_subtitle.trim(),
          logo_url: brandForm.value.logo_url.trim() || null,
        },
      },
    );
    applySiteBrand(saved);
    toast.success('站点品牌配置已保存生效');
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : '保存失败');
  } finally {
    savingBrand.value = false;
  }
}

async function createOperator() {
  if (opBusy.value) return;
  if (!opForm.value.username.trim() || !opForm.value.display_name.trim()) {
    toast.error('请先选择要授权的企业内账号并确认显示名称');
    return;
  }
  opBusy.value = true;
  try {
    await apiRequest('/live/admin/operators', {
      method: 'POST',
      body: {
        username: opForm.value.username.trim(),
        display_name: opForm.value.display_name.trim(),
        badge_label: opForm.value.badge_label,
      },
    });
    showOpModal.value = false;
    opForm.value = { username: '', display_name: '', badge_label: '助教' };
    toast.success('已授权该企业账号为场控/助教');
    await loadAll();
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : '授权失败');
  } finally {
    opBusy.value = false;
  }
}

async function toggleOperator(op: LiveOperatorItem) {
  if (opBusy.value) return;
  if (op.active && !window.confirm(`确认停用场控账号「${op.display_name}（${op.username}）」吗？停用后该账号将立即失去控场台权限。`)) {
    return;
  }
  opBusy.value = true;
  try {
    await apiRequest(`/live/admin/operators/${op.id}`, {
      method: 'PUT',
      body: { active: !op.active },
    });
    toast.success(!op.active ? '已启用该账号' : '已停用并强制下线');
    await loadAll();
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : '更新失败');
  } finally {
    opBusy.value = false;
  }
}

async function deleteOperator(op: LiveOperatorItem) {
  if (opBusy.value) return;
  if (!window.confirm(`确认删除场控账号「${op.username}」吗？`)) return;
  opBusy.value = true;
  try {
    await apiRequest(`/live/admin/operators/${op.id}`, { method: 'DELETE' });
    toast.success('账号已删除');
    await loadAll();
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : '删除失败');
  } finally {
    opBusy.value = false;
  }
}

onMounted(() => {
  void loadAll();
});
</script>

<template>
  <div class="tm-page">
    <div class="page-head">
      <div>
        <h1>{{ isSuper ? '场控账号与站点品牌' : '站点品牌配置' }}</h1>
        <p class="page-sub">
          {{ isSuper ? '自定义站点名称与 Logo，授权企业内成员进入实时控场台' : '自定义直播站点名称、副标题与 Logo' }}
        </p>
      </div>
    </div>

    <div class="settings-grid" :class="{ 'is-single': !isSuper }">
      <!-- 站点品牌 -->
      <section class="card panel">
        <h2>站点品牌配置</h2>
        <div class="brand-preview-box">
          <BrandLogo
            :name="brandForm.site_name || '星火企业直播间'"
            :subtitle="brandForm.site_subtitle"
            :logo-url="brandForm.logo_url || null"
          />
        </div>
        <div class="form-stack">
          <div class="field">
            <label>站点名称（默认：星火企业直播间）</label>
            <input v-model="brandForm.site_name" class="input" />
          </div>
          <div class="field">
            <label>站点副标题</label>
            <input v-model="brandForm.site_subtitle" class="input" />
          </div>
          <div class="field">
            <label>站点 Logo URL（支持上传或留空使用默认火焰图标）</label>
            <div class="logo-input-row">
              <input v-model="brandForm.logo_url" class="input" style="flex: 1; min-width: 0;" placeholder="https://... 或上传图片" />
              <label class="btn btn-sm" style="flex-shrink: 0; white-space: nowrap;">
                上传
                <input type="file" accept="image/*" hidden @change="onLogoUpload" />
              </label>
            </div>
          </div>
          <button class="btn btn-primary" :disabled="savingBrand" @click="saveBrand">
            {{ savingBrand ? '保存中...' : '保存站点品牌' }}
          </button>
        </div>
      </section>

      <!-- 场控/助教账号管理（仅平台超管可见） -->
      <section v-if="isSuper" class="card panel">
        <div class="panel-top">
          <h2>场控 / 助教账号 ({{ operators.length }})</h2>
          <button class="btn btn-primary btn-sm" @click="openGrantModal">+ 授权场控/助教</button>
        </div>

        <div class="table-scroll">
          <table class="data-table">
            <thead>
              <tr>
                <th>账号 / 显示名称</th>
                <th>默认徽章</th>
                <th>状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="loading">
                <td colspan="4" style="text-align: center; padding: 28px; color: var(--text-muted);">加载中...</td>
              </tr>
              <tr v-else-if="!operators.length">
                <td colspan="4" style="text-align: center; padding: 28px; color: var(--text-muted);">暂无场控/助教账号</td>
              </tr>
              <tr v-for="op in operators" :key="op.id">
                <td>
                  <div style="font-weight: 600;">{{ op.display_name }}</div>
                  <div style="font-size: 12px; color: var(--text-muted);">{{ op.username }}</div>
                </td>
                <td>
                  <span class="pill" :class="op.badge_label === '主持人' ? 'pill-host' : 'pill-assistant'">
                    {{ op.badge_label }}
                  </span>
                </td>
                <td>
                  <span class="pill" :class="op.active ? 'pill-replay' : 'pill-ended'">
                    {{ op.active ? '启用中' : '已停用' }}
                  </span>
                </td>
                <td>
                  <div style="display: flex; gap: 6px; white-space: nowrap;">
                    <button class="btn btn-sm" :disabled="opBusy" @click="toggleOperator(op)">{{ op.active ? '停用' : '启用' }}</button>
                    <button class="btn btn-danger btn-sm" :disabled="opBusy" @click="deleteOperator(op)">删除</button>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </div>

    <!-- 授权企业内账号为场控弹窗 -->
    <div v-if="showOpModal" class="modal-backdrop" @click.self="showOpModal = false">
      <div class="modal-panel" style="max-width: 460px;">
        <div class="modal-header">
          <h3>授权企业内账号为场控 / 助教</h3>
          <button class="btn btn-ghost btn-sm" @click="showOpModal = false">✕</button>
        </div>
        <div class="modal-body form-stack">
          <div class="field">
            <label>选择企业内账号 *</label>
            <DarkSelect
              v-model="opForm.username"
              :options="companyAccountOptions"
              placeholder="请选择要授权的企业账号"
              @change="onSelectCompanyAccount"
            />
          </div>
          <div class="field">
            <label>直播间显示名称 *</label>
            <input v-model="opForm.display_name" class="input" placeholder="如：官方助教-李明" />
          </div>
          <div class="field">
            <label>发言徽章</label>
            <DarkSelect v-model="opForm.badge_label" :options="badgeOptions" />
          </div>
          <p class="grant-tip">
            授权后该成员使用现有系统账号登录直播间，即可在顶部直接进入「控场台」（无需单独设置密码）；停用或删除后立即失效。
          </p>
        </div>
        <div class="modal-footer">
          <button class="btn" @click="showOpModal = false">取消</button>
          <button class="btn btn-primary" :disabled="opBusy || !opForm.username" @click="createOperator">
            {{ opBusy ? '授权中...' : '确认授权' }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.tm-page {
  max-width: 1180px;
  margin: 0 auto;
}
.page-head {
  margin-bottom: 20px;
}
.page-head h1 {
  margin: 0 0 4px;
  font-size: 20px;
  font-weight: 700;
}
.page-sub {
  margin: 0;
  color: var(--text-muted);
  font-size: 13px;
}
.settings-grid {
  display: grid;
  grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.1fr);
  gap: 18px;
  align-items: start;
}
.settings-grid.is-single {
  grid-template-columns: minmax(0, 640px);
}
.panel {
  padding: 20px;
  min-width: 0;
  max-width: 100%;
}
.panel h2 {
  margin: 0 0 14px;
  font-size: 16px;
}
.panel-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 14px;
}
.logo-input-row {
  display: flex;
  gap: 8px;
  align-items: center;
  min-width: 0;
}
.table-scroll {
  overflow-x: auto;
  max-width: 100%;
}
.panel-top h2 {
  margin: 0;
}
.brand-preview-box {
  padding: 14px;
  border-radius: 10px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  margin-bottom: 16px;
}
.form-stack {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.grant-tip {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-muted);
}
@media (max-width: 960px) {
  .settings-grid {
    grid-template-columns: 1fr;
  }
}
</style>
