<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue';

type IconKind = 'heart-red' | 'flame' | 'thumb' | 'sparkle' | 'heart-pink';

interface FloatingParticle {
  id: number;
  kind: IconKind;
  swayA: number;
  swayB: number;
  driftX: number;
  rotStart: number;
  rotEnd: number;
  scale: number;
  durationMs: number;
  ambient: boolean;
}

defineProps<{
  comboCount?: number;
  comboPulseKey?: number;
}>();

const ICON_KINDS: IconKind[] = ['heart-red', 'flame', 'heart-pink', 'thumb', 'sparkle', 'heart-red'];
const MAX_PARTICLES = 26;

const particles = ref<FloatingParticle[]>([]);
let nextId = 1;
const timers = new Set<ReturnType<typeof setTimeout>>();

function spawn(options: { count?: number; ambient?: boolean } = {}) {
  const count = Math.max(1, Math.min(4, options.count ?? 1));
  const ambient = Boolean(options.ambient);
  for (let i = 0; i < count; i += 1) {
    const delay = i * (ambient ? 120 : 55);
    const addOne = () => {
      const id = nextId++;
      // 点赞按钮紧贴右侧屏幕边缘：S 形轨迹整体偏向左内侧，避免飘心冲出右屏外被裁切
      const swayOut = -(10 + Math.random() * (ambient ? 16 : 24));
      const swayBack = -(2 + Math.random() * 14);
      const driftX = -(6 + Math.random() * 34);
      const durationMs = (ambient ? 1650 : 1450) + Math.round(Math.random() * 450);
      const item: FloatingParticle = {
        id,
        kind: ICON_KINDS[Math.floor(Math.random() * ICON_KINDS.length)]!,
        swayA: Math.round(Math.random() > 0.35 ? swayOut : swayBack),
        swayB: Math.round(Math.random() > 0.35 ? swayBack : swayOut),
        driftX: Math.round(driftX),
        rotStart: Math.round((Math.random() - 0.5) * 24),
        rotEnd: Math.round((Math.random() - 0.5) * 30),
        scale: Number(((ambient ? 0.76 : 0.88) + Math.random() * 0.32).toFixed(2)),
        durationMs,
        ambient,
      };
      particles.value.push(item);
      if (particles.value.length > MAX_PARTICLES) {
        particles.value.splice(0, particles.value.length - MAX_PARTICLES);
      }
      const rmTimer = setTimeout(() => {
        timers.delete(rmTimer);
        particles.value = particles.value.filter((p) => p.id !== id);
      }, durationMs + 60);
      timers.add(rmTimer);
    };

    if (delay === 0) {
      addOne();
    } else {
      const t = setTimeout(() => {
        timers.delete(t);
        addOne();
      }, delay);
      timers.add(t);
    }
  }
}

defineExpose({ spawn });

onBeforeUnmount(() => {
  for (const t of timers) clearTimeout(t);
  timers.clear();
  particles.value = [];
});
</script>

<template>
  <div class="like-stream-layer" aria-hidden="true">
    <Transition name="combo-pop">
      <div
        v-if="comboCount && comboCount >= 2"
        :key="comboPulseKey"
        class="combo-badge tabular-nums"
      >
        <span class="combo-label">连赞</span>
        <span class="combo-x">×{{ comboCount }}</span>
      </div>
    </Transition>

    <div
      v-for="p in particles"
      :key="p.id"
      class="float-particle"
      :class="[`kind-${p.kind}`, { 'is-ambient': p.ambient }]"
      :style="{
        '--sway-a': `${p.swayA}px`,
        '--sway-b': `${p.swayB}px`,
        '--drift-x': `${p.driftX}px`,
        '--rot-start': `${p.rotStart}deg`,
        '--rot-end': `${p.rotEnd}deg`,
        '--p-scale': String(p.scale),
        '--p-dur': `${p.durationMs}ms`,
      }"
    >
      <!-- 红心 / 粉紫心 -->
      <svg v-if="p.kind === 'heart-red' || p.kind === 'heart-pink'" viewBox="0 0 24 24" fill="currentColor">
        <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z" />
      </svg>
      <!-- 星火直播橙 -->
      <svg v-else-if="p.kind === 'flame'" viewBox="0 0 24 24" fill="currentColor">
        <path d="M13.5 2.2c.3 2.7-.9 4.7-2.4 6.4-1.2 1.3-2.1 2.5-2.1 4.2 0 1.3.9 2.4 2.2 2.4 1.5 0 2.5-1.2 2.5-2.8 0-.8-.2-1.5-.5-2.1 2.7 1.3 4.8 4 4.8 7.1 0 3.5-2.9 6.1-6.5 6.1S5 20.9 5 17.3c0-3.1 1.8-5.7 4.2-8.2 1.8-1.9 3.6-3.9 4.3-6.9z" />
      </svg>
      <!-- 点赞拇指 -->
      <svg v-else-if="p.kind === 'thumb'" viewBox="0 0 24 24" fill="currentColor">
        <path d="M2 20h4V9H2v11zm20-10c0-1.1-.9-2-2-2h-6.3l.95-4.57.03-.32c0-.41-.17-.79-.44-1.06L13.17 1 7.59 6.59C7.22 6.95 7 7.45 7 8v10c0 1.1.9 2 2 2h9c.83 0 1.54-.5 1.84-1.22l3.02-7.05c.09-.23.14-.47.14-.73v-1z" />
      </svg>
      <!-- 璀璨星光 -->
      <svg v-else viewBox="0 0 24 24" fill="currentColor">
        <path d="M12 2l2.6 6.7L21.5 11l-6.9 2.3L12 20l-2.6-6.7L2.5 11l6.9-2.3L12 2z" />
      </svg>
    </div>
  </div>
