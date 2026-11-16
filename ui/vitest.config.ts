import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  esbuild: { jsx: 'automatic' },
  // The copied studio components import from `@/`, as they do in the studio.
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/testing/setup.ts'],
    // The stylesheet test reads styles.css as text; vitest would otherwise stub it to an empty string.
    css: { include: [/styles\.css/] },
  },
});
