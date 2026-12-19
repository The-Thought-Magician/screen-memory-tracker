import { describe, expect, it } from 'vitest'
import { drain } from './drain.ts'

const windows = ['a', 'b', 'c'].map((id) => ({ id, from_ts: id, to_ts: id }))

describe('drain', () => {
  it('analyses windows in order, one at a time', async () => {
    const order: string[] = []
    let running = 0
    const results = await drain(windows, async (w) => {
      running += 1
      expect(running).toBe(1)
      order.push(w.id)
      running -= 1
      return { status: 'done' }
    })
    expect(order).toEqual(['a', 'b', 'c'])
    expect(results).toHaveLength(3)
  })

  it.each(['paused', 'capped'])('stops after a %s result', async (status) => {
    const results = await drain(windows, async (w) => ({
      status: w.id === 'b' ? status : 'done',
    }))
    expect(results.map((r) => r.status)).toEqual(['done', status])
  })

  it('does nothing without windows', async () => {
    expect(await drain([], async () => ({ status: 'done' }))).toEqual([])
  })
})
