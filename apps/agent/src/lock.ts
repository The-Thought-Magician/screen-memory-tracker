export type Lock = {
  run(task: () => Promise<void>): Promise<boolean>
}

// Runs one task at a time; a task offered while another runs is skipped, not queued.
// A failing task is reported through `fail` and frees the lock.
export function createLock(fail: (error: unknown) => void): Lock {
  let busy = false
  return {
    async run(task) {
      if (busy) return false
      busy = true
      try {
        await task()
      } catch (error) {
        fail(error)
      } finally {
        busy = false
      }
      return true
    },
  }
}
