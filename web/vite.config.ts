import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

const apiTarget = process.env.VITE_API_TARGET || 'http://127.0.0.1:3101';

export default defineConfig({
  plugins: [vue()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return;
          if (id.includes('hls.js')) return 'vendor-hls';
          if (id.includes('mpegts.js')) return 'vendor-mpegts';
          if (id.includes('qrcode')) return 'vendor-qrcode';
          if (id.includes('vue-router') || id.includes('@vue') || id.includes('/vue/')) {
            return 'vendor-vue';
          }
        },
      },
    },
  },
  server: {
    host: '0.0.0.0',
    port: 5174,
    proxy: {
      '/v1/private-content': {
        target: apiTarget,
        changeOrigin: true,
      },
    },
  },
  preview: {
    host: '0.0.0.0',
    port: 5174,
    proxy: {
      '/v1/private-content': {
        target: apiTarget,
        changeOrigin: true,
      },
    },
  },
});
