<template>
  <Teleport to="body">
    <div v-if="open" class="wx-share-mask" @click.self="emit('close')">
      <div class="wx-share-dialog" role="dialog" aria-modal="true" aria-label="微信分享直播间">
        <header class="wx-share-header">
          <div class="wx-share-title-wrap">
            <span class="wx-badge">微信分享</span>
            <h3 class="wx-share-title" :title="displayTitle">{{ displayTitle }}</h3>
          </div>
          <button type="button" class="wx-close-btn" aria-label="关闭" @click="emit('close')">✕</button>
        </header>

        <div class="wx-share-body">
          <!-- 非公开直播提示 -->
          <div v-if="isNotPublic" class="wx-warn-box">
            <div class="wx-warn-title">当前场次未对外部微信观众开放</div>
            <p class="wx-warn-desc">
              请先在「编辑场次 → 更多设置 → 观看权限范围」中勾选
              <strong>公开（微信扫码 / 链接外部观众可看）</strong> 并保存，外部观众才可免系统账号直接进入观看。
            </p>
          </div>

          <template v-else>
            <div v-if="loading" class="wx-loading">
              <span class="wx-spinner" />
              <span>正在生成本场直播专属二维码与分享链接...</span>
            </div>

            <div v-else-if="loadError" class="wx-error-box">
              <div class="wx-error-title">获取分享信息失败</div>
              <p>{{ loadError }}</p>
              <button type="button" class="btn btn-sm" @click="fetchShareInfo">重新获取</button>
            </div>

            <template v-else-if="data">
              <!-- 区块 1：直播间专属微信二维码 -->
              <section class="wx-section">
                <div class="wx-section-head">
                  <span class="wx-section-title">方式一：直播间专属二维码（推荐发微信群 / 朋友圈）</span>
                  <span class="wx-env-tag is-release">
                    {{ data.wechat_oa_enabled ? '微信一键授权' : '扫码直达' }}
                  </span>
                </div>

                <div v-if="qrDataUrl" class="wx-code-stage">
                  <div class="wx-code-card">
                    <img
                      :src="qrDataUrl"
                      :alt="`${displayTitle} 直播二维码`"
                      class="wx-code-img"
                    />
                    <div class="wx-code-caption">
                      微信扫一扫或长按识别 · 房间号 {{ data.room_code }}
                    </div>
                  </div>
                  <div class="wx-code-actions">
                    <button
                      type="button"
                      class="btn btn-primary btn-sm"
                      :disabled="exportingPoster"
                      @click="downloadPoster"
                    >
                      {{ exportingPoster ? '生成海报中...' : '下载分享海报（推荐）' }}
                    </button>
                    <button type="button" class="btn btn-sm" @click="downloadRawCode">
                      仅下载二维码
                    </button>
                  </div>
                </div>
              </section>

              <!-- 区块 2：微信直达链接 -->
              <section class="wx-section">
                <div class="wx-section-head">
                  <span class="wx-section-title">方式二：微信直达链接（发微信聊天 / 微信群 / 电脑端微信）</span>
                  <span class="wx-env-tag">长期有效</span>
                </div>

                <div class="wx-link-box">
                  <div class="wx-link-preview">{{ data.web_url }}</div>
                  <div class="wx-link-actions">
                    <button type="button" class="btn btn-primary btn-sm" @click="copyShareMessage">
                      复制邀请文案 + 链接
                    </button>
                    <button type="button" class="btn btn-sm" @click="copyPureLink">
                      仅复制链接
                    </button>
                  </div>
                </div>
              </section>

              <!-- 区块 3：微信转发图文卡片提示 -->
              <div class="wx-tip-box">
                <strong>小贴士（手机 + 电脑微信全端支持）：</strong>
                手机微信扫码或点链接进入后，将自动一键授权微信头像与昵称；点右上角 <code>···</code> 可直接转发给微信好友、群或朋友圈（配好服务号 JS 接口安全域名后自动呈带封面图文卡片）；电脑端微信点击链接也可直接观看或一键用浏览器大屏全屏观看。
              </div>
            </template>
          </template>
        </div>

        <footer class="wx-share-footer">
          <button v-if="!isNotPublic && !loading" type="button" class="btn btn-sm" @click="fetchShareInfo">
            刷新
          </button>
          <button type="button" class="btn btn-sm" @click="emit('close')">关闭</button>
        </footer>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import QRCode from 'qrcode';
