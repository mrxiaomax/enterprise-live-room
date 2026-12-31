<script setup lang="ts" generic="T extends string | number = string">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, type CSSProperties } from 'vue';

export interface DarkSelectOption<V extends string | number = string> {
  value: V;
  label: string;
  hint?: string;
  disabled?: boolean;
}

const props = defineProps<{
  modelValue: T;
  options: DarkSelectOption<T>[];
  placeholder?: string;
  disabled?: boolean;
}>();

const emit = defineEmits<{
  (e: 'update:modelValue', value: T): void;
  (e: 'change', value: T): void;
}>();

const rootRef = ref<HTMLDivElement | null>(null);
const menuRef = ref<HTMLDivElement | null>(null);
const open = ref(false);
const menuStyle = ref<CSSProperties>({});
const activeIndex = ref(-1);

const selectedOption = computed(() =>
  props.options.find((opt) => opt.value === props.modelValue) ?? null,
);

function viewportSize() {
  const vw = Math.min(window.innerWidth, document.documentElement.clientWidth || window.innerWidth);
  const vh = Math.min(window.innerHeight, document.documentElement.clientHeight || window.innerHeight);
  return { vw, vh };
}

function updatePosition() {
  const el = rootRef.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  const { vw, vh } = viewportSize();
  const margin = 8;
  const gap = 6;
  const spaceBelow = Math.max(0, vh - rect.bottom - margin);
  const spaceAbove = Math.max(0, rect.top - margin);
  const estimatedHeight = Math.min(280, Math.max(1, props.options.length) * 42 + 24);
  const openUp = spaceBelow < estimatedHeight && spaceAbove > spaceBelow;
  const available = Math.max(60, Math.floor((openUp ? spaceAbove : spaceBelow) - gap));
  const maxHeight = Math.min(280, available);

  const minWidth = Math.max(rect.width, 110);
  const maxWidth = Math.min(540, vw - margin * 2);
  const left = Math.max(margin, Math.min(rect.left, vw - minWidth - margin));

  if (openUp) {
    menuStyle.value = {
      position: 'fixed',
      left: `${left}px`,
      top: `${Math.max(margin + maxHeight, rect.top - gap)}px`,
      transform: 'translateY(-100%)',
      minWidth: `${minWidth}px`,
      maxWidth: `${maxWidth}px`,
      maxHeight: `${maxHeight}px`,
    };
  } else {
    menuStyle.value = {
      position: 'fixed',
      left: `${left}px`,
      top: `${rect.bottom + gap}px`,
      minWidth: `${minWidth}px`,
      maxWidth: `${maxWidth}px`,
      maxHeight: `${maxHeight}px`,
    };
  }
}

function clampMenuBounds() {
  const menu = menuRef.value;
  const trigger = rootRef.value;
  if (!menu || !trigger) return;
  const { vw, vh } = viewportSize();
  const margin = 8;
  const gap = 6;
  const rect = menu.getBoundingClientRect();
  const next: CSSProperties = { ...menuStyle.value };
  let changed = false;

  if (rect.right > vw - margin) {
    next.left = `${Math.max(margin, vw - margin - rect.width)}px`;
    changed = true;
  }
  if (rect.bottom > vh - margin) {
    const tRect = trigger.getBoundingClientRect();
    const spaceAbove = Math.max(0, tRect.top - margin);
    const spaceBelow = Math.max(0, vh - tRect.bottom - margin);
    if (spaceAbove > spaceBelow) {
      const mh = Math.min(280, Math.max(60, Math.floor(spaceAbove - gap)));
      next.top = `${tRect.top - gap}px`;
      next.transform = 'translateY(-100%)';
      next.maxHeight = `${mh}px`;
    } else {
      const mh = Math.max(60, Math.floor(vh - margin - rect.top));
      next.maxHeight = `${mh}px`;
    }
    changed = true;
  }
  if (changed) {
    menuStyle.value = next;
  }
}

function moveHighlight(step: 1 | -1) {
  const len = props.options.length;
  if (len === 0) return;
  let idx = activeIndex.value;
  for (let i = 0; i < len; i += 1) {
    idx = (idx + step + len) % len;
    if (!props.options[idx]?.disabled) {
      activeIndex.value = idx;
      return;
    }
  }
}

function toggleOpen() {
  if (props.disabled) return;
  if (!open.value) {
    updatePosition();
    activeIndex.value = props.options.findIndex((o) => o.value === props.modelValue && !o.disabled);
    open.value = true;
    void nextTick(clampMenuBounds);
  } else {
    open.value = false;
  }
}

function choose(value: T) {
  open.value = false;
  if (value !== props.modelValue) {
    emit('update:modelValue', value);
    emit('change', value);
  }
}

function onTriggerKeyDown(ev: KeyboardEvent) {
  if (props.disabled) return;
  if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
    ev.preventDefault();
    if (!open.value) {
      toggleOpen();
    } else {
      moveHighlight(ev.key === 'ArrowDown' ? 1 : -1);
    }
  } else if (ev.key === 'Enter' || ev.key === ' ') {
    if (open.value && activeIndex.value >= 0) {
      const opt = props.options[activeIndex.value];
      if (opt && !opt.disabled) {
        ev.preventDefault();
        choose(opt.value);
      }
    }
  } else if (ev.key === 'Tab') {
    open.value = false;
  }
}

