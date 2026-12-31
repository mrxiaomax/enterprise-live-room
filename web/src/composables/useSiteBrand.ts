import { ref } from 'vue';

import { apiRequest } from '../api/client';
import type { SiteBrand } from '../types';

const siteBrand = ref<SiteBrand>({
  site_name: '星火企业直播间',
  site_subtitle: '企业专属高清直播与培训平台',
  logo_url: null,
  allow_dev_auth: false,
});
let loaded = false;

export function useSiteBrand() {
  async function loadSiteBrand(force = false) {
    if (loaded && !force) return siteBrand.value;
    try {
      const data = await apiRequest<SiteBrand>('/live/site');
      siteBrand.value = data;
      loaded = true;
      document.title = data.site_name || '星火企业直播间';
    } catch {
      // keep fallback
    }
    return siteBrand.value;
  }

  function applySiteBrand(next: Partial<SiteBrand>) {
    siteBrand.value = { ...siteBrand.value, ...next };
    if (siteBrand.value.site_name) {
      document.title = siteBrand.value.site_name;
    }
  }

  return { siteBrand, loadSiteBrand, applySiteBrand };
}
