<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';

import { ApiError, apiRequest, formatDateTime } from '../../api/client';
import DarkSelect, { type DarkSelectOption } from '../../components/DarkSelect.vue';
import { useToast } from '../../composables/useToast';
import type { AdminLiveRoom, LiveBanItem, SensitiveWordItem } from '../../types';

const toast = useToast();
const rooms = ref<AdminLiveRoom[]>([]);
const words = ref<SensitiveWordItem[]>([]);
const builtinWords = ref<string[]>([]);
const builtinEnabled = ref(true);
const aiModerationEnabled = ref(true);
const aiModerationLevel = ref<'loose' | 'standard' | 'strict'>('standard');
const aiModerationRules = ref('');
const aiAvailable = ref(true);
const aiModerationModel = ref('qwen3.8-flash');
const savingAiConfig = ref(false);
const bans = ref<LiveBanItem[]>([]);
const loading = ref(true);
const addingWords = ref(false);
const busyId = ref<string | null>(null);

const activeTab = ref<'words' | 'bans'>('words');
const newWordScope = ref<'global' | 'room'>('global');
const newWordRoomId = ref('');
const newWordsText = ref('');

const wordScopeOptions: DarkSelectOption<'global' | 'room'>[] = [
  { value: 'global', label: '全局词库' },
  { value: 'room', label: '单场词库' },
];

const aiLevelOptions: DarkSelectOption<'loose' | 'standard' | 'strict'>[] = [
  { value: 'loose', label: '宽松', hint: '仅拦明显攻击、引流与恶意带节奏' },
  { value: 'standard', label: '标准（推荐）', hint: '额外拦阴阳怪气、不友好与质疑真假' },
  { value: 'strict', label: '严格', hint: '拦截一切负面抱怨、消极与偏题带节奏' },
];

const roomOptions = computed<DarkSelectOption<string>[]>(() =>
  rooms.value.map((r) => ({
    value: r.id,
    label: `[${r.stream_mode === 'rtmp' ? '共享屏幕' : '录播模拟'} · ${r.room_code}] ${r.title}`,
  })),
);

async function loadAll() {
  loading.value = true;
  try {
    const [rData, wData, bData] = await Promise.all([
      apiRequest<{ rooms: AdminLiveRoom[] }>('/live/admin/rooms'),
      apiRequest<{
        builtin_words_enabled: boolean;
        builtin_words: string[];
        ai_moderation_enabled?: boolean;
        ai_moderation_level?: 'loose' | 'standard' | 'strict';
        ai_moderation_rules?: string;
        ai_available?: boolean;
        ai_moderation_model?: string;
        words: SensitiveWordItem[];
      }>('/live/admin/words'),
      apiRequest<{ bans: LiveBanItem[] }>('/live/admin/bans'),
    ]);
    rooms.value = rData.rooms;
    if (!newWordRoomId.value && rooms.value.length) {
      newWordRoomId.value = rooms.value[0]!.id;
    }
    builtinEnabled.value = wData.builtin_words_enabled;
    builtinWords.value = wData.builtin_words;
    aiModerationEnabled.value = wData.ai_moderation_enabled ?? true;
    aiModerationLevel.value = wData.ai_moderation_level ?? 'standard';
    aiModerationRules.value = wData.ai_moderation_rules ?? '';
    aiAvailable.value = wData.ai_available ?? true;
    aiModerationModel.value = wData.ai_moderation_model ?? 'qwen3.8-flash';
    words.value = wData.words;
    bans.value = bData.bans;
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : '加载管控配置失败');
  } finally {
    loading.value = false;
  }
}

async function toggleBuiltin() {
  const nextVal = builtinEnabled.value;
  try {
    await apiRequest('/live/admin/site', {
      method: 'PUT',
      body: { builtin_words_enabled: nextVal },
    });
    toast.success(nextVal ? '已开启内置负面词与敏感词库' : '已暂停内置词库');
  } catch (err) {
    builtinEnabled.value = !nextVal;
    toast.error(err instanceof ApiError ? err.message : '更新失败');
  }
}

async function saveAiModerationConfig() {
  if (savingAiConfig.value) return;
  savingAiConfig.value = true;
  try {
    await apiRequest('/live/admin/site', {
      method: 'PUT',
      body: {
        ai_moderation_enabled: aiModerationEnabled.value,
        ai_moderation_level: aiModerationLevel.value,
        ai_moderation_rules: aiModerationRules.value.trim(),
      },
    });
    toast.success('AI 语义屏蔽配置已生效');
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : '保存 AI 审核配置失败');
  } finally {
    savingAiConfig.value = false;
  }
}

