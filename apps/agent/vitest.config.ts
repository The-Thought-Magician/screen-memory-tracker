import { defineProject } from 'vitest/config'

export default defineProject({
  test: {
    name: 'agent',
    include: ['src/**/*.test.ts'],
    testTimeout: 60000,
    hookTimeout: 60000,
  },
})
