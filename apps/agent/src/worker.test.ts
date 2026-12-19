import { describe, expect, it } from 'vitest'
import {
  type Child,
  checkJpeg,
  createDesk,
  createWorker,
  lineReader,
  makeSpawn,
  type On,
  type Worker,
} from './worker.ts'

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4])

function fake(answer: (request: Record<string, unknown>, on: On) => string | undefined) {
  const state = { spawned: 0, killed: 0, installs: 0, clock: 0 }
  const worker = createWorker({
    install: async () => {
      state.installs += 1
      return 'worker.exe'
    },
    spawn: (_exe, on): Child => {
      state.spawned += 1
      return {
        send: (line) => {
          const reply = answer(JSON.parse(line) as Record<string, unknown>, on)
          if (reply !== undefined) queueMicrotask(() => on.line(reply))
        },
        kill: () => {
          state.killed += 1
        },
      }
    },
    now: () => state.clock,
  })
  return { worker, state }
}

describe('worker client', () => {
  it('starts once and answers requests one after another', async () => {
    const { worker, state } = fake((request) => JSON.stringify({ ok: true, echo: request.op }))
    const [a, b] = await Promise.all([
      worker.call({ op: 'a' }, 1000),
      worker.call({ op: 'b' }, 1000),
    ])
    expect(a).toEqual({ ok: true, echo: 'a' })
    expect(b).toEqual({ ok: true, echo: 'b' })
    expect(state.spawned).toBe(1)
  })

  it('times out, kills the worker and backs off before a restart', async () => {
    const { worker, state } = fake(() => undefined)
    await expect(worker.call({ op: 'x' }, 20)).rejects.toThrow('timed out')
    expect(state.killed).toBe(1)
    await expect(worker.call({ op: 'x' }, 20)).rejects.toThrow('backing off')
    expect(state.spawned).toBe(1)
    state.clock = 1000
    await expect(worker.call({ op: 'x' }, 20)).rejects.toThrow('timed out')
    expect(state.spawned).toBe(2)
    state.clock = 1000 + 1999
    await expect(worker.call({ op: 'x' }, 20)).rejects.toThrow('backing off')
    state.clock = 1000 + 2000
    await expect(worker.call({ op: 'x' }, 20)).rejects.toThrow('timed out')
    expect(state.spawned).toBe(3)
  })

  it('restarts after a crash and resets the backoff after a good reply', async () => {
    let crash = true
    const { worker, state } = fake((_request, on) => {
      if (crash) {
        on.exit()
        return undefined
      }
      return '{"ok":true}'
    })
    await expect(worker.call({ op: 'x' }, 1000)).rejects.toThrow('exited')
    crash = false
    state.clock = 1000
    expect(await worker.call({ op: 'x' }, 1000)).toEqual({ ok: true })
    expect(state.spawned).toBe(2)
  })

  it('drops a worker that sends bad JSON', async () => {
    const { worker, state } = fake(() => 'not json')
    await expect(worker.call({ op: 'x' }, 1000)).rejects.toThrow('bad JSON')
    expect(state.killed).toBe(1)
  })

  it('ignores a reply nobody asked for', async () => {
    let seen: On | undefined
    const { worker } = fake((_request, on) => {
      seen = on
      return '{"ok":true}'
    })
    await worker.call({ op: 'x' }, 1000)
    seen?.line('{"ok":true}')
  })

  it('backs off when the program cannot be installed', async () => {
    const worker = createWorker({
      install: async () => {
        throw new Error('no csc')
      },
      spawn: () => {
        throw new Error('unreachable')
      },
      now: () => 0,
    })
    await expect(worker.call({}, 10)).rejects.toThrow('no csc')
    await expect(worker.call({}, 10)).rejects.toThrow('backing off')
  })

  it('kills the child on close', async () => {
    const { worker, state } = fake(() => '{"ok":true}')
    await worker.call({ op: 'x' }, 1000)
    worker.close()
    worker.close()
    expect(state.killed).toBe(1)
  })
})

describe('lineReader', () => {
  it('joins chunks into lines and strips carriage returns', () => {
    const lines: string[] = []
    const read = lineReader(
      (l) => lines.push(l),
      () => undefined,
    )
    read(Buffer.from('one\r\ntw'))
    read(Buffer.from('o\nthree'))
    expect(lines).toEqual(['one', 'two'])
  })

  it('reports a line that grows past the limit', () => {
    let long = 0
    const read = lineReader(
      () => undefined,
      () => {
        long += 1
      },
    )
    read(Buffer.alloc(12_000_001, 'a'))
    expect(long).toBe(1)
  })
})

