import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'prompt',
        // 使用 prompt 而非 autoUpdate，避免操作中被強制重新整理。
        workbox: {
          runtimeCaching: [
            {
              urlPattern: /\.(?:js|css)$/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'static-assets',
                expiration: { maxEntries: 30, maxAgeSeconds: 30 * 24 * 60 * 60 },
              },
            },
            {
              urlPattern: /\.(?:png|jpg|jpeg|svg|gif|webp|ico)$/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'image-cache',
                expiration: { maxEntries: 50, maxAgeSeconds: 30 * 24 * 60 * 60 },
              },
            },
            {
              urlPattern: /^https:\/\/cuibo-gasha\.vercel\.app\/api\//,
              handler: 'NetworkOnly',
            },
          ],
          navigateFallback: 'index.html',
          navigateFallbackAllowlist: [/^(?!\/api)/],
        },
        manifest: {
          name: 'CuiBo 扭蛋管理系統',
          short_name: 'CuiBo',
          start_url: '/',
          scope: '/',
          display: 'standalone',
          background_color: '#FCF4E9',
          theme_color: '#FCF4E9',
          icons: [
            { src: '/icon-192.png?v=20260515', sizes: '192x192', type: 'image/png', purpose: 'any' },
            { src: '/icon-512.png?v=20260515', sizes: '512x512', type: 'image/png', purpose: 'any' },
            { src: '/maskable-icon-192.png?v=20260515', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
            { src: '/maskable-icon-512.png?v=20260515', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          ],
        },
      }),
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify — file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
    },
  };
});
