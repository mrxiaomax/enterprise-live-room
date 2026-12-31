<script setup lang="ts">
import { computed, ref, watch } from 'vue';

const props = withDefaults(
  defineProps<{
    src?: string | null;
    name: string;
    size?: number;
    role?: 'host' | 'assistant' | 'viewer';
  }>(),
  {
    src: null,
    size: 28,
    role: 'viewer',
  },
);

const imgFailed = ref(false);

watch(
  () => props.src,
  () => {
    imgFailed.value = false;
  },
);

const PALETTES: ReadonlyArray<readonly [string, string]> = [
  ['#5b7fa6', '#3d5a80'], // 雾霾蓝
  ['#6c8c78', '#4a6b57'], // 鼠尾草绿
  ['#9b7a8e', '#76566a'], // 烟紫灰
  ['#a88263', '#855f42'], // 暖陶棕
  ['#5f8f99', '#3f6d77'], // 青瓷蓝
  ['#8d82a8', '#685d85'], // 丁香紫
  ['#a87474', '#855252'], // 豆沙红
  ['#7b8b65', '#5a6a46'], // 橄榄青
];

const showImage = computed(() => Boolean(props.src && props.src.trim()) && !imgFailed.value);

const initialChar = computed(() => {
  const trimmed = (props.name || '').trim();
  if (!trimmed) return '?';
  return Array.from(trimmed)[0]?.toUpperCase() || '?';
});

const fallbackGradient = computed(() => {
  if (props.role === 'host') {
    return 'linear-gradient(135deg, #ff6a2b, #e04610)';
  }
  if (props.role === 'assistant') {
    return 'linear-gradient(135deg, #38bdf8, #0284c7)';
  }
  const str = (props.name || 'viewer').trim();
  let hash = 0;
  for (let i = 0; i < str.length; i += 1) {
    hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
  }
  const pair = PALETTES[hash % PALETTES.length] ?? PALETTES[0]!;
  return `linear-gradient(135deg, ${pair[0]}, ${pair[1]})`;
});

const boxStyle = computed(() => ({
  width: `${props.size}px`,
  height: `${props.size}px`,
  fontSize: `${Math.max(11, Math.round(props.size * 0.44))}px`,
  background: showImage.value ? 'var(--bg-elevated)' : fallbackGradient.value,
}));
</script>

<template>
  <span
    class="user-avatar"
    :class="{
      'is-host': role === 'host',
      'is-assistant': role === 'assistant',
    }"
    :style="boxStyle"
    :title="name"
    aria-hidden="true"
  >
    <img
      v-if="showImage"
      :src="src!"
      :alt="name"
      class="user-avatar-img"
      loading="lazy"
      decoding="async"
      @error="imgFailed = true"
    />
    <span v-else class="user-avatar-initial">{{ initialChar }}</span>
  </span>
</template>

<style scoped>
.user-avatar {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  flex-shrink: 0;
  overflow: hidden;
  color: #fff;
  font-weight: 600;
  line-height: 1;
  user-select: none;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.14);
}
.user-avatar.is-host {
  box-shadow: 0 0 0 1.5px var(--accent);
}
.user-avatar.is-assistant {
  box-shadow: 0 0 0 1.5px var(--sky);
}
.user-avatar-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.user-avatar-initial {
  letter-spacing: 0;
}
</style>