async function addWords() {
  if (addingWords.value) return;
  const list = newWordsText.value
    .split(/[\n,，]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!list.length) {
    toast.error('请输入至少一个敏感词（可换行或逗号分隔）');
    return;
  }
  if (newWordScope.value === 'room' && !newWordRoomId.value) {
    toast.error('请先选择要绑定词库的直播场次');
    return;
  }
  addingWords.value = true;
  try {
    await apiRequest('/live/admin/words', {
      method: 'POST',
      body: {
        scope: newWordScope.value,
        room_id: newWordScope.value === 'room' ? newWordRoomId.value : null,
        words: list,
      },
    });
    newWordsText.value = '';
    toast.success(`已添加 ${list.length} 个敏感词`);
    await loadAll();
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : '添加失败');
  } finally {
    addingWords.value = false;
  }
}

async function deleteWord(id: string) {
  if (busyId.value) return;
  busyId.value = id;
  try {
    await apiRequest(`/live/admin/words/${id}`, { method: 'DELETE' });
    words.value = words.value.filter((w) => w.id !== id);
    toast.success('敏感词已移除');
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : '删除失败');
  } finally {
    busyId.value = null;
  }
}

async function liftBan(id: string) {
  if (busyId.value) return;
  busyId.value = id;
  try {
    await apiRequest(`/live/admin/bans/${id}/lift`, { method: 'POST' });
    toast.success('已解除黑名单/禁言');
    await loadAll();
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : '操作失败');
  } finally {
    busyId.value = null;
  }
}

function roomTitleById(id: string | null): string {
  if (!id) return '全站所有直播';
  const found = rooms.value.find((r) => r.id === id);
  return found ? found.title : id;
}

onMounted(() => {
  void loadAll();
});
</script>

<template>
  <div class="tm-page">
    <div class="tm-head">
      <div>
        <h1>敏感词与黑名单</h1>
        <p class="tm-sub">命中词库自动自见屏蔽（仅发言人可见，控场台标红）；支持全局与单场黑名单</p>
      </div>
      <div class="tm-seg-tabs" role="tablist">
        <button type="button" class="tm-seg-btn" :class="{ active: activeTab === 'words' }" @click="activeTab = 'words'">
          敏感词库 <span class="tm-seg-count tabular-nums">{{ words.length }}</span>
        </button>
        <button type="button" class="tm-seg-btn" :class="{ active: activeTab === 'bans' }" @click="activeTab = 'bans'">
          黑名单与禁言 <span class="tm-seg-count tabular-nums">{{ bans.length }}</span>
        </button>
      </div>
    </div>

    <!-- 敏感词库 + AI 语义屏蔽 -->
    <template v-if="activeTab === 'words'">
      <section class="card mod-card ai-mod-card">
        <div class="card-title-row">
          <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
            <h2>🤖 AI 语义屏蔽（阿里云百炼）</h2>
            <span class="pill" :class="aiAvailable ? 'pill-replay' : 'pill-preview'">
              {{ aiAvailable ? `${aiModerationModel} 已就绪` : '未配置 API Key' }}
            </span>
          </div>
          <label class="switch-row">
            <input v-model="aiModerationEnabled" type="checkbox" @change="saveAiModerationConfig" />
            <span>{{ aiModerationEnabled ? '已开启 AI 语义识别屏蔽' : '已关闭 AI 语义屏蔽' }}</span>
          </label>
        </div>

        <p class="hint" style="margin: 0 0 12px;">
          自动识别不含敏感词但对直播不友好、阴阳怪气、质疑真假/水军、负面带节奏或竞品引流的评论，全部走「自见屏蔽」（仅发言人可见，控场台标红并支持一键误判放行）。
        </p>

        <div class="ai-mod-grid">
          <div class="field">
            <label>审核严格度</label>
            <DarkSelect v-model="aiModerationLevel" :options="aiLevelOptions" />
          </div>
          <div class="field" style="flex: 1;">
            <label>业务专属补充规则（可选）</label>
            <input
              v-model="aiModerationRules"
              class="input"
              placeholder="如：禁止讨论竞品名称、禁止刷屏询问内部底价或退款维权"
            />
          </div>
          <button
            type="button"
            class="btn btn-primary btn-sm"
            style="align-self: flex-end; height: 38px;"
            :disabled="savingAiConfig"
            @click="saveAiModerationConfig"
          >
            {{ savingAiConfig ? '保存中...' : '保存 AI 规则' }}
          </button>
        </div>
      </section>

      <section class="card mod-card">
      <div class="card-title-row">
        <h2>自定义敏感词库（全局 + 单场）</h2>
        <label class="switch-row">
          <input v-model="builtinEnabled" type="checkbox" @change="toggleBuiltin" />
          <span>启用内置负面词库 ({{ builtinWords.length }} 词)</span>
        </label>
      </div>

      <div class="builtin-preview">
        <span v-for="bw in builtinWords" :key="bw" class="word-chip muted">{{ bw }}</span>
      </div>

      <div class="add-word-box">
        <div class="scope-row">
          <DarkSelect v-model="newWordScope" :options="wordScopeOptions" style="width: 140px; flex-shrink: 0;" />
          <DarkSelect
            v-if="newWordScope === 'room'"
            v-model="newWordRoomId"
            :options="roomOptions"
            placeholder="选择直播场次"
            style="flex: 1; min-width: 0;"
          />
        </div>
        <textarea
          v-model="newWordsText"
          class="textarea"
          style="min-height: 76px;"
          placeholder="输入要屏蔽的敏感词或公司负面评价词，支持换行或逗号批量添加..."
        />
        <button class="btn btn-primary btn-sm" style="margin-top: 10px;" :disabled="addingWords" @click="addWords">
          {{ addingWords ? '添加中...' : '批量添加到词库' }}
        </button>
      </div>

      <div class="word-list">
        <div v-if="loading" class="hint">加载词库中...</div>
        <div v-else-if="!words.length" class="hint">暂无自定义敏感词</div>
        <span v-for="item in words" :key="item.id" class="word-chip" :title="item.scope === 'room' ? roomTitleById(item.room_id) : '全局词库'">
          <span class="scope-tag">{{ item.scope === 'global' ? '全局' : `单场 · ${roomTitleById(item.room_id).slice(0, 8)}` }}</span>
          <span>{{ item.word }}</span>
          <button class="chip-del" title="删除" :disabled="busyId === item.id" @click="deleteWord(item.id)">×</button>
        </span>
      </div>
    </section>
    </template>

    <!-- 黑名单与禁言记录 -->
    <section v-else class="card mod-card">
      <div class="card-title-row">
        <h2>全局 & 场次黑名单 ({{ bans.length }})</h2>
      </div>
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th>观众</th>
              <th>类型 / 范围</th>
              <th>原因</th>
              <th>状态 / 操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="loading">
              <td colspan="4" style="text-align: center; padding: 32px; color: var(--text-muted);">加载中...</td>
            </tr>
            <tr v-else-if="!bans.length">
              <td colspan="4" style="text-align: center; padding: 32px; color: var(--text-muted);">暂无禁言或拉黑记录</td>
            </tr>
            <tr v-for="b in bans" :key="b.id">
              <td>
                <div style="font-weight: 600;">{{ b.viewer_display_name || b.viewer_user_id }}</div>
                <div class="hint">{{ b.viewer_username }}</div>
              </td>
              <td>
                <span class="pill" :class="b.ban_type === 'kick' ? 'pill-live' : 'pill-preview'">
                  {{ b.ban_type === 'kick' ? '拉黑踢出' : '禁言' }}
                </span>
                <div class="hint" style="margin-top: 4px;">{{ roomTitleById(b.room_id) }}</div>
              </td>
              <td>
                <div>{{ b.reason || '--' }}</div>
                <div class="hint tabular-nums">{{ formatDateTime(b.created_at) }}</div>
              </td>
              <td>
                <span v-if="b.lifted_at" class="hint">已解除</span>
                <button v-else class="btn btn-sm" :disabled="busyId === b.id" @click="liftBan(b.id)">解除</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  </div>
