<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import QRCode from 'qrcode';

import { buildInviteNoticeText, copyToClipboard, formatDateTime } from '../api/client';
import { useToast } from '../composables/useToast';
import type { LiveRoomSummary } from '../types';

const props = defineProps<{
  room: LiveRoomSummary | null;
  siteName: string;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
}>();

const toast = useToast();
const qrDataUrl = ref('');
const exportingPoster = ref(false);

const shareUrl = computed(() => {
  if (!props.room) return '';
  return `${window.location.origin}/room/${props.room.room_code}`;
});

const isPublic = computed(() => props.room?.visibility_mode === 'public');

const inviteText = computed(() => {
  if (!props.room) return '';
  return buildInviteNoticeText(props.room, props.siteName || '星火企业直播间', shareUrl.value);
});

watch(
  () => props.room,
  async (room) => {
    qrDataUrl.value = '';
    if (!room || room.visibility_mode !== 'public') return;
    try {
      qrDataUrl.value = await QRCode.toDataURL(`${window.location.origin}/room/${room.room_code}`, {
        width: 420,
        margin: 2,
        color: { dark: '#111827', light: '#ffffff' },
      });
    } catch {
      qrDataUrl.value = '';
    }
  },
  { immediate: true },
);

function onKeyDown(ev: KeyboardEvent) {
  if (ev.key === 'Escape' && props.room) {
    emit('close');
  }
}

onMounted(() => window.addEventListener('keydown', onKeyDown));
onBeforeUnmount(() => window.removeEventListener('keydown', onKeyDown));

async function copyInvite() {
  if (!inviteText.value) return;
  const ok = await copyToClipboard(inviteText.value);
  if (ok) toast.success('已复制直播邀请文案与观看链接');
  else toast.error('复制失败，请手动复制');
}

async function copyPureLink() {
  if (!shareUrl.value) return;
  const ok = await copyToClipboard(shareUrl.value);
  if (ok) toast.success('已复制直播间观看链接');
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
  if (!qrDataUrl.value || !props.room) return;
  triggerDownload(qrDataUrl.value, `${safeFileName(props.room.title)}_直播二维码_${props.room.room_code}.png`);
  toast.success('已下载直播二维码图片');
}

