<script setup lang="ts">
defineProps<{
  name: string;
  logoUrl?: string | null;
  subtitle?: string;
  compact?: boolean;
}>();
</script>

<template>
  <div class="brand-lockup" :class="{ compact }">
    <img v-if="logoUrl" :src="logoUrl" :alt="name" class="brand-img" />
    <div v-else class="brand-mark" aria-hidden="true">
      <svg viewBox="0 0 32 32" fill="none">
        <rect width="32" height="32" rx="9" fill="url(#entliveFlame)" />
        <path
          d="M17.2 7.5c.4 3.4-2.1 5.1-2.1 7.6 0 1.4 1 2.5 2.4 2.5 1.8 0 2.9-1.5 2.9-3.6 2.1 1.7 3.1 4.1 3.1 6.4 0 4-3.2 7.1-7.5 7.1s-7.5-3-7.5-7.2c0-4.7 3.5-8.9 8.7-12.8z"
          fill="#fff"
        />
        <defs>
          <linearGradient id="entliveFlame" x1="0" y1="0" x2="32" y2="32" gradientUnits="userSpaceOnUse">
            <stop stop-color="#ff6b2c" />
            <stop offset="1" stop-color="#dc2626" />
          </linearGradient>
        </defs>
      </svg>
    </div>
    <div class="brand-text">
      <div class="brand-name">{{ name }}</div>
      <div v-if="subtitle && !compact" class="brand-sub">{{ subtitle }}</div>
    </div>
  </div>
</template>

<style scoped>
.brand-lockup {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.brand-img,
.brand-mark {
  width: 34px;
  height: 34px;
  border-radius: 9px;
  flex-shrink: 0;
  object-fit: cover;
}
.compact .brand-img,
.compact .brand-mark {
  width: 28px;
  height: 28px;
}
.brand-mark svg {
  width: 100%;
  height: 100%;
  display: block;
}
.brand-text {
  min-width: 0;
}
.brand-name {
  font-size: 15px;
  font-weight: 700;
  letter-spacing: 0.01em;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.compact .brand-name {
  font-size: 14px;
}
.brand-sub {
  font-size: 11px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
