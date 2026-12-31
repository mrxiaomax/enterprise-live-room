<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, type CSSProperties } from 'vue';

const props = defineProps<{
  modelValue: string;
  placeholder?: string;
  disabled?: boolean;
}>();

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void;
  (e: 'change', value: string): void;
}>();

const rootRef = ref<HTMLDivElement | null>(null);
const panelRef = ref<HTMLDivElement | null>(null);
const hourColRef = ref<HTMLDivElement | null>(null);
const minuteColRef = ref<HTMLDivElement | null>(null);

const open = ref(false);
const panelStyle = ref<CSSProperties>({});

// 草稿状态：用户点「确定」才写回 modelValue
const viewYear = ref(new Date().getFullYear());
const viewMonth = ref(new Date().getMonth()); // 0-11
const draftYear = ref(new Date().getFullYear());
const draftMonth = ref(new Date().getMonth());
const draftDay = ref(new Date().getDate());
const draftHour = ref(new Date().getHours());
const draftMinute = ref(new Date().getMinutes());

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];
const HOURS = Array.from({ length: 24 }, (_, i) => i);
const MINUTES = Array.from({ length: 60 }, (_, i) => i);

const pad = (n: number) => String(n).padStart(2, '0');

function parseValue(raw: string): Date {
  if (raw) {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(raw.trim());
    if (m) {
      const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
      if (!Number.isNaN(d.getTime())) return d;
    }
    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return new Date();
}

function formatIsoLocal(y: number, m: number, d: number, h: number, min: number): string {
  return `${y}-${pad(m + 1)}-${pad(d)}T${pad(h)}:${pad(min)}`;
}

function syncDraftFromModel() {
  const d = parseValue(props.modelValue);
  draftYear.value = d.getFullYear();
  draftMonth.value = d.getMonth();
  draftDay.value = d.getDate();
  draftHour.value = d.getHours();
  draftMinute.value = d.getMinutes();
  viewYear.value = d.getFullYear();
  viewMonth.value = d.getMonth();
}

const displayText = computed(() => {
  if (!props.modelValue) return '';
  const d = parseValue(props.modelValue);
  const wNames = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}（${wNames[d.getDay()]}）${pad(d.getHours())}:${pad(d.getMinutes())}`;
});

interface CalendarCell {
  key: string;
  year: number;
  month: number;
  day: number;
  inCurrentMonth: boolean;
  isToday: boolean;
  isSelected: boolean;
}

const calendarCells = computed<CalendarCell[]>(() => {
  const y = viewYear.value;
  const m = viewMonth.value;
  const firstDay = new Date(y, m, 1);
  // 周一=0 ... 周日=6
  const startOffset = (firstDay.getDay() + 6) % 7;
  const daysInMonth = new Date(y, m + 1, 0).getDate();
  const prevMonthLastDate = new Date(y, m, 0);
  const prevYear = prevMonthLastDate.getFullYear();
  const prevMonth = prevMonthLastDate.getMonth();
  const prevDays = prevMonthLastDate.getDate();

  const nextMonthDate = new Date(y, m + 1, 1);
  const nextYear = nextMonthDate.getFullYear();
  const nextMonth = nextMonthDate.getMonth();

  const today = new Date();
  const ty = today.getFullYear();
  const tm = today.getMonth();
  const td = today.getDate();

  const cells: CalendarCell[] = [];
  for (let i = startOffset - 1; i >= 0; i -= 1) {
    const day = prevDays - i;
    cells.push({
      key: `${prevYear}-${prevMonth}-${day}`,
      year: prevYear,
      month: prevMonth,
      day,
      inCurrentMonth: false,
      isToday: prevYear === ty && prevMonth === tm && day === td,
      isSelected: prevYear === draftYear.value && prevMonth === draftMonth.value && day === draftDay.value,
    });
  }
  for (let day = 1; day <= daysInMonth; day += 1) {
    cells.push({
      key: `${y}-${m}-${day}`,
      year: y,
      month: m,
      day,
      inCurrentMonth: true,
      isToday: y === ty && m === tm && day === td,
      isSelected: y === draftYear.value && m === draftMonth.value && day === draftDay.value,
    });
  }
  let nextDay = 1;
  while (cells.length < 42) {
    const day = nextDay++;
    cells.push({
      key: `${nextYear}-${nextMonth}-${day}`,
      year: nextYear,
      month: nextMonth,
      day,
      inCurrentMonth: false,
      isToday: nextYear === ty && nextMonth === tm && day === td,
      isSelected: nextYear === draftYear.value && nextMonth === draftMonth.value && day === draftDay.value,
    });
  }
  return cells;
});

function shiftMonth(delta: number) {
  const d = new Date(viewYear.value, viewMonth.value + delta, 1);
  viewYear.value = d.getFullYear();
  viewMonth.value = d.getMonth();
}

function shiftYear(delta: number) {
  viewYear.value += delta;
}

function pickCell(cell: CalendarCell) {
  draftYear.value = cell.year;
  draftMonth.value = cell.month;
  draftDay.value = cell.day;
  if (!cell.inCurrentMonth) {
    viewYear.value = cell.year;
    viewMonth.value = cell.month;
  }
}

function scrollTimeColumns(behavior: ScrollBehavior = 'auto') {
  const scrollToActive = (col: HTMLDivElement | null, index: number) => {
    if (!col) return;
    const itemHeight = 32;
    const targetTop = Math.max(0, index * itemHeight - col.clientHeight / 2 + itemHeight / 2);
    col.scrollTo({ top: targetTop, behavior });
  };
  scrollToActive(hourColRef.value, draftHour.value);
  scrollToActive(minuteColRef.value, draftMinute.value);
}

function applyPreset(kind: 'now' | 'plus30' | 'tonight20') {
  const d = new Date();
  if (kind === 'plus30') {
    d.setMinutes(d.getMinutes() + 30);
  } else if (kind === 'tonight20') {
    if (d.getHours() >= 20) {
      d.setDate(d.getDate() + 1);
    }
    d.setHours(20, 0, 0, 0);
  }
  draftYear.value = d.getFullYear();
  draftMonth.value = d.getMonth();
  draftDay.value = d.getDate();
  draftHour.value = d.getHours();
  draftMinute.value = d.getMinutes();
  viewYear.value = d.getFullYear();
  viewMonth.value = d.getMonth();
  void nextTick(() => scrollTimeColumns('smooth'));
}

function confirmPick() {
  const nextVal = formatIsoLocal(
    draftYear.value,
    draftMonth.value,
    draftDay.value,
    draftHour.value,
    draftMinute.value,
  );
  emit('update:modelValue', nextVal);
  emit('change', nextVal);
  open.value = false;
}

function cancelPick() {
  open.value = false;
}

function updatePosition() {
  const el = rootRef.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  const vw = Math.min(window.innerWidth, document.documentElement.clientWidth || window.innerWidth);
  const vh = Math.min(window.innerHeight, document.documentElement.clientHeight || window.innerHeight);
  const margin = 10;
  const gap = 6;
  const panelWidth = Math.min(436, vw - margin * 2);
  const estHeight = 368;
  const spaceBelow = vh - rect.bottom - margin;
  const spaceAbove = rect.top - margin;
  const openUp = spaceBelow < estHeight && spaceAbove > spaceBelow;

  const left = Math.max(margin, Math.min(rect.left, vw - panelWidth - margin));
  if (openUp) {
    panelStyle.value = {
      position: 'fixed',
      left: `${left}px`,
      bottom: `${Math.max(margin, vh - rect.top + gap)}px`,
      width: `${panelWidth}px`,
    };
  } else {
    panelStyle.value = {
      position: 'fixed',
      left: `${left}px`,
      top: `${Math.min(vh - estHeight - margin, rect.bottom + gap)}px`,
      width: `${panelWidth}px`,
    };
  }
}

async function openPicker() {
  if (props.disabled) return;
  if (open.value) {
    open.value = false;
    return;
  }
  syncDraftFromModel();
  updatePosition();
  open.value = true;
  await nextTick();
  updatePosition();
  scrollTimeColumns('auto');
}

function onDocMouseDown(ev: MouseEvent) {
  if (!open.value) return;
  const target = ev.target as Node | null;
  if (!target) return;
  if (rootRef.value?.contains(target) || panelRef.value?.contains(target)) return;
  open.value = false;
}

function onKeyDown(ev: KeyboardEvent) {
  if (!open.value) return;
  if (ev.key === 'Escape') {
    open.value = false;
  } else if (ev.key === 'Enter') {
    ev.preventDefault();
    confirmPick();
  }
}

function onViewportChange() {
  if (open.value) updatePosition();
}

watch(
  () => props.modelValue,
  () => {
    if (!open.value) syncDraftFromModel();
  },
);

onMounted(() => {
  document.addEventListener('mousedown', onDocMouseDown);
  document.addEventListener('keydown', onKeyDown);
  window.addEventListener('resize', onViewportChange);
  window.addEventListener('scroll', onViewportChange, true);
});

onBeforeUnmount(() => {
  document.removeEventListener('mousedown', onDocMouseDown);
  document.removeEventListener('keydown', onKeyDown);
  window.removeEventListener('resize', onViewportChange);
  window.removeEventListener('scroll', onViewportChange, true);
});
</script>

<template>
  <div ref="rootRef" class="dtp-root">
    <button
      type="button"
      class="dtp-trigger"
      :class="{ open, disabled, placeholder: !displayText }"
      :disabled="disabled"
      @click="openPicker"
    >
      <span class="dtp-value tabular-nums">
        {{ displayText || placeholder || '请选择日期与时间' }}
      </span>
      <svg
        class="dtp-icon"
        viewBox="0 0 24 24"
        width="16"
        height="16"
        fill="none"
        stroke="currentColor"
        stroke-width="1.8"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <rect x="3" y="4" width="18" height="18" rx="2.5" />
        <line x1="16" y1="2" x2="16" y2="6" />
        <line x1="8" y1="2" x2="8" y2="6" />
        <line x1="3" y1="10" x2="21" y2="10" />
      </svg>
    </button>

    <Teleport to="body">
      <div v-if="open" ref="panelRef" class="dtp-popover" :style="panelStyle">
        <div class="dtp-main">
          <!-- 左侧：月历 -->
          <div class="dtp-cal">
            <div class="dtp-cal-head">
              <div class="dtp-nav-group">
                <button type="button" class="dtp-nav-btn" title="上一年" @click="shiftYear(-1)">«</button>
                <button type="button" class="dtp-nav-btn" title="上一月" @click="shiftMonth(-1)">‹</button>
              </div>
              <strong class="dtp-month-title tabular-nums">{{ viewYear }}年 {{ viewMonth + 1 }}月</strong>
              <div class="dtp-nav-group">
                <button type="button" class="dtp-nav-btn" title="下一月" @click="shiftMonth(1)">›</button>
                <button type="button" class="dtp-nav-btn" title="下一年" @click="shiftYear(1)">»</button>
              </div>
            </div>

            <div class="dtp-weekdays">
              <span v-for="w in WEEKDAYS" :key="w">{{ w }}</span>
            </div>

            <div class="dtp-days">
              <button
                v-for="cell in calendarCells"
                :key="cell.key"
                type="button"
                class="dtp-day tabular-nums"
                :class="{
                  'is-other': !cell.inCurrentMonth,
                  'is-today': cell.isToday,
                  'is-selected': cell.isSelected,
                }"
                @click="pickCell(cell)"
              >
                {{ cell.day }}
              </button>
            </div>
          </div>

          <!-- 右侧：时 / 分双列选择 -->
          <div class="dtp-time">
            <div class="dtp-time-head tabular-nums">
              <span>{{ pad(draftHour) }}</span>
              <span class="dtp-colon">:</span>
              <span>{{ pad(draftMinute) }}</span>
            </div>
            <div class="dtp-time-cols">
              <div ref="hourColRef" class="dtp-time-col" aria-label="选择小时">
                <div class="dtp-col-label">时</div>
                <button
                  v-for="h in HOURS"
                  :key="h"
                  type="button"
                  class="dtp-time-item tabular-nums"
                  :class="{ active: draftHour === h }"
                  @click="draftHour = h"
                >
                  {{ pad(h) }}
                </button>
              </div>
              <div ref="minuteColRef" class="dtp-time-col" aria-label="选择分钟">
                <div class="dtp-col-label">分</div>
                <button
                  v-for="m in MINUTES"
                  :key="m"
                  type="button"
                  class="dtp-time-item tabular-nums"
                  :class="{ active: draftMinute === m }"
                  @click="draftMinute = m"
                >
                  {{ pad(m) }}
                </button>
              </div>
            </div>
          </div>
        </div>

        <!-- 底部：快捷预设 + 取消/确定 -->
        <div class="dtp-footer">
          <div class="dtp-presets">
            <button type="button" class="dtp-preset-btn" @click="applyPreset('now')">此刻</button>
            <button type="button" class="dtp-preset-btn" @click="applyPreset('plus30')">30分钟后</button>
            <button type="button" class="dtp-preset-btn" @click="applyPreset('tonight20')">今晚 20:00</button>
          </div>
          <div class="dtp-actions">
            <button type="button" class="dtp-cancel-btn" @click="cancelPick">取消</button>
            <button type="button" class="dtp-confirm-btn" @click="confirmPick">确定</button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.dtp-root {
  position: relative;
  width: 100%;
}
.dtp-trigger {
  width: 100%;
  height: 38px;
  padding: 0 12px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-input, var(--bg-subtle));
  color: var(--text-primary);
  font-size: 13.5px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  cursor: pointer;
  transition: border-color 0.16s ease, box-shadow 0.16s ease, background 0.16s ease;
  text-align: left;
}
.dtp-trigger:hover:not(.disabled) {
  border-color: var(--border-strong);
}
.dtp-trigger.open {
  border-color: var(--brand-primary, #ff5a1f);
  box-shadow: 0 0 0 3px rgba(255, 90, 31, 0.14);
}
.dtp-trigger.placeholder {
  color: var(--text-muted);
}
.dtp-trigger.disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.dtp-value {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dtp-icon {
  color: var(--text-muted);
  flex-shrink: 0;
}
</style>

<style>
.dtp-popover {
  z-index: 4200;
  border-radius: 14px;
  background: var(--bg-surface);
  border: 1px solid var(--border-strong);
  box-shadow: 0 18px 44px rgba(15, 23, 42, 0.24), 0 4px 12px rgba(15, 23, 42, 0.08);
  color: var(--text-primary);
  overflow: hidden;
  user-select: none;
  animation: dtp-fade-in 0.14s ease-out;
}
@keyframes dtp-fade-in {
  from {
    opacity: 0;
    transform: translateY(-4px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}
.dtp-main {
  display: grid;
  grid-template-columns: 1fr 128px;
}
.dtp-cal {
  padding: 14px 14px 12px;
  border-right: 1px solid var(--border-subtle);
}
.dtp-cal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
}
.dtp-nav-group {
  display: flex;
  align-items: center;
  gap: 2px;
}
.dtp-nav-btn {
  width: 26px;
  height: 26px;
  border-radius: 7px;
  border: none;
  background: transparent;
  color: var(--text-secondary);
  font-size: 14px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background 0.14s ease, color 0.14s ease;
}
.dtp-nav-btn:hover {
  background: var(--bg-subtle);
  color: var(--text-primary);
}
.dtp-month-title {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary);
}
.dtp-weekdays {
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  margin-bottom: 4px;
  text-align: center;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--text-muted);
}
.dtp-weekdays span {
  height: 26px;
  line-height: 26px;
}
.dtp-days {
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  gap: 2px;
}
.dtp-day {
  height: 32px;
  border-radius: 8px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-primary);
  font-size: 12.5px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: background 0.12s ease, color 0.12s ease, border-color 0.12s ease;
}
.dtp-day:hover:not(.is-selected) {
  background: var(--bg-subtle);
}
.dtp-day.is-other {
  color: var(--text-muted);
  opacity: 0.45;
}
.dtp-day.is-today:not(.is-selected) {
  border-color: var(--brand-primary, #ff5a1f);
  color: var(--brand-primary, #ff5a1f);
  font-weight: 600;
}
.dtp-day.is-selected {
  background: var(--brand-primary, #ff5a1f);
  color: #fff;
  font-weight: 600;
  box-shadow: 0 3px 10px rgba(255, 90, 31, 0.35);
}

.dtp-time {
  display: flex;
  flex-direction: column;
  height: 292px;
}
.dtp-time-head {
  height: 44px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  font-size: 14px;
  font-weight: 700;
  color: var(--text-primary);
  border-bottom: 1px solid var(--border-subtle);
  flex-shrink: 0;
}
.dtp-colon {
  color: var(--text-muted);
}
.dtp-time-cols {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 1fr 1fr;
}
.dtp-time-col {
  overflow-y: auto;
  padding: 4px 4px 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  scrollbar-width: thin;
}
.dtp-time-col:first-child {
  border-right: 1px solid var(--border-subtle);
}
.dtp-col-label {
  position: sticky;
  top: 0;
  background: var(--bg-surface);
  font-size: 11px;
  color: var(--text-muted);
  text-align: center;
  padding: 2px 0 4px;
  z-index: 1;
}
.dtp-time-item {
  height: 30px;
  flex-shrink: 0;
  border-radius: 7px;
  border: none;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12.5px;
  cursor: pointer;
  transition: background 0.12s ease, color 0.12s ease;
}
.dtp-time-item:hover:not(.active) {
  background: var(--bg-subtle);
  color: var(--text-primary);
}
.dtp-time-item.active {
  background: rgba(255, 90, 31, 0.14);
  color: var(--brand-primary, #ff5a1f);
  font-weight: 700;
}

.dtp-footer {
  padding: 10px 14px;
  border-top: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.dtp-presets {
  display: flex;
  align-items: center;
  gap: 6px;
}
.dtp-preset-btn {
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 11.5px;
  padding: 4px 8px;
  border-radius: 6px;
  cursor: pointer;
  transition: border-color 0.14s ease, color 0.14s ease;
}
.dtp-preset-btn:hover {
  border-color: var(--brand-primary, #ff5a1f);
  color: var(--brand-primary, #ff5a1f);
}
.dtp-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}
.dtp-cancel-btn {
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12px;
  padding: 5px 11px;
  border-radius: 7px;
  cursor: pointer;
}
.dtp-cancel-btn:hover {
  color: var(--text-primary);
  border-color: var(--border-strong);
}
.dtp-confirm-btn {
  border: none;
  background: var(--brand-primary, #ff5a1f);
  color: #fff;
  font-size: 12px;
  font-weight: 600;
  padding: 5px 14px;
  border-radius: 7px;
  cursor: pointer;
  box-shadow: 0 2px 8px rgba(255, 90, 31, 0.3);
  transition: filter 0.14s ease;
}
.dtp-confirm-btn:hover {
  filter: brightness(1.06);
}
@media (max-width: 480px) {
  .dtp-main {
    grid-template-columns: 1fr;
  }
  .dtp-cal {
    border-right: none;
    border-bottom: 1px solid var(--border-subtle);
  }
  .dtp-time {
    height: 180px;
  }
}
</style>
