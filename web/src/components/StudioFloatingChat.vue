<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue';

import { formatDuration } from '../api/client';
import type { LiveMessageItem } from '../types';
import UserAvatar from './UserAvatar.vue';

const props = defineProps<{
  roomTitle: string;
  isLive: boolean;
  isPaused: boolean;
  liveSeconds: number;
  displayOnline: number | null;
  displayLike: number | null;
  hasMicTrack: boolean;
  micMuted: boolean;
  micVolume: number;
  messages: LiveMessageItem[];
  sendingChat: boolean;
}>();

const emit = defineEmits<{
  (e: 'toggle-mic'): void;
  (e: 'send-message', content: string): void;
  (e: 'open-change', open: boolean): void;
}>();

const EXPANDED_WIDTH = 372;
const EXPANDED_HEIGHT = 540;
const COLLAPSED_HEIGHT = 60;

const isOpen = ref(false);
const isCollapsed = ref(false);
const unreadCount = ref(0);
const draft = ref('');
const pipMountEl = ref<HTMLElement | null>(null);
const feedRef = ref<HTMLElement | null>(null);

let pipWindow: Window | null = null;
let themeObserver: MutationObserver | null = null;
let lastKnownMsgCount = props.messages.length;

function syncStylesToWindow(targetWin: Window) {
  const targetDoc = targetWin.document;
  targetDoc.title = props.roomTitle ? `互动浮窗 · ${props.roomTitle}` : '直播悬浮互动窗';
  targetDoc.documentElement.dataset.theme = document.documentElement.dataset.theme || 'light';

  for (const sheet of Array.from(document.styleSheets)) {
    try {
      if (sheet.href) {
        const link = targetDoc.createElement('link');
        link.rel = 'stylesheet';
        link.href = sheet.href;
        targetDoc.head.appendChild(link);
      } else {
        const cssText = Array.from(sheet.cssRules)
          .map((rule) => rule.cssText)
          .join('\n');
        const style = targetDoc.createElement('style');
        style.textContent = cssText;
        targetDoc.head.appendChild(style);
      }
    } catch {
      // 跨域样式表跳过
    }
  }

  const baseStyle = targetDoc.createElement('style');
  baseStyle.textContent = `
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      overflow: hidden;
      background: var(--bg-surface, #ffffff);
      color: var(--text-primary, #0f172a);
      font-family: 'Inter', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', -apple-system, sans-serif;
    }
    #studio-pip-root {
      width: 100%;
      height: 100%;
      display: flex;
      flex-direction: column;
    }
    .pip-shell {
      width: 100%;
      height: 100%;
      display: flex;
      flex-direction: column;
      background: var(--bg-surface, #ffffff);
      color: var(--text-primary, #0f172a);
      overflow: hidden;
    }
    .pip-bar {
      height: 52px;
      flex-shrink: 0;
      padding: 0 10px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      background: var(--bg-topbar, rgba(255, 255, 255, 0.96));
      border-bottom: 1px solid var(--border-subtle, rgba(15, 23, 42, 0.09));
      box-sizing: border-box;
      user-select: none;
    }
    .pip-bar.is-collapsed {
      height: 100%;
      border-bottom: none;
    }
    .pip-bar-left {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
      flex: 1;
    }
    .pip-live-badge {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 3px 8px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 600;
      white-space: nowrap;
      background: var(--pill-live-bg, rgba(220, 38, 38, 0.1));
      color: var(--pill-live-text, #dc2626);
      border: 1px solid var(--pill-live-border, rgba(220, 38, 38, 0.25));
    }
    .pip-live-badge.is-idle {
      background: var(--bg-subtle, rgba(15, 23, 42, 0.05));
      color: var(--text-secondary, #475569);
      border-color: var(--border-subtle, rgba(15, 23, 42, 0.1));
    }
    .pip-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: #ef4444;
    }
    .pip-metrics {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      font-size: 12px;
      color: var(--text-secondary, #475569);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .pip-bar-actions {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      flex-shrink: 0;
    }
    .pip-icon-btn {
      position: relative;
      height: 30px;
      padding: 0 8px;
      border-radius: 8px;
      border: 1px solid var(--border-subtle, rgba(15, 23, 42, 0.12));
      background: var(--bg-subtle, rgba(15, 23, 42, 0.04));
      color: var(--text-primary, #0f172a);
      font-size: 12px;
      font-weight: 500;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 4px;
      cursor: pointer;
      white-space: nowrap;
    }
    .pip-icon-btn:hover {
      background: var(--bg-hover, #e2e8f0);
    }
    .pip-icon-btn.is-muted {
      color: var(--danger-text, #b91c1c);
      border-color: rgba(220, 38, 38, 0.3);
      background: var(--danger-soft, rgba(220, 38, 38, 0.08));
    }
    .pip-icon-btn.is-active {
      color: var(--emerald, #059669);
      border-color: rgba(5, 150, 105, 0.3);
      background: var(--emerald-soft, rgba(5, 150, 105, 0.1));
    }
    .pip-unread-badge {
      min-width: 16px;
      height: 16px;
      padding: 0 4px;
      border-radius: 999px;
      background: #ef4444;
      color: #ffffff;
      font-size: 10px;
      font-weight: 700;
      line-height: 16px;
      text-align: center;
    }
    .pip-feed {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      padding: 10px 10px 8px;
      display: flex;
      flex-direction: column;
      gap: 8px;
      background: var(--bg-canvas, #f5f7fa);
    }
    .pip-empty {
      margin: auto;
      text-align: center;
      font-size: 12px;
      color: var(--text-muted, #64748b);
      padding: 24px 12px;
    }
    .pip-msg {
      display: flex;
      align-items: flex-start;
      gap: 8px;
      padding: 8px 10px;
      border-radius: 10px;
      background: var(--bg-surface, #ffffff);
      border: 1px solid var(--border-subtle, rgba(15, 23, 42, 0.06));
    }
    .pip-msg-body {
      flex: 1;
      min-width: 0;
    }
    .pip-msg-head {
      display: flex;
      align-items: center;
      gap: 5px;
      margin-bottom: 2px;
    }
    .pip-msg-name {
      font-size: 12px;
      font-weight: 600;
      color: var(--sky, #0284c7);
    }
    .pip-msg-text {
      font-size: 13px;
      line-height: 1.45;
      color: var(--text-primary, #0f172a);
      word-break: break-word;
    }
    .pip-form {
      flex-shrink: 0;
      padding: 8px 10px;
      display: flex;
      align-items: center;
      gap: 6px;
      background: var(--bg-surface, #ffffff);
      border-top: 1px solid var(--border-subtle, rgba(15, 23, 42, 0.09));
    }
    .pip-input {
      flex: 1;
      min-width: 0;
      height: 34px;
      padding: 0 10px;
      border-radius: 8px;
      border: 1px solid var(--border-strong, rgba(15, 23, 42, 0.18));
      background: var(--bg-input, #ffffff);
      color: var(--text-primary, #0f172a);
      font-size: 13px;
      outline: none;
    }
    .pip-input:focus {
      border-color: var(--accent, #ff5a1f);
    }
    .pip-send-btn {
      flex-shrink: 0;
      height: 34px;
      padding: 0 12px;
      border-radius: 8px;
      border: none;
      background: var(--accent, #ff5a1f);
      color: #ffffff;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .pip-send-btn:disabled {
      opacity: 0.5;
      cursor: not-allowed;
    }
  `;
  targetDoc.head.appendChild(baseStyle);
}

