<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';

const props = withDefaults(
  defineProps<{
    modelValue: number;
    min?: number;
    max?: number;
    step?: number;
    disabled?: boolean;
    ariaLabel?: string;
  }>(),
  {
    min: 0,
    max: 1_000_000,
    step: 1,
    disabled: false,
    ariaLabel: '数值',
  },
);

const emit = defineEmits<{
  (e: 'update:modelValue', value: number): void;
}>();

const inputText = ref(String(clamp(props.modelValue)));
let holdTimeout: ReturnType<typeof setTimeout> | null = null;
let holdInterval: ReturnType<typeof setInterval> | null = null;

function clamp(raw: number): number {
  const safe = Number.isFinite(raw) ? Math.round(raw) : props.min;
  return Math.min(props.max, Math.max(props.min, safe));
}

watch(
  () => props.modelValue,
  (val) => {
    const clamped = clamp(val);
    if (String(clamped) !== inputText.value) {
      inputText.value = String(clamped);
    }
  },
);

const currentValue = computed(() => clamp(props.modelValue));
const canDecrement = computed(() => !props.disabled && currentValue.value > props.min);
const canIncrement = computed(() => !props.disabled && currentValue.value < props.max);

function commit(next: number) {
  const clamped = clamp(next);
  inputText.value = String(clamped);
  if (clamped !== props.modelValue) {
    emit('update:modelValue', clamped);
  }
}

function stepBy(delta: number) {
  if (props.disabled) return;
  const parsed = inputText.value.trim() === '' ? props.modelValue : Number(inputText.value);
  const base = Number.isFinite(parsed) ? Math.round(parsed) : currentValue.value;
  commit(base + delta);
}

function stopHold() {
  if (holdTimeout) {
    clearTimeout(holdTimeout);
    holdTimeout = null;
  }
  if (holdInterval) {
    clearInterval(holdInterval);
    holdInterval = null;
  }
}

function startHold(direction: 1 | -1, ev: PointerEvent) {
  if (props.disabled) return;
  if (ev.button !== 0) return;
  ev.preventDefault();
  stopHold();
  const delta = direction * props.step;
  stepBy(delta);
  holdTimeout = setTimeout(() => {
    holdTimeout = null;
    holdInterval = setInterval(() => {
      if ((direction > 0 && !canIncrement.value) || (direction < 0 && !canDecrement.value)) {
        stopHold();
        return;
      }
      stepBy(delta);
    }, 70);
  }, 360);
}

function onInput(ev: Event) {
  const target = ev.target as HTMLInputElement;
  const digitsOnly = target.value.replace(/[^\d]/g, '');
  inputText.value = digitsOnly;
  if (target.value !== digitsOnly) {
    target.value = digitsOnly;
  }
  if (digitsOnly === '') return;
  const clamped = clamp(Number(digitsOnly));
  if (clamped !== props.modelValue) {
    emit('update:modelValue', clamped);
  }
}

function onBlur() {
  if (inputText.value.trim() === '') {
    commit(props.min);
    return;
  }
  commit(Number(inputText.value));
}

function onKeydown(ev: KeyboardEvent) {
  if (props.disabled) return;
  if (ev.key === 'ArrowUp') {
    ev.preventDefault();
    stepBy(props.step);
  } else if (ev.key === 'ArrowDown') {
    ev.preventDefault();
    stepBy(-props.step);
  }
}

onBeforeUnmount(() => {
  stopHold();
});
</script>

<template>
  <div class="dark-num" :class="{ disabled }">
    <input
      :value="inputText"
      type="text"
      inputmode="numeric"
      role="spinbutton"
      class="dn-input tabular-nums"
      :disabled="disabled"
      :aria-label="ariaLabel"
      :aria-valuenow="currentValue"
      :aria-valuemin="min"
      :aria-valuemax="max"
      @input="onInput"
      @blur="onBlur"
      @keydown="onKeydown"
    />
    <div class="dn-controls">
      <button
        type="button"
        class="dn-btn dn-up"
        tabindex="-1"
        aria-label="递增"
        :disabled="!canIncrement"
        @pointerdown="startHold(1, $event)"
        @pointerup="stopHold"
        @pointerleave="stopHold"
        @pointercancel="stopHold"
      >
        <svg viewBox="0 0 12 12" fill="none" aria-hidden="true">
          <path d="M3 7.5L6 4.5L9 7.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      </button>
      <button
        type="button"
        class="dn-btn dn-down"
        tabindex="-1"
        aria-label="递减"
        :disabled="!canDecrement"
        @pointerdown="startHold(-1, $event)"
        @pointerup="stopHold"
        @pointerleave="stopHold"
        @pointercancel="stopHold"
      >
        <svg viewBox="0 0 12 12" fill="none" aria-hidden="true">
          <path d="M3 4.5L6 7.5L9 4.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      </button>
    </div>
  </div>
</template>

<style scoped>
.dark-num {
  position: relative;
  display: flex;
  align-items: stretch;
  flex: 1;
  min-width: 0;
  height: 34px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-subtle);
  background: var(--bg-input);
  overflow: hidden;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}
.dark-num:hover:not(.disabled) {
  border-color: var(--border-strong);
}
.dark-num:focus-within:not(.disabled) {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px rgba(255, 90, 31, 0.18);
}
.dark-num.disabled {
  opacity: 0.55;
}
.dn-input {
  flex: 1;
  min-width: 0;
  border: none;
  background: transparent;
  color: var(--text-primary);
  font-size: 13px;
  padding: 0 10px;
  outline: none;
}
.dn-controls {
  display: flex;
  flex-direction: column;
  width: 26px;
  flex-shrink: 0;
  border-left: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
}
.dn-btn {
  flex: 1;
  border: none;
  background: transparent;
  color: var(--text-secondary);
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  user-select: none;
  transition: background 0.12s ease, color 0.12s ease;
}
.dn-btn svg {
  width: 11px;
  height: 11px;
}
.dn-up {
  border-bottom: 1px solid var(--border-subtle);
}
.dn-btn:hover:not(:disabled) {
  background: var(--accent-soft);
  color: var(--accent);
}
.dn-btn:active:not(:disabled) {
  background: rgba(255, 90, 31, 0.28);
}
.dn-btn:disabled {
  opacity: 0.3;
  cursor: not-allowed;
}
</style>
