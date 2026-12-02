import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';
import { cloudflare } from '@cloudflare/vite-plugin';

export default defineConfig(({ command }) => {
  // Local development always runs as the preview environment (development key, access code, preview database).
  if (command === 'serve' && process.env.CLOUDFLARE_ENV === undefined) process.env.CLOUDFLARE_ENV = 'preview';
  return {
    plugins: [preact(), cloudflare()],
    build: { target: 'es2022', sourcemap: false },
  };
});
