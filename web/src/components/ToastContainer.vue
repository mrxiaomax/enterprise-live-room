<script setup lang="ts">
import { useToast } from '../composables/useToast';

const { toasts } = useToast();
</script>

<template>
  <div class="toast-stack" aria-live="polite">
    <div
      v-for="item in toasts"
      :key="item.id"
      class="toast-item"
      :class="`toast-${item.kind}`"
    >
      {{ item.text }}
    </div>
  </div>
</template>

<style scoped>
.toast-stack {
  position: fixed;
  top: 20px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 4500;
  max-width: calc(100vw - 24px);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  pointer-events: none;
}
.toast-item {
  padding: 9px 16px;
  border-radius: 12px;
  max-width: 100%;
  text-align: center;
  word-break: break-word;
  font-size: 13px;
  font-weight: 500;
  color: #fff;
  background: rgba(17, 23, 38, 0.94);
  border: 1px solid rgba(255, 255, 255, 0.16);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
  backdrop-filter: blur(8px);
}
.toast-success {
  border-color: rgba(16, 185, 129, 0.55);
  background: rgba(6, 78, 59, 0.92);
}
.toast-error {
  border-color: rgba(239, 68, 68, 0.55);
  background: rgba(127, 29, 29, 0.94);
}
</style>