function onDocMouseDown(ev: MouseEvent) {
  if (!open.value) return;
  const target = ev.target as Node;
  if (rootRef.value?.contains(target)) return;
  if (menuRef.value?.contains(target)) return;
  open.value = false;
}

function onDocKeyDown(ev: KeyboardEvent) {
  if (open.value && ev.key === 'Escape') {
    open.value = false;
  }
}

function onViewportResize() {
  if (!open.value) return;
  updatePosition();
  void nextTick(clampMenuBounds);
}

function onAnyScroll(ev: Event) {
  if (!open.value) return;
  if (ev.target && menuRef.value && menuRef.value.contains(ev.target as Node)) return;
  // 父容器或弹窗滚动时自动收起，防止下拉菜单漂移脱锚
  open.value = false;
}

watch(() => props.disabled, (isDisabled) => {
  if (isDisabled && open.value) {
    open.value = false;
  }
});

onMounted(() => {
  document.addEventListener('mousedown', onDocMouseDown);
  document.addEventListener('keydown', onDocKeyDown);
  window.addEventListener('resize', onViewportResize);
  window.addEventListener('scroll', onAnyScroll, true);
});

onBeforeUnmount(() => {
  document.removeEventListener('mousedown', onDocMouseDown);
  document.removeEventListener('keydown', onDocKeyDown);
  window.removeEventListener('resize', onViewportResize);
  window.removeEventListener('scroll', onAnyScroll, true);
});
</script>

<template>
  <div ref="rootRef" class="dark-select" :class="{ open, disabled }">
    <button
      type="button"
      class="ds-trigger"
      :disabled="disabled"
      role="combobox"
      :aria-expanded="open"
      @click="toggleOpen"
      @keydown="onTriggerKeyDown"
    >
      <span class="ds-value" :class="{ placeholder: !selectedOption }">
        {{ selectedOption ? selectedOption.label : (placeholder || '请选择') }}
      </span>
      <svg class="ds-chevron" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M4 6l4 4 4-4"
          stroke="currentColor"
          stroke-width="1.6"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
    </button>

    <Teleport to="body">
      <div
        v-if="open"
        ref="menuRef"
        class="ds-menu"
        :style="menuStyle"
        role="listbox"
      >
        <div v-if="options.length === 0" class="ds-empty">暂无可选项</div>
        <button
          v-for="(opt, idx) in options"
          :key="String(opt.value)"
          type="button"
          class="ds-option"
          :class="{
            active: opt.value === modelValue,
            highlighted: idx === activeIndex && !opt.disabled,
            disabled: Boolean(opt.disabled),
          }"
          :disabled="Boolean(opt.disabled)"
          role="option"
          :aria-selected="opt.value === modelValue"
          @mouseenter="!opt.disabled && (activeIndex = idx)"
          @click="!opt.disabled && choose(opt.value)"
        >
          <span class="ds-opt-main">
            <span class="ds-opt-label">{{ opt.label }}</span>
            <span v-if="opt.hint" class="ds-opt-hint">{{ opt.hint }}</span>
          </span>
          <span v-if="opt.value === modelValue" class="ds-check">✓</span>
        </button>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.dark-select {
  position: relative;
  width: 100%;
  min-width: 0;
}
.ds-trigger {
  width: 100%;
  height: 40px;
  padding: 0 13px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-subtle);
  background: var(--bg-input);
  color: var(--text-primary);
  font-size: 14px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  transition: border-color 0.15s ease, box-shadow 0.15s ease, background 0.15s ease;
  text-align: left;
}
.ds-trigger:hover:not(:disabled) {
  border-color: var(--border-strong);
  background: var(--bg-input-hover);
}
.ds-trigger:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.dark-select.open .ds-trigger,
.ds-trigger:focus-visible {
  outline: none;
  border-color: var(--accent);
  box-shadow: 0 0 0 3px rgba(255, 90, 31, 0.15);
}
.ds-value {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ds-value.placeholder {
  color: var(--text-muted);
}
.ds-chevron {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  color: var(--text-secondary);
  transition: transform 0.16s ease, color 0.16s ease;
}
.dark-select.open .ds-chevron {
  transform: rotate(180deg);
  color: var(--accent);
}

.ds-menu {
  z-index: 4000;
  padding: 5px;
  border-radius: 10px;
  background: var(--bg-menu);
  border: 1px solid var(--border-strong);
  box-shadow: var(--shadow-menu);
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.ds-option {
  width: 100%;
  padding: 8px 10px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: var(--text-primary);
  font-size: 13px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  text-align: left;
  transition: background 0.12s ease, color 0.12s ease;
}
.ds-option:hover,
.ds-option.highlighted {
  background: var(--bg-subtle-hover);
  color: var(--text-primary);
}
.ds-empty {
  padding: 10px 12px;
  font-size: 12px;
  color: var(--text-muted);
  text-align: center;
}
.ds-option.active {
  background: var(--accent-soft);
  color: var(--text-primary);
  font-weight: 600;
}
.ds-option.disabled {
  opacity: 0.48;
  cursor: not-allowed;
}
.ds-option.disabled:hover {
  background: transparent;
  color: var(--text-primary);
}
.ds-opt-main {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.ds-opt-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ds-opt-hint {
  font-size: 11px;
  color: var(--text-muted);
  font-weight: 400;
  flex-shrink: 0;
}
.ds-option.active .ds-opt-hint {
  color: var(--accent-text);
}
.ds-check {
  color: var(--accent);
  font-size: 12px;
  font-weight: 700;
  flex-shrink: 0;
}
</style>
