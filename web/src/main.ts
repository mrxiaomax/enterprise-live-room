import { createApp } from 'vue';

import App from './App.vue';
import { initSiteTheme } from './composables/useAdminTheme';
import { router } from './router';
import './styles/theme.css';

initSiteTheme();

createApp(App).use(router).mount('#app');
