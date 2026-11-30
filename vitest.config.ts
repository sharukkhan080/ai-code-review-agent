import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    // Tests never call the real Anthropic or GitHub APIs.
    env: { ANTHROPIC_API_KEY: '', GITHUB_TOKEN: '' },
  },
});
