import { defineConfig } from 'vitest/config';

// Unit tests for deterministic logic (no Workers runtime needed).
export default defineConfig({ test: { include: ['test/**/*.test.ts'], environment: 'node' } });