import { ApiError, apiRequest, buildInviteNoticeText, copyToClipboard } from '../api/client';
import { useToast } from '../composables/useToast';

interface WechatShareResponse {
  room_id: string;
  room_code: string;
  room_title?: string;
  speaker_name?: string;
  scheduled_start_at?: string;
  room_description?: string;
  cover_url?: string | null;
  visibility_mode: string;
  is_public: boolean;
  share_mode?: string;
  wechat_oa_enabled?: boolean;
  web_url: string;
  oauth_entry_url?: string | null;
}

const props = defineProps<{
  open: boolean;
  roomId: string;
  roomTitle?: string;
  roomCode?: string;
  visibilityMode?: string;
  siteName?: string;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
}>();

const toast = useToast();
const loading = ref(false);
const loadError = ref('');
const exportingPoster = ref(false);
const data = ref<WechatShareResponse | null>(null);
const qrDataUrl = ref('');

const displayTitle = computed(() => data.value?.room_title || props.roomTitle || '直播间');
const isNotPublic = computed(() => {
  if (data.value) return !data.value.is_public;
  return Boolean(props.visibilityMode && props.visibilityMode !== 'public');
});

async function fetchShareInfo() {
  if (!props.roomId) return;
  if (props.visibilityMode && props.visibilityMode !== 'public') {
    data.value = null;
    qrDataUrl.value = '';
    loadError.value = '';
    return;
  }
  loading.value = true;
  loadError.value = '';
  try {
    const res = await apiRequest<WechatShareResponse>(
      `/live/admin/rooms/${encodeURIComponent(props.roomId)}/wechat-share`,
    );
    data.value = res;
    if (res.is_public && res.web_url) {
      qrDataUrl.value = await QRCode.toDataURL(res.web_url, {
        width: 420,
        margin: 2,
        color: { dark: '#111827', light: '#ffffff' },
      });
    } else {
      qrDataUrl.value = '';
    }
  } catch (err) {
    loadError.value = err instanceof ApiError ? err.message : '获取微信分享信息失败，请稍后重试';
  } finally {
    loading.value = false;
  }
}

watch(
  () => [props.open, props.roomId] as const,
  ([isOpen, id]) => {
    if (isOpen && id) {
      data.value = null;
      qrDataUrl.value = '';
      void fetchShareInfo();
    }
  },
  { immediate: true },
);

async function copyShareMessage() {
  if (!data.value?.web_url) return;
  const brand = (props.siteName || '星火企业直播间').trim();
  const text = buildInviteNoticeText(
    {
      title: displayTitle.value,
      speaker_name: data.value.speaker_name,
      scheduled_start_at: data.value.scheduled_start_at,
      room_code: data.value.room_code,
      visibility_mode: data.value.visibility_mode,
    },
    brand,
    data.value.web_url,
  );
  const ok = await copyToClipboard(text);
  if (ok) toast.success('已复制直播邀请文案与链接');
  else toast.error('复制失败，请手动选中链接复制');
}

async function copyPureLink() {
  if (!data.value?.web_url) return;
  const ok = await copyToClipboard(data.value.web_url);
  if (ok) toast.success('已复制微信直达链接');
  else toast.error('复制失败，请手动复制');
}

function triggerDownload(url: string, filename: string) {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

function safeFileName(raw: string): string {
  return raw.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 32) || 'live_room';
}

function downloadRawCode() {
  if (!qrDataUrl.value || !data.value) return;
  const name = `${safeFileName(displayTitle.value)}_直播二维码_${data.value.room_code}.png`;
  triggerDownload(qrDataUrl.value, name);
  toast.success('已下载直播二维码图片');
}

function wrapCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const lines: string[] = [];
  let current = '';
  for (const ch of text) {
    const next = current + ch;
    if (ctx.measureText(next).width > maxWidth && current) {
      lines.push(current);
      current = ch;
      if (lines.length >= maxLines) break;
    } else {
      current = next;
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current);
  }
  if (lines.length === maxLines && text.length > lines.join('').length) {
    const last = lines[maxLines - 1] || '';
    lines[maxLines - 1] = `${last.slice(0, Math.max(1, last.length - 1))}…`;
  }
  return lines;
}

