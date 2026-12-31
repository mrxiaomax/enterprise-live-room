import { ref } from 'vue';

export interface ToastItem {
  id: number;
  text: string;
  kind: 'info' | 'success' | 'error';
}

const toasts = ref<ToastItem[]>([]);
let seq = 1;

export function useToast() {
  function show(text: string, kind: 'info' | 'success' | 'error' = 'info', durationMs = 2600) {
    const id = seq++;
    toasts.value.push({ id, text, kind });
    setTimeout(() => {
      toasts.value = toasts.value.filter((t) => t.id !== id);
    }, durationMs);
  }
  return {
    toasts,
    info: (text: string) => show(text, 'info'),
    success: (text: string) => show(text, 'success'),
    error: (text: string) => show(text, 'error', 3600),
  };
}
