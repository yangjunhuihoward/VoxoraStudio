import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import desktopConfig from './src-tauri/tauri.conf.json';

export default defineConfig(({ mode }) => ({
  plugins: [tailwindcss()],
  server: {
    fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/local-data/**'] },
    headers: mode === 'desktop' ? { 'Content-Security-Policy': desktopConfig.app.security.devCsp } : undefined,
    watch: {
      ignored: [
        /(?:^|[/\\])local-data(?:[/\\]|$)/,
        /(?:^|[/\\])src-tauri(?:[/\\]|$)/,
        /(?:^|[/\\])backend(?:[/\\]|$)/,
        /(?:^|[/\\])(?:\.npm-cache|\.browser-testing)(?:[/\\]|$)/,
        /(?:^|[/\\])(?:edge-smoke|navigation-edge|readability-edge|voxora-browser)-[^/\\]+(?:[/\\]|$)/,
      ],
    },
  },
  build: {
    rollupOptions: {
      onwarn(warning, warn) {
        // This browser-only app does not use React Server Components.
        if (
          warning.code === 'MODULE_LEVEL_DIRECTIVE' &&
          warning.message.includes('"use client"') &&
          /node_modules[/\\]@(?:fluentui|griffel)[/\\]/.test(warning.id ?? '')
        ) return;
        warn(warning);
      },
      output: {
        manualChunks: {
          'react-runtime': ['react', 'react-dom/client'],
        },
      },
    },
  },
}));
