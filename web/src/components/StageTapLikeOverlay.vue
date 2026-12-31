<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue';

interface TapSpark {
  dx: number;
  dy: number;
  color: string;
  size: number;
}

interface StageBurst {
  id: number;
  x: number;
  y: number;
  rotate: number;
  kind: 'heart' | 'flame';
  sparks: TapSpark[];
}

const SPARK_COLORS = ['#ff3b6b', '#ff6b2b', '#fbbf24', '#f472b6', '#fb923c', '#fde68a'];
const MAX_BURSTS = 14;

const bursts = ref<StageBurst[]>([]);
let nextId = 1;
const timers = new Set<ReturnType<typeof setTimeout>>();

function spawnAt(x: number, y: number) {
  const id = nextId++;
  const sparks: TapSpark[] = [];
  const sparkCount = 7;
  for (let i = 0; i < sparkCount; i += 1) {
    const angle = (Math.PI * 2 * i) / sparkCount + (Math.random() - 0.5) * 0.45;
    const dist = 34 + Math.random() * 26;
    sparks.push({
      dx: Math.round(Math.cos(angle) * dist),
      dy: Math.round(Math.sin(angle) * dist),
      color: SPARK_COLORS[Math.floor(Math.random() * SPARK_COLORS.length)]!,
      size: 5 + Math.round(Math.random() * 4),
    });
  }

  const item: StageBurst = {
    id,
    x: Math.round(x),
    y: Math.round(y),
    rotate: Math.round((Math.random() - 0.5) * 40),
    kind: Math.random() < 0.24 ? 'flame' : 'heart',
    sparks,
  };
  bursts.value.push(item);
  if (bursts.value.length > MAX_BURSTS) {
    bursts.value.splice(0, bursts.value.length - MAX_BURSTS);
  }
  const timer = setTimeout(() => {
    timers.delete(timer);
    bursts.value = bursts.value.filter((b) => b.id !== id);
  }, 780);
  timers.add(timer);
}

defineExpose({ spawnAt });

onBeforeUnmount(() => {
  for (const t of timers) clearTimeout(t);
  timers.clear();
  bursts.value = [];
});
</script>

<template>
  <div class="stage-like-overlay" aria-hidden="true">
    <div
      v-for="b in bursts"
      :key="b.id"
      class="tap-burst"
      :style="{ left: `${b.x}px`, top: `${b.y}px`, '--burst-rot': `${b.rotate}deg` }"
    >
      <div class="burst-ring" />
      <div class="burst-icon" :class="b.kind === 'flame' ? 'is-flame' : 'is-heart'">
        <svg v-if="b.kind === 'heart'" viewBox="0 0 24 24" fill="currentColor">
          <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z" />
        </svg>
        <svg v-else viewBox="0 0 24 24" fill="currentColor">
          <path d="M13.5 2.2c.3 2.7-.9 4.7-2.4 6.4-1.2 1.3-2.1 2.5-2.1 4.2 0 1.3.9 2.4 2.2 2.4 1.5 0 2.5-1.2 2.5-2.8 0-.8-.2-1.5-.5-2.1 2.7 1.3 4.8 4 4.8 7.1 0 3.5-2.9 6.1-6.5 6.1S5 20.9 5 17.3c0-3.1 1.8-5.7 4.2-8.2 1.8-1.9 3.6-3.9 4.3-6.9z" />
        </svg>
      </div>
      <span
        v-for="(s, idx) in b.sparks"
        :key="idx"
        class="burst-spark"
        :style="{
          '--dx': `${s.dx}px`,
          '--dy': `${s.dy}px`,
          background: s.color,
          width: `${s.size}px`,
          height: `${s.size}px`,
        }"
      />
    </div>
  </div>
</template>

<style scoped>
.stage-like-overlay {
  position: absolute;
  inset: 0;
  pointer-events: none;
  overflow: hidden;
  z-index: 9;
}
.tap-burst {
  position: absolute;
  width: 0;
  height: 0;
  transform: translate(-50%, -50%);
}
.burst-ring {
  position: absolute;
  left: -26px;
  top: -26px;
  width: 52px;
  height: 52px;
  border-radius: 50%;
  border: 2px solid rgba(255, 90, 115, 0.75);
  animation: burst-ring-pop 0.52s cubic-bezier(0.16, 1, 0.3, 1) forwards;
}
.burst-icon {
  position: absolute;
  left: -34px;
  top: -34px;
  width: 68px;
  height: 68px;
  will-change: transform, opacity;
  animation: burst-heart-pop 0.74s cubic-bezier(0.22, 1.35, 0.36, 1) forwards;
}
.burst-icon svg {
  width: 100%;
  height: 100%;
  display: block;
}
.burst-icon.is-heart {
  color: #ff3366;
  filter: drop-shadow(0 8px 22px rgba(255, 51, 102, 0.55));
}
.burst-icon.is-flame {
  color: #ff6b2b;
  filter: drop-shadow(0 8px 22px rgba(255, 107, 43, 0.55));
}
.burst-spark {
  position: absolute;
  left: -3px;
  top: -3px;
  border-radius: 50%;
  will-change: transform, opacity;
  animation: burst-spark-fly 0.62s cubic-bezier(0.16, 1, 0.3, 1) forwards;
}

@keyframes burst-ring-pop {
  0% {
    opacity: 0.9;
    transform: scale(0.35);
  }
  100% {
    opacity: 0;
    transform: scale(1.85);
  }
}
@keyframes burst-heart-pop {
  0% {
    opacity: 0;
    transform: scale(0.3) rotate(var(--burst-rot));
  }
  20% {
    opacity: 1;
    transform: scale(1.18) rotate(var(--burst-rot));
  }
  42% {
    opacity: 1;
    transform: scale(0.96) translateY(-6px) rotate(var(--burst-rot));
  }
  100% {
    opacity: 0;
    transform: scale(1.38) translateY(-48px) rotate(var(--burst-rot));
  }
}
@keyframes burst-spark-fly {
  0% {
    opacity: 1;
    transform: translate3d(0, 0, 0) scale(1);
  }
  100% {
    opacity: 0;
    transform: translate3d(var(--dx), var(--dy), 0) scale(0.2);
  }
}
</style>
