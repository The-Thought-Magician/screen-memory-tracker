import type { Window } from './batch.ts'

export type Result = { status: string }

// Analyses windows one after another and stops when analysis is paused or capped.
export async function drain<R extends Result>(
  windows: Window[],
  analyse: (window: Window) => Promise<R>,
): Promise<R[]> {
  const done: R[] = []
  for (const window of windows) {
    const result = await analyse(window)
    done.push(result)
    if (result.status === 'paused' || result.status === 'capped') break
  }
  return done
}