describe('makeSpawn', () => {
  it('talks to a real child process line by line and reports its exit', async () => {
    const script = 'process.stdin.on("data", d => { process.stdout.write(d); process.exit(0) })'
    const lines: string[] = []
    const exited = new Promise<void>((resolve) => {
      const child = makeSpawn('.', ['-e', script])(process.execPath, {
        line: (l) => lines.push(l),
        exit: resolve,
      })
      child.send('hello')
    })
    await exited
    expect(lines).toEqual(['hello'])
  })

  it('kills a child that does not exit', async () => {
    const exited = new Promise<void>((resolve) => {
      const child = makeSpawn('.', ['-e', 'setInterval(() => {}, 1000)'])(process.execPath, {
        line: () => undefined,
        exit: resolve,
      })
      child.kill()
    })
    await exited
  })
})

function desk(reply: unknown): ReturnType<typeof createDesk> {
  const worker: Worker = { call: async () => reply, close: () => undefined }
  return createDesk(worker)
}

describe('checkJpeg', () => {
  const good = { jpeg: JPEG.toString('base64'), len: JPEG.length }

  it('accepts a whole JPEG', () => {
    expect(checkJpeg(good)).toEqual(JPEG)
  })

  it('rejects a truncated one', () => {
    expect(() => checkJpeg({ ...good, len: JPEG.length + 1 })).toThrow('truncated')
  })

  it('rejects data that is not a JPEG', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47])
    expect(() => checkJpeg({ jpeg: png.toString('base64'), len: 4 })).toThrow('truncated')
  })

  it('rejects text that is not base64', () => {
    expect(() => checkJpeg({ jpeg: 'not base64!', len: 3 })).toThrow('bad jpeg')
    expect(() => checkJpeg({ len: 3 })).toThrow('bad jpeg')
  })

  it('rejects a missing length', () => {
    expect(() => checkJpeg({ jpeg: good.jpeg })).toThrow('bad len')
  })
})

describe('desk', () => {
  it('reads monitors', async () => {
    const monitor = { id: 1, left: 0, top: 0, width: 1920, height: 1080, primary: true, dpi: 96 }
    expect(await desk({ ok: true, monitors: [monitor] }).monitors()).toEqual([monitor])
  })

  it('rejects a reply with no monitor list', async () => {
    await expect(desk({ ok: true }).monitors()).rejects.toThrow('bad monitors')
  })

  it('reads state with a foreground window', async () => {
    const fg = { monitor: 2, app: 'chrome.exe', title: 'Docs' }
    const reply = { ok: true, locked: false, idle_sec: 4, tz_offset_min: 330, fg }
    expect(await desk(reply).state()).toEqual({
      locked: false,
      idle_sec: 4,
      tz_offset_min: 330,
      fg,
    })
  })

  it('reads state when locked or when a field is missing', async () => {
    const locked = await desk({
      ok: true,
      locked: true,
      idle_sec: 0,
      tz_offset_min: -60,
      fg: null,
    }).state()
    expect(locked).toMatchObject({ locked: true, fg: null })
    const partial = {
      ok: true,
      locked: false,
      idle_sec: 0,
      tz_offset_min: 0,
      fg: { monitor: null },
    }
    expect((await desk(partial).state()).fg).toEqual({ monitor: null, app: null, title: null })
  })

  it('rejects a bad number in state', async () => {
    const reply = { ok: true, locked: false, idle_sec: 'x', tz_offset_min: 0, fg: null }
    await expect(desk(reply).state()).rejects.toThrow('idle_sec')
  })

  it('returns locked instead of a frame', async () => {
    expect(await desk({ ok: true, locked: true }).capture(1)).toEqual({ locked: true })
  })

  it('returns a checked JPEG', async () => {
    const reply = {
      ok: true,
      locked: false,
      width: 2,
      height: 1,
      len: JPEG.length,
      jpeg: JPEG.toString('base64'),
    }
    expect(await desk(reply).capture(1)).toEqual({ locked: false, width: 2, height: 1, jpeg: JPEG })
  })

  it('throws when the worker refuses', async () => {
    await expect(desk({ ok: false, code: 'no_monitor' }).capture(3)).rejects.toThrow('no_monitor')
    await expect(desk('nope').state()).rejects.toThrow('not an object')
  })

  it('closes the worker', () => {
    let closed = 0
    createDesk({
      call: async () => ({}),
      close: () => {
        closed += 1
      },
    }).close()
    expect(closed).toBe(1)
  })
})
