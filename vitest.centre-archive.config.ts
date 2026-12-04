import { defineConfig } from 'vitest/config';
import path from 'node:path';
export default defineConfig({ test: {
    environment: 'node', testTimeout: 20000,
    include: ['src/lib/centre-archive.pg-isolated.test.ts'],
    setupFiles: ['./vitest.centre-archive.setup.ts'],
    alias: { '@': path.resolve(__dirname, 'src'), 'server-only': path.resolve(__dirname, 'node_modules/next/dist/compiled/server-only/empty.js') },
} });
