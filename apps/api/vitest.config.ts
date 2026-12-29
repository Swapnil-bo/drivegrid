import { defineConfig } from 'vitest/config';
import { testDatabaseUrl } from './test/testDatabase.ts';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    globalSetup: './test/globalSetup.ts',
    env: { DATABASE_URL: testDatabaseUrl(), NODE_ENV: 'test' },
    // One file at a time: they share a database, and it is easy on an 8GB laptop.
    fileParallelism: false,
  },
});