async function downloadPoster() {
  if (!qrDataUrl.value || !data.value || exportingPoster.value) return;
  exportingPoster.value = true;
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('图片加载失败'));
      el.src = qrDataUrl.value;
    });

    const width = 640;
    const height = 820;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('浏览器不支持海报导出');

    // 背景渐变
    const bg = ctx.createLinearGradient(0, 0, 0, height);
    bg.addColorStop(0, '#fff7ed');
    bg.addColorStop(1, '#ffffff');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    // 顶部品牌条
    ctx.fillStyle = '#ea580c';
    ctx.fillRect(0, 0, width, 10);

    // 品牌徽标文案
    const brand = (props.siteName || '星火企业直播间').trim();
    ctx.fillStyle = '#ea580c';
    ctx.font = '600 22px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(brand, width / 2, 72);

    // 直播标题（最多 2 行）
    ctx.fillStyle = '#111827';
    ctx.font = '700 32px "PingFang SC", "Microsoft YaHei", sans-serif';
    const titleLines = wrapCanvasText(ctx, displayTitle.value, width - 96, 2);
    titleLines.forEach((line, idx) => {
      ctx.fillText(line, width / 2, 132 + idx * 46);
    });

    // 房间号徽章
    const badgeY = titleLines.length > 1 ? 214 : 178;
    ctx.fillStyle = '#6b7280';
    ctx.font = '500 20px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText(`直播间号：${data.value.room_code}`, width / 2, badgeY);

    // 白色圆角二维码卡片
    const cardX = 110;
    const cardY = 250;
    const cardSize = 420;
    ctx.save();
    ctx.fillStyle = '#ffffff';
    ctx.shadowColor = 'rgba(15, 23, 42, 0.10)';
    ctx.shadowBlur = 24;
    ctx.shadowOffsetY = 8;
    ctx.beginPath();
    ctx.roundRect(cardX, cardY, cardSize, cardSize, 24);
    ctx.fill();
    ctx.restore();

    const qrPad = 26;
    ctx.drawImage(img, cardX + qrPad, cardY + qrPad, cardSize - qrPad * 2, cardSize - qrPad * 2);

    // 底部引导文字
    ctx.fillStyle = '#07c160';
    ctx.font = '600 24px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText('微信扫一扫 · 或长按识别二维码', width / 2, 732);

    ctx.fillStyle = '#6b7280';
    ctx.font = '400 19px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText('支持手机微信与电脑端微信直接进入观看直播', width / 2, 770);

    const pngUrl = canvas.toDataURL('image/png');
    const name = `${safeFileName(displayTitle.value)}_直播海报_${data.value.room_code}.png`;
    triggerDownload(pngUrl, name);
    toast.success('已下载微信分享海报');
  } catch {
    downloadRawCode();
  } finally {
    exportingPoster.value = false;
  }
}
</script>