function wrapCanvasText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] {
  const lines: string[] = [];
  let current = '';
  for (const ch of Array.from(text)) {
    const test = current + ch;
    if (ctx.measureText(test).width > maxWidth && current) {
      lines.push(current);
      current = ch;
      if (lines.length >= maxLines) break;
    } else {
      current = test;
    }
  }
  if (current && lines.length < maxLines) lines.push(current);
  if (lines.length === maxLines && text.length > lines.join('').length) {
    lines[maxLines - 1] = `${lines[maxLines - 1]!.slice(0, -1)}…`;
  }
  return lines;
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

async function downloadPoster() {
  if (!qrDataUrl.value || !props.room) return;
  exportingPoster.value = true;
  try {
    const room = props.room;
    const width = 750;
    const height = 1080;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable');

    const bgGrad = ctx.createLinearGradient(0, 0, width, height);
    bgGrad.addColorStop(0, '#0f172a');
    bgGrad.addColorStop(0.55, '#1e293b');
    bgGrad.addColorStop(1, '#111827');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, width, height);

    const glow = ctx.createRadialGradient(width * 0.85, 110, 20, width * 0.85, 110, 340);
    glow.addColorStop(0, 'rgba(255, 90, 31, 0.28)');
    glow.addColorStop(1, 'rgba(255, 90, 31, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, width, height);

    ctx.fillStyle = 'rgba(255, 90, 31, 0.2)';
    ctx.beginPath();
    ctx.roundRect(56, 62, 230, 44, 22);
    ctx.fill();
    ctx.fillStyle = '#fdba74';
    ctx.font = '600 22px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText(props.siteName || '星火企业直播间', 80, 91);

    ctx.fillStyle = '#ffffff';
    ctx.font = '700 42px "PingFang SC", "Microsoft YaHei", sans-serif';
    const titleLines = wrapCanvasText(ctx, room.title, width - 112, 2);
    let y = 172;
    for (const line of titleLines) {
      ctx.fillText(line, 56, y);
      y += 56;
    }

    ctx.fillStyle = '#94a3b8';
    ctx.font = '400 24px "PingFang SC", "Microsoft YaHei", sans-serif';
    const metaParts = [
      room.speaker_name ? `主讲：${room.speaker_name}` : '',
      room.scheduled_start_at ? `时间：${formatDateTime(room.scheduled_start_at)}` : '',
      `房间号：${room.room_code}`,
    ].filter(Boolean);
    ctx.fillText(metaParts.join('  ·  '), 56, y + 14);

    // 白色二维码卡片
    const cardX = 56;
    const cardY = 330;
    const cardW = width - 112;
    const cardH = 630;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.roundRect(cardX, cardY, cardW, cardH, 28);
    ctx.fill();

    const qrImg = await loadImage(qrDataUrl.value);
    const qrSize = 390;
    ctx.drawImage(qrImg, (width - qrSize) / 2, cardY + 56, qrSize, qrSize);

    ctx.fillStyle = '#0f172a';
    ctx.font = '700 30px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('微信扫码或长按识别进入直播间', width / 2, cardY + 506);

    ctx.fillStyle = '#64748b';
    ctx.font = '400 22px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText('支持手机微信与电脑端微信直接观看', width / 2, cardY + 554);

    ctx.fillStyle = '#64748b';
    ctx.font = '400 20px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText(shareUrl.value, width / 2, 1020);
    ctx.textAlign = 'left';

    const outUrl = canvas.toDataURL('image/png');
    triggerDownload(outUrl, `${safeFileName(room.title)}_直播海报_${room.room_code}.png`);
    toast.success('已生成并下载分享海报');
  } catch {
    toast.error('生成海报失败，请尝试「仅下载二维码」');
  } finally {
    exportingPoster.value = false;
  }
}
</script>

<template>
  <Teleport to="body">
    <div v-if="room" class="vshare-mask" @click.self="emit('close')">
      <div class="vshare-dialog" role="dialog" aria-modal="true" aria-label="分享直播间">
        <header class="vshare-header">
          <div class="vshare-head-left">
            <span class="vshare-badge" :class="{ 'is-wechat': isPublic }">
              {{ isPublic ? '微信公开可看' : '分享直播间' }}
            </span>
            <h3 class="vshare-title" :title="room.title">{{ room.title }}</h3>
          </div>
          <button type="button" class="vshare-close" aria-label="关闭" @click="emit('close')">✕</button>
        </header>

        <div class="vshare-body">
          <!-- 微信公开场次：展示扫码二维码与海报下载 -->
          <section v-if="isPublic && qrDataUrl" class="vshare-section vshare-qr-section">
            <div class="vshare-qr-card">
              <img :src="qrDataUrl" :alt="`${room.title} 直播二维码`" class="vshare-qr-img" />
              <div class="vshare-qr-caption tabular-nums">
                微信扫一扫或长按识别 · 房号 {{ room.room_code }}
              </div>
            </div>
            <div class="vshare-qr-actions">
              <button
                type="button"
                class="btn btn-primary btn-sm"
                :disabled="exportingPoster"
                @click="downloadPoster"
              >
                {{ exportingPoster ? '生成海报中...' : '下载分享海报' }}
              </button>
              <button type="button" class="btn btn-sm" @click="downloadRawCode">
                仅下载二维码
              </button>
            </div>
          </section>

          <!-- 邀请文案与直达链接 -->
          <section class="vshare-section">
            <div class="vshare-section-title">邀请文案与观看链接</div>
            <pre class="vshare-notice-box">{{ inviteText }}</pre>
            <div class="vshare-actions">
              <button type="button" class="btn btn-primary" @click="copyInvite">
                复制邀请文案
              </button>
              <button type="button" class="btn" @click="copyPureLink">
                仅复制链接
              </button>
            </div>
          </section>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.vshare-mask {
  position: fixed;
  inset: 0;
  z-index: 120;
  background: rgba(8, 12, 22, 0.62);
  backdrop-filter: blur(4px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
}
.vshare-dialog {
  width: 100%;
  max-width: 500px;
  max-height: 90vh;
  overflow-y: auto;
  border-radius: 16px;
  background: var(--bg-surface);
  border: 1px solid var(--border-strong);
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.38);
}
.vshare-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 16px 20px;
  border-bottom: 1px solid var(--border-subtle);
}
.vshare-head-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.vshare-badge {
  flex-shrink: 0;
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  background: var(--accent-soft);
  color: var(--accent-text);
}
.vshare-badge.is-wechat {
  background: rgba(7, 193, 96, 0.14);
  color: #07c160;
}
.vshare-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vshare-close {
  width: 30px;
  height: 30px;
  border-radius: 8px;
  border: none;
  background: transparent;
  color: var(--text-muted);
  font-size: 16px;
  flex-shrink: 0;
  cursor: pointer;
}
.vshare-close:hover {
  background: var(--bg-subtle-hover);
  color: var(--text-primary);
}
.vshare-body {
  padding: 18px 20px 20px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.vshare-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.vshare-section-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-secondary);
}
.vshare-qr-section {
  align-items: center;
  padding: 14px;
  border-radius: 12px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
}
.vshare-qr-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}
.vshare-qr-img {
  width: 172px;
  height: 172px;
  border-radius: 10px;
  background: #ffffff;
  padding: 6px;
  box-shadow: 0 4px 16px rgba(15, 23, 42, 0.12);
}
.vshare-qr-caption {
  font-size: 12px;
  color: var(--text-muted);
}
.vshare-qr-actions {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  flex-wrap: wrap;
}
.vshare-notice-box {
  margin: 0;
  padding: 12px 14px;
  border-radius: 10px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  color: var(--text-primary);
  font-family: inherit;
  font-size: 13px;
  line-height: 1.65;
  white-space: pre-wrap;
  word-break: break-all;
  user-select: text;
}
.vshare-actions {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}
@media (max-width: 480px) {
  .vshare-actions {
    grid-template-columns: 1fr;
  }
}
</style>
