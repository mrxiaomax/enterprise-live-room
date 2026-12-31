<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';

import type { DanmakuConfig } from '../types';

export interface DanmakuBullet {
  id: number;
  text: string;
  badge?: string | null;
  lane: number;
  durationSec: number;
  travelPx: number;
}

const props = defineProps<{
  config: DanmakuConfig;
  viewerEnabled: boolean;
}>();

const layerRef = ref<HTMLDivElement | null>(null);
const bullets = ref<DanmakuBullet[]>([]);
let bulletSeq = 1;
const laneFreeAt = new Map<number, number>();
const activeTimers = new Set<ReturnType<typeof setTimeout>>();

const active = computed(() => props.config.enabled && props.viewerEnabled);

function clearAllBullets() {
  for (const t of activeTimers) clearTimeout(t);
  activeTimers.clear();
  bullets.value = [];
  laneFreeAt.clear();
}

watch(active, (isOn) => {
  if (!isOn) clearAllBullets();
});

onBeforeUnmount(() => {
  clearAllBullets();
});

const laneCount = computed(() => {
  if (props.config.area === 'top') return 3;
  if (props.config.area === 'half') return 5;
  return 9;
});

const baseDuration = computed(() => {
  if (props.config.speed === 'slow') return 12;
  if (props.config.speed === 'fast') return 6;
  return 9;
});

function push(text: string, badge?: string | null) {
  if (!active.value || !text.trim()) return;
  const now = Date.now();
  const maxLanes = laneCount.value;
  let chosenLane = 0;
  let earliest = Infinity;
  for (let i = 0; i < maxLanes; i += 1) {
    const freeAt = laneFreeAt.get(i) ?? 0;
    if (freeAt <= now) {
      chosenLane = i;
      break;
    }
    if (freeAt < earliest) {
      earliest = freeAt;
      chosenLane = i;
    }
  }
  const durationSec = baseDuration.value + (Math.random() * 1.4 - 0.5);
  const containerWidth = layerRef.value?.clientWidth || 720;
  laneFreeAt.set(chosenLane, now + Math.max(1600, Math.min(3600, text.length * 140)));
  const id = bulletSeq++;
  bullets.value.push({ id, text, badge, lane: chosenLane, durationSec, travelPx: containerWidth });
  const timer = setTimeout(() => {
    activeTimers.delete(timer);
    bullets.value = bullets.value.filter((b) => b.id !== id);
  }, durationSec * 1000 + 200);
  activeTimers.add(timer);
}

defineExpose({ push });
</script>

<template>
  <div
    v-if="active"
    ref="layerRef"
    class="danmaku-layer"
    :class="`area-${config.area}`"
    :style="{
      opacity: config.opacity,
      '--dm-font-size': `${config.fontSize}px`,
    }"
    aria-hidden="true"
  >
    <div
      v-for="item in bullets"
      :key="item.id"
      class="dm-bullet"
      :class="{ 'dm-staff': Boolean(item.badge) }"
      :style="{
        top: `${item.lane * (config.fontSize + 14) + 10}px`,
        animationDuration: `${item.durationSec}s`,
        '--dm-travel': `${item.travelPx}px`,
      }"
    >
      <span v-if="item.badge" class="dm-badge">{{ item.badge }}</span>
      <span>{{ item.text }}</span>
    </div>
  </div>
</template>

<style scoped>
.danmaku-layer {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
  z-index: 6;
}
.danmaku-layer.area-top {
  height: 28%;
}
.danmaku-layer.area-half {
  height: 52%;
}
.danmaku-layer.area-full {
  height: 86%;
}
.dm-bullet {
  position: absolute;
  left: 100%;
  white-space: nowrap;
  font-size: var(--dm-font-size, 18px);
  font-weight: 600;
  color: #ffffff;
  text-shadow: 0 1px 4px rgba(0, 0, 0, 0.85), 0 0 2px rgba(0, 0, 0, 0.9);
  display: inline-flex;
  align-items: center;
  gap: 6px;
  will-change: transform;
  animation-name: dmFly;
  animation-timing-function: linear;
  animation-fill-mode: forwards;
}
.dm-staff {
  color: #fde68a;
}
.dm-badge {
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 4px;
  background: rgba(255, 90, 31, 0.88);
  color: #fff;
  text-shadow: none;
}
@keyframes dmFly {
  from {
    transform: translateX(0);
  }
  to {
    transform: translateX(calc(-1 * var(--dm-travel, 720px) - 120%));
  }
}
</style>