</template>

<style scoped>
.tm-page {
  max-width: 1080px;
  margin: 0 auto;
}
.tm-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
  margin-bottom: 20px;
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
  padding: 6px 14px;
  border-radius: 7px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  transition: all 0.14s ease;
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
.mod-card {
  padding: 20px;
  min-width: 0;
}
.ai-mod-card {
  margin-bottom: 14px;
}
.ai-mod-grid {
  display: flex;
  align-items: flex-end;
  gap: 12px;
  flex-wrap: wrap;
}
.ai-mod-grid > .field:first-child {
  width: 220px;
  flex-shrink: 0;
}
.scope-row {
  display: flex;
  gap: 10px;
  margin-bottom: 10px;
}
.table-scroll {
  overflow-x: auto;
  max-width: 100%;
}
.card-title-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 14px;
}
.card-title-row h2 {
  margin: 0;
  font-size: 15px;
}
.switch-row {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-secondary);
  cursor: pointer;
}
.builtin-preview {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 12px;
  border-radius: 10px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  max-height: 116px;
  overflow-y: auto;
  margin-bottom: 16px;
}
.add-word-box {
  margin-bottom: 18px;
}
.word-list {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.word-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 999px;
  background: var(--accent-soft);
  border: 1px solid rgba(255, 90, 31, 0.3);
  font-size: 12px;
  color: var(--text-primary);
}
.word-chip.muted {
  background: var(--bg-subtle-hover);
  border-color: var(--border-subtle);
  color: var(--text-muted);
}
.scope-tag {
  font-size: 10px;
  color: var(--accent-text);
  font-weight: 600;
}
.chip-del {
  border: none;
  background: none;
  color: var(--danger-text);
  font-size: 14px;
  line-height: 1;
  padding: 0 2px;
}
.hint {
  font-size: 12px;
  color: var(--text-muted);
}
@media (max-width: 1000px) {
  .mod-grid {
    grid-template-columns: 1fr;
  }
}
</style>
