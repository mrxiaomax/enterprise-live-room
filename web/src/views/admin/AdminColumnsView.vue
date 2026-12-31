<script setup lang="ts">
import { onMounted, ref } from 'vue';

import { ApiError, apiRequest, uploadLiveImage } from '../../api/client';
import DarkSelect, { type DarkSelectOption } from '../../components/DarkSelect.vue';
import { withFromQuery } from '../../composables/useBackNavigation';
import { useToast } from '../../composables/useToast';
import type { LiveColumnItem } from '../../types';

const toast = useToast();
const columns = ref<LiveColumnItem[]>([]);
const loading = ref(true);

const showModal = ref(false);
const editingId = ref<string | null>(null);
const saving = ref(false);
const form = ref({
  title: '',
  description: '',
  cover_url: '',
  sort_order: 0,
  status: 'published' as 'draft' | 'published' | 'archived',
});

const statusOptions: DarkSelectOption<'draft' | 'published' | 'archived'>[] = [
  { value: 'published', label: '已发布' },
  { value: 'draft', label: '草稿' },
  { value: 'archived', label: '已归档' },
];

async function loadColumns() {
  loading.value = true;
  try {
    const data = await apiRequest<{ columns: LiveColumnItem[] }>('/live/admin/columns');
    columns.value = data.columns;
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : '加载专栏失败');
  } finally {
    loading.value = false;
  }
}

function openCreate() {
  editingId.value = null;
  form.value = { title: '', description: '', cover_url: '', sort_order: 0, status: 'published' };
  showModal.value = true;
}

function openEdit(col: LiveColumnItem) {
  editingId.value = col.id;
  form.value = {
    title: col.title,
    description: col.description,
    cover_url: col.cover_url ?? '',
    sort_order: col.sort_order,
    status: col.status ?? 'published',
  };
  showModal.value = true;
}

async function uploadCover(ev: Event) {
  const file = (ev.target as HTMLInputElement).files?.[0];
  if (!file) return;
  try {
    const res = await uploadLiveImage(file);
    form.value.cover_url = res.media_url;
    toast.success('专栏封面上传成功');
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : '上传失败');
  } finally {
    (ev.target as HTMLInputElement).value = '';
  }
}

async function saveColumn() {
  if (!form.value.title.trim()) {
    toast.error('请输入专栏名称');
    return;
  }
  saving.value = true;
  try {
    const payload = {
      title: form.value.title.trim(),
      description: form.value.description.trim(),
      cover_url: form.value.cover_url.trim() || null,
      sort_order: Number(form.value.sort_order) || 0,
      status: form.value.status,
    };
    if (editingId.value) {
      await apiRequest(`/live/admin/columns/${editingId.value}`, { method: 'PUT', body: payload });
    } else {
      await apiRequest('/live/admin/columns', { method: 'POST', body: payload });
    }
    toast.success('专栏已保存');
    showModal.value = false;
    await loadColumns();
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : '保存失败');
  } finally {
    saving.value = false;
  }
}

const deletingId = ref<string | null>(null);

async function deleteColumn(col: LiveColumnItem) {
  if (deletingId.value) return;
  if (!window.confirm(`确认删除专栏「${col.title}」吗？原关联场次将转为单场直播，不会被删除。`)) return;
  deletingId.value = col.id;
  try {
    await apiRequest(`/live/admin/columns/${col.id}`, { method: 'DELETE' });
    toast.success('专栏已删除');
    await loadColumns();
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : '删除失败');
  } finally {
    deletingId.value = null;
  }
}

onMounted(() => {
  void loadColumns();
});
</script>

