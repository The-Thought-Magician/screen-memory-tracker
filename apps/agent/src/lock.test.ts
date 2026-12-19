import { describe, expect, it, vi } from 'vitest'
import { createLock } from './lock.ts'

describe('createLock', () => {
  it('skips a task offered while another runs, and runs again after it ends', async () => {
    vi.useFakeTimers()
    const lock = createLock(() => undefined)
    let started = 0
    const slow = async () => {
      started += 1
      await new Promise((resolve) => setTimeout(resolve, 5 * 60_000))
    }
    const first = lock.run(slow)
    const second = lock.run(slow)
    await expect(second).resolves.toBe(false)
    expect(started).toBe(1)
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    await expect(first).resolves.toBe(true)
    const third = lock.run(slow)
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    await expect(third).resolves.toBe(true)
    expect(started).toBe(2)
    vi.useRealTimers()
  })

  it('reports a failing task and frees the lock', async () => {
    const seen: unknown[] = []
    const lock = createLock((error) => seen.push(error))
    const boom = new Error('boom')
    await expect(
      lock.run(async () => {
        throw boom
      }),
    ).resolves.toBe(true)
    expect(seen).toEqual([boom])
    await expect(lock.run(async () => undefined)).resolves.toBe(true)
  })

  it('lets a failure in one lock leave another lock running', async () => {
    const a = createLock(() => undefined)
    const b = createLock(() => undefined)
    await a.run(async () => {
      throw new Error('x')
    })
    let ran = false
    await b.run(async () => {
      ran = true
    })
    expect(ran).toBe(true)
  })
})