<style scoped>
.wx-share-mask {
  position: fixed;
  inset: 0;
  z-index: 1200;
  background: rgba(15, 23, 42, 0.56);
  backdrop-filter: blur(4px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
}

.wx-share-dialog {
  width: 100%;
  max-width: 520px;
  max-height: 90vh;
  background: var(--bg-elevated, #ffffff);
  color: var(--text-primary, #111827);
  border: 1px solid var(--border-subtle, #e5e7eb);
  border-radius: 16px;
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.24);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.wx-share-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 16px 20px;
  border-bottom: 1px solid var(--border-subtle, #e5e7eb);
}

.wx-share-title-wrap {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.wx-badge {
  flex-shrink: 0;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  color: #07c160;
  background: rgba(7, 193, 96, 0.12);
}

.wx-share-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wx-close-btn {
  flex-shrink: 0;
  width: 30px;
  height: 30px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--text-muted, #6b7280);
  cursor: pointer;
  font-size: 16px;
}
.wx-close-btn:hover {
  background: var(--bg-hover, rgba(0, 0, 0, 0.06));
  color: var(--text-primary, #111827);
}

.wx-share-body {
  padding: 18px 20px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.wx-loading {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 40px 12px;
  color: var(--text-muted, #6b7280);
  font-size: 14px;
}

.wx-spinner {
  width: 18px;
  height: 18px;
  border: 2px solid var(--border-subtle, #d1d5db);
  border-top-color: #07c160;
  border-radius: 50%;
  animation: wx-spin 0.8s linear infinite;
}
@keyframes wx-spin {
  to { transform: rotate(360deg); }
}

.wx-warn-box,
.wx-error-box {
  padding: 14px 16px;
  border-radius: 12px;
  font-size: 13px;
  line-height: 1.6;
}
.wx-warn-box {
  background: rgba(245, 158, 11, 0.12);
  border: 1px solid rgba(245, 158, 11, 0.35);
}
.wx-warn-title,
.wx-error-title {
  font-weight: 600;
  margin-bottom: 6px;
}
.wx-warn-desc {
  margin: 0;
}
.wx-error-box {
  background: rgba(239, 68, 68, 0.1);
  border: 1px solid rgba(239, 68, 68, 0.3);
}
.wx-error-box p {
  margin: 0 0 10px;
}

.wx-trial-banner {
  padding: 10px 12px;
  border-radius: 10px;
  background: rgba(245, 158, 11, 0.12);
  border: 1px solid rgba(245, 158, 11, 0.35);
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-primary, #111827);
}

.wx-section {
  padding: 14px;
  border-radius: 12px;
  border: 1px solid var(--border-subtle, #e5e7eb);
  background: var(--bg-surface, rgba(0, 0, 0, 0.02));
}

.wx-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 12px;
}

.wx-section-title {
  font-size: 13px;
  font-weight: 600;
}

.wx-env-tag {
  flex-shrink: 0;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  background: var(--bg-hover, rgba(0, 0, 0, 0.06));
  color: var(--text-muted, #6b7280);
}
.wx-env-tag.is-release {
  background: rgba(7, 193, 96, 0.14);
  color: #07c160;
}
.wx-env-tag.is-trial {
  background: rgba(245, 158, 11, 0.16);
  color: #d97706;
}

.wx-code-stage {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
}

.wx-code-card {
  background: #ffffff;
  border: 1px solid #e5e7eb;
  border-radius: 12px;
  padding: 14px 16px 10px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}

.wx-code-img {
  width: 196px;
  height: 196px;
  display: block;
  object-fit: contain;
}

.wx-code-caption {
  font-size: 12px;
  color: #6b7280;
}

.wx-code-actions,
.wx-link-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  justify-content: center;
}

.wx-link-box {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.wx-link-preview {
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--bg-elevated, #ffffff);
  border: 1px solid var(--border-subtle, #e5e7eb);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 13px;
  color: #07c160;
  word-break: break-all;
  user-select: all;
}

.wx-inline-error {
  padding: 10px 12px;
  border-radius: 8px;
  background: rgba(239, 68, 68, 0.08);
  border: 1px solid rgba(239, 68, 68, 0.25);
  font-size: 12px;
  line-height: 1.6;
}
.wx-inline-error-title {
  font-weight: 600;
  color: #dc2626;
  margin-bottom: 4px;
}
.wx-inline-error p {
  margin: 0;
}

.wx-tip-box {
  padding: 10px 12px;
  border-radius: 10px;
  background: rgba(7, 193, 96, 0.08);
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-secondary, #374151);
}
.wx-tip-box code {
  padding: 1px 5px;
  border-radius: 4px;
  background: rgba(0, 0, 0, 0.08);
}

.wx-advanced {
  font-size: 12px;
  color: var(--text-muted, #6b7280);
}
.wx-advanced summary {
  cursor: pointer;
  user-select: none;
}
.wx-path-row {
  margin-top: 8px;
  display: flex;
  align-items: center;
  gap: 8px;
}
.wx-path-code {
  flex: 1;
  min-width: 0;
  padding: 6px 8px;
  border-radius: 6px;
  background: var(--bg-surface, rgba(0, 0, 0, 0.04));
  border: 1px solid var(--border-subtle, #e5e7eb);
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wx-share-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 20px;
  border-top: 1px solid var(--border-subtle, #e5e7eb);
}
</style>