<template>
  <div class="tm-page">
    <div class="tm-head">
      <div>
        <h1>系列专栏</h1>
        <p class="tm-sub">将多场直播聚合为专题课程，在大厅统一展示</p>
      </div>
      <button class="btn btn-primary" @click="openCreate">+ 新建专栏</button>
    </div>

    <div v-if="loading" class="card tm-empty">正在加载专栏...</div>
    <div v-else-if="!columns.length" class="card tm-empty">暂无系列专栏，点击右上角创建第一个专栏</div>
    <div v-else class="col-grid">
      <article v-for="col in columns" :key="col.id" class="card col-card">
        <div
          class="col-cover"
          :style="col.cover_url ? { backgroundImage: `url(${col.cover_url})` } : undefined"
        >
          <span v-if="!col.cover_url" class="col-cover-fallback">{{ col.title.slice(0, 2) }}</span>
          <span class="pill col-status" :class="col.status === 'published' ? 'pill-replay' : 'pill-ended'">
            {{ col.status === 'published' ? '已发布' : col.status === 'draft' ? '草稿' : '已归档' }}
          </span>
        </div>
        <div class="col-body">
          <div class="col-title-row">
            <h3>{{ col.title }}</h3>
            <span class="col-order tabular-nums">排序 {{ col.sort_order }}</span>
          </div>
          <p class="col-desc">{{ col.description || '暂无专栏简介' }}</p>
          <div class="col-actions">
            <button class="btn btn-sm" @click="openEdit(col)">编辑</button>
            <a :href="withFromQuery(`/column/${col.id}`, '/admin/columns')" target="_blank" class="btn btn-sm">预览 ↗</a>
            <button class="btn btn-ghost btn-sm col-del-btn" :disabled="deletingId === col.id" @click="deleteColumn(col)">删除</button>
          </div>
        </div>
      </article>
    </div>

    <div v-if="showModal" class="modal-backdrop" @click.self="showModal = false">
      <div class="modal-panel" style="max-width: 520px;">
        <div class="modal-header">
          <h3>{{ editingId ? '编辑专栏' : '新建专栏' }}</h3>
          <button class="btn btn-ghost btn-sm" @click="showModal = false">✕</button>
        </div>
        <div class="modal-body" style="display: flex; flex-direction: column; gap: 14px;">
          <div class="field">
            <label>专栏名称 *</label>
            <input v-model="form.title" class="input" placeholder="如：AI 销冠特训营" />
          </div>
          <div class="field">
            <label>专栏简介</label>
            <textarea v-model="form.description" class="textarea" placeholder="简要介绍该系列专栏内容" />
          </div>
          <div class="field">
            <label>封面图 URL</label>
            <div style="display: flex; gap: 8px;">
              <input v-model="form.cover_url" class="input" placeholder="图片链接或点击上传" />
              <label class="btn btn-sm">
                上传
                <input type="file" accept="image/*" hidden @change="uploadCover" />
              </label>
            </div>
          </div>
          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px;">
            <div class="field">
              <label>排序（越小越靠前）</label>
              <input v-model.number="form.sort_order" type="number" class="input" />
            </div>
            <div class="field">
              <label>状态</label>
              <DarkSelect v-model="form.status" :options="statusOptions" />
            </div>
          </div>
        </div>
        <div class="modal-footer">
          <button class="btn" @click="showModal = false">取消</button>
          <button class="btn btn-primary" :disabled="saving" @click="saveColumn">保存</button>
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
.tm-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 22px;
}
.tm-head h1 {
  margin: 0 0 4px;
  font-size: 20px;
  font-weight: 700;
}
.tm-sub {
  margin: 0;
  color: var(--text-muted);
  font-size: 13px;
}
.tm-empty {
  padding: 52px 24px;
  text-align: center;
  color: var(--text-muted);
}
.col-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
  gap: 16px;
}
.col-card {
  overflow: hidden;
  display: flex;
  flex-direction: column;
  transition: border-color 0.15s ease, transform 0.15s ease;
}
.col-card:hover {
  border-color: var(--border-strong);
  transform: translateY(-2px);
}
.col-cover {
  position: relative;
  height: 136px;
  background: linear-gradient(135deg, var(--accent-soft), var(--sky-soft));
  background-size: cover;
  background-position: center;
  display: flex;
  align-items: center;
  justify-content: center;
}
.col-cover-fallback {
  font-size: 26px;
  font-weight: 700;
  color: var(--accent-text);
  opacity: 0.7;
}
.col-status {
  position: absolute;
  top: 10px;
  right: 10px;
  backdrop-filter: blur(6px);
}
.col-body {
  padding: 14px 16px 16px;
  display: flex;
  flex-direction: column;
  flex: 1;
  gap: 8px;
}
.col-title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.col-title-row h3 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
}
.col-order {
  font-size: 11px;
  color: var(--text-muted);
  white-space: nowrap;
}
.col-desc {
  margin: 0;
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.5;
  flex: 1;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.col-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--border-subtle);
}
.col-del-btn {
  margin-left: auto;
  color: var(--danger-text);
}
.col-del-btn:hover:not(:disabled) {
  background: var(--danger-soft);
}
</style>