function scrollToBottom() {
  void nextTick(() => {
    const el = feedRef.value;
    if (el) el.scrollTop = el.scrollHeight;
  });
}

function cleanupWindow() {
  if (themeObserver) {
    themeObserver.disconnect();
    themeObserver = null;
  }
  pipMountEl.value = null;
  pipWindow = null;
  isOpen.value = false;
  isCollapsed.value = false;
  unreadCount.value = 0;
  emit('open-change', false);
}

async function openFloatingWindow(): Promise<'pip' | 'popup' | 'failed'> {
  if (pipWindow && !pipWindow.closed) {
    pipWindow.focus();
    return 'pip';
  }

  let win: Window | null = null;
  let mode: 'pip' | 'popup' = 'pip';

  const docPip = (window as unknown as {
    documentPictureInPicture?: {
      requestWindow: (opts: { width: number; height: number }) => Promise<Window>;
    };
  }).documentPictureInPicture;

  if (docPip && typeof docPip.requestWindow === 'function') {
    try {
      win = await docPip.requestWindow({
        width: EXPANDED_WIDTH,
        height: EXPANDED_HEIGHT,
      });
      mode = 'pip';
    } catch {
      win = null;
    }
  }

  if (!win) {
    win = window.open(
      '',
      'live_studio_floating_chat',
      `width=${EXPANDED_WIDTH},height=${EXPANDED_HEIGHT},menubar=no,toolbar=no,location=no,status=no,resizable=yes`,
    );
    mode = 'popup';
  }

  if (!win) return 'failed';

  pipWindow = win;
  syncStylesToWindow(win);

  const root = win.document.createElement('div');
  root.id = 'studio-pip-root';
  win.document.body.innerHTML = '';
  win.document.body.appendChild(root);

  pipMountEl.value = root;
  isOpen.value = true;
  isCollapsed.value = false;
  unreadCount.value = 0;
  lastKnownMsgCount = props.messages.length;
  emit('open-change', true);

  themeObserver = new MutationObserver(() => {
    if (pipWindow && !pipWindow.closed) {
      pipWindow.document.documentElement.dataset.theme =
        document.documentElement.dataset.theme || 'light';
    }
  });
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
  });

  win.addEventListener('pagehide', cleanupWindow, { once: true });
  win.addEventListener('beforeunload', cleanupWindow, { once: true });

  scrollToBottom();
  return mode;
}

function closeFloatingWindow() {
  if (pipWindow && !pipWindow.closed) {
    try {
      pipWindow.close();
    } catch {
      // ignore
    }
  }
  cleanupWindow();
}

