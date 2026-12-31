<script setup lang="ts">
import { useSiteTheme } from '../composables/useAdminTheme';

defineProps<{
  showLabel?: boolean;
}>();

const { siteTheme, toggleTheme } = useSiteTheme();
</script>

<template>
  <button
    type="button"
    class="theme-toggle-btn"
    :class="{ 'with-label': showLabel }"
    :title="siteTheme === 'dark' ? '切换为浅色主题' : '切换为深色主题'"
    :aria-label="siteTheme === 'dark' ? '切换为浅色主题' : '切换为深色主题'"
    @click="toggleTheme"
  >
    <svg
      v-if="siteTheme === 'dark'"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
    </svg>
    <svg
      v-else
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79Z" />
    </svg>
    <span v-if="showLabel">{{ siteTheme === 'dark' ? '浅色' : '深色' }}</span>
  </button>
</template>

<style scoped>
.theme-toggle-btn {
  height: 32px;
  min-width: 32px;
  padding: 0 8px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  color: var(--text-secondary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  flex-shrink: 0;
  transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
}
.theme-toggle-btn svg {
  width: 15px;
  height: 15px;
  flex-shrink: 0;
}
.theme-toggle-btn:hover {
  background: var(--bg-subtle-hover);
  border-color: var(--border-strong);
  color: var(--text-primary);
}
</style>
