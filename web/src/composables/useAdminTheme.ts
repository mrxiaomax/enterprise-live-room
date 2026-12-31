import { ref } from 'vue';

export type SiteThemeMode = 'light' | 'dark';
export type AdminThemeMode = SiteThemeMode;

const STORAGE_KEY = 'live_live_theme';
const LEGACY_ADMIN_KEY = 'live_live_admin_theme';

function readInitialTheme(): SiteThemeMode {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
    const legacy = window.localStorage.getItem(LEGACY_ADMIN_KEY);
    if (legacy === 'light' || legacy === 'dark') return legacy;
  } catch {
    // ignore storage errors
  }
  return 'light';
}

const siteTheme = ref<SiteThemeMode>(readInitialTheme());
let storageListenerBound = false;

function applyThemeToDom(mode: SiteThemeMode) {
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.theme = mode;
    document.documentElement.dataset.adminTheme = mode;
  }
}

export function initSiteTheme() {
  applyThemeToDom(siteTheme.value);
  if (typeof window !== 'undefined' && !storageListenerBound) {
    storageListenerBound = true;
    window.addEventListener('storage', (ev) => {
      if (ev.key === STORAGE_KEY && (ev.newValue === 'light' || ev.newValue === 'dark')) {
        siteTheme.value = ev.newValue;
        applyThemeToDom(ev.newValue);
      }
    });
  }
}

export function useSiteTheme() {
  initSiteTheme();

  function setTheme(mode: SiteThemeMode) {
    siteTheme.value = mode;
    try {
      window.localStorage.setItem(STORAGE_KEY, mode);
    } catch {
      // ignore storage errors
    }
    applyThemeToDom(mode);
  }

  function toggleTheme() {
    setTheme(siteTheme.value === 'dark' ? 'light' : 'dark');
  }

  return {
    siteTheme,
    setTheme,
    toggleTheme,
  };
}

/** 兼容管理后台旧导出名，与全站主题完全共用同一响应式状态 */
export function useAdminTheme() {
  const { siteTheme: adminTheme, setTheme, toggleTheme } = useSiteTheme();
  return {
    adminTheme,
    mountAdminTheme: () => initSiteTheme(),
    unmountAdminTheme: () => {
      // 全站统一同步主题，离开管理后台时不重置主题
    },
    setAdminTheme: setTheme,
    toggleAdminTheme: toggleTheme,
  };
}