function toggleCollapse() {
  isCollapsed.value = !isCollapsed.value;
  if (pipWindow && !pipWindow.closed) {
    try {
      const targetHeight = isCollapsed.value ? COLLAPSED_HEIGHT : EXPANDED_HEIGHT;
      const chromeOffset = Math.max(0, pipWindow.outerHeight - pipWindow.innerHeight);
      pipWindow.resizeTo(EXPANDED_WIDTH, targetHeight + chromeOffset);
    } catch {
      // 部分环境下忽略 resizeTo 限制
    }
  }
  if (!isCollapsed.value) {
    unreadCount.value = 0;
    scrollToBottom();
  }
}

function onSubmitReply() {
  const text = draft.value.trim();
  if (!text || props.sendingChat) return;
  emit('send-message', text);
  draft.value = '';
}

watch(
  () => props.messages.length,
  (nextLen) => {
    if (!isOpen.value) {
      lastKnownMsgCount = nextLen;
      return;
    }
    if (nextLen > lastKnownMsgCount) {
      if (isCollapsed.value) {
        unreadCount.value += nextLen - lastKnownMsgCount;
      } else {
        scrollToBottom();
      }
    }
    lastKnownMsgCount = nextLen;
  },
);

onBeforeUnmount(() => {
  closeFloatingWindow();
});

defineExpose({
  openFloatingWindow,
  closeFloatingWindow,
  isOpen,
});
</script>

<template>
  <Teleport v-if="pipMountEl" :to="pipMountEl">
    <div class="pip-shell">
      <!-- 顶部迷你状态条（仿腾讯会议悬浮条） -->
      <div class="pip-bar" :class="{ 'is-collapsed': isCollapsed }">
        <div class="pip-bar-left">
          <span v-if="isLive && isPaused" class="pip-live-badge is-idle">⏸ 已中断</span>
          <span v-else-if="isLive" class="pip-live-badge tabular-nums">
            <span class="pip-dot" /> {{ formatDuration(liveSeconds) }}
          </span>
          <span v-else class="pip-live-badge is-idle">待开播</span>

          <div class="pip-metrics tabular-nums">
            <span v-if="displayOnline !== null">在线 {{ displayOnline }}</span>
            <span v-if="displayLike !== null">👍 {{ displayLike }}</span>
          </div>
        </div>

        <div class="pip-bar-actions">
          <button
            type="button"
            class="pip-icon-btn"
            :class="{
              'is-muted': hasMicTrack && (micMuted || micVolume === 0),
              'is-active': hasMicTrack && !micMuted && micVolume > 0,
            }"
            :title="!hasMicTrack ? '开启麦克风' : (micMuted || micVolume === 0 ? '取消静音' : '静音麦克风')"
            @click="emit('toggle-mic')"
          >
            {{ !hasMicTrack ? '开麦' : (micMuted || micVolume === 0 ? '已静音' : '麦开') }}
          </button>

          <button
            type="button"
            class="pip-icon-btn"
            :title="isCollapsed ? '展开评论互动' : '折叠为顶部迷你条'"
            @click="toggleCollapse"
          >
            <span>{{ isCollapsed ? '展开' : '收起' }}</span>
            <span v-if="isCollapsed && unreadCount > 0" class="pip-unread-badge">
              {{ unreadCount > 99 ? '99+' : unreadCount }}
            </span>
          </button>
        </div>
      </div>

      <!-- 展开态：实时带头像评论流 + 快速回复框 -->
      <template v-if="!isCollapsed">
        <div ref="feedRef" class="pip-feed">
          <div v-if="!messages.length" class="pip-empty">
            观众发送的实时评论将自动滚入此处
          </div>
          <div
            v-for="msg in messages"
            :key="msg.id"
            class="pip-msg"
          >
            <UserAvatar
              :src="msg.sender_avatar_url"
              :name="msg.sender_name"
              :size="28"
              :role="msg.sender_badge === '主持人' ? 'host' : (msg.sender_badge ? 'assistant' : 'viewer')"
            />
            <div class="pip-msg-body">
              <div class="pip-msg-head">
                <span
                  v-if="msg.sender_badge"
                  class="pill"
                  :class="msg.sender_badge === '主持人' ? 'pill-host' : 'pill-assistant'"
                >
                  {{ msg.sender_badge }}
                </span>
                <span class="pip-msg-name">{{ msg.sender_name }}</span>
              </div>
              <div class="pip-msg-text">{{ msg.content }}</div>
            </div>
          </div>
        </div>

        <form class="pip-form" @submit.prevent="onSubmitReply">
          <input
            v-model="draft"
            class="pip-input"
            :disabled="sendingChat"
            placeholder="以主持人身份快速回复..."
            maxlength="500"
          />
          <button
            type="submit"
            class="pip-send-btn"
            :disabled="sendingChat || !draft.trim()"
          >
            {{ sendingChat ? '...' : '发送' }}
          </button>
        </form>
      </template>
    </div>
  </Teleport>
</template>
