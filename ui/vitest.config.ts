import { defineConfig } from 'vitest/config';

export default defineConfig({
  esbuild: {
    jsx: 'automatic',
    jsxImportSource: 'preact',
  },
  test: {
    environment: 'jsdom',
    globals: true,
    // The stylesheet test reads styles.css as text; vitest would otherwise stub it to an empty string.
    css: { include: [/styles\.css/] },
  },
});