</template>

<style scoped>
.like-stream-layer {
  position: absolute;
  right: 0;
  bottom: calc(100% + 6px);
  width: 112px;
  height: 240px;
  pointer-events: none;
  overflow: visible;
  z-index: 30;
}
.combo-badge {
  position: absolute;
  right: 0;
  bottom: 10px;
  display: inline-flex;
  align-items: baseline;
  gap: 3px;
  padding: 3px 9px;
  border-radius: 999px;
  background: linear-gradient(135deg, #ff3b6b 0%, #ff6b2b 100%);
  color: #fff;
  box-shadow: 0 6px 18px rgba(255, 68, 95, 0.45);
  border: 1px solid rgba(255, 255, 255, 0.28);
  white-space: nowrap;
  animation: combo-bump 0.24s cubic-bezier(0.22, 1.4, 0.36, 1);
  z-index: 32;
}
.combo-label {
  font-size: 11px;
  font-weight: 600;
  opacity: 0.92;
}
.combo-x {
  font-size: 14px;
  font-weight: 800;
  letter-spacing: -0.02em;
}
@keyframes combo-bump {
  0% {
    transform: scale(0.84) translateY(4px);
  }
  55% {
    transform: scale(1.14) translateY(-2px);
  }
  100% {
    transform: scale(1) translateY(0);
  }
}
.combo-pop-leave-active {
  transition: opacity 0.28s ease, transform 0.28s ease;
}
.combo-pop-leave-to {
  opacity: 0;
  transform: translateY(-8px) scale(0.88);
}

.float-particle {
  position: absolute;
  right: 10px;
  bottom: 0;
  width: 24px;
  height: 24px;
  will-change: transform, opacity;
  filter: drop-shadow(0 3px 8px rgba(0, 0, 0, 0.35));
  animation: like-float-s var(--p-dur) cubic-bezier(0.22, 0.61, 0.36, 1) forwards;
}
.float-particle svg {
  width: 100%;
  height: 100%;
  display: block;
}
.float-particle.is-ambient {
  filter: drop-shadow(0 2px 6px rgba(0, 0, 0, 0.25));
}
.kind-heart-red {
  color: #ff3b6b;
}
.kind-flame {
  color: #ff6b2b;
}
.kind-heart-pink {
  color: #ec4899;
}
.kind-thumb {
  color: #fb923c;
}
.kind-sparkle {
  color: #fbbf24;
}

@keyframes like-float-s {
  0% {
    opacity: 0;
    transform: translate3d(0, 0, 0) scale(0.32) rotate(var(--rot-start));
  }
  14% {
    opacity: 0.96;
    transform: translate3d(calc(var(--sway-a) * 0.45), -34px, 0) scale(calc(var(--p-scale) * 1.12)) rotate(calc(var(--rot-start) * 0.6));
  }
  44% {
    opacity: 0.95;
    transform: translate3d(var(--sway-a), -102px, 0) scale(var(--p-scale)) rotate(0deg);
  }
  74% {
    opacity: 0.62;
    transform: translate3d(var(--sway-b), -174px, 0) scale(calc(var(--p-scale) * 0.94)) rotate(calc(var(--rot-end) * 0.6));
  }
  100% {
    opacity: 0;
    transform: translate3d(var(--drift-x), -232px, 0) scale(calc(var(--p-scale) * 0.72)) rotate(var(--rot-end));
  }
}
</style>
