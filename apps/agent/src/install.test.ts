import { describe, expect, it } from 'vitest'
import { createInstaller, type InstallDeps, type Run } from './install.ts'

function setup(
  options: { compileCode?: number; selfTest?: string; existing?: string[]; run?: Run } = {},
) {
  const files = new Set(options.existing ?? [])
  const calls: string[] = []
  const run: Run = async (file, args) => {
    calls.push([file.split('/').pop(), ...args].join(' '))
    if (file.endsWith('cmd.exe')) return { code: 0, stdout: 'C:\\Users\\Me\\AppData\\Local\r\n' }
    if (file.endsWith('wslpath')) {
      const path = args[1] ?? ''
      return {
        code: 0,
        stdout: args[0] === '-u' ? '/mnt/c/Users/Me/AppData/Local\n' : `W:${path}\n`,
      }
    }
    if (file.endsWith('csc.exe')) return { code: options.compileCode ?? 0, stdout: 'csc output' }
    return { code: 0, stdout: options.selfTest ?? 'self-test ok\n' }
  }
  const deps: InstallDeps = {
    run: options.run ?? run,
    exists: async (p) => files.has(p),
    mkdir: async (p) => void files.add(p),
    write: async (p) => void files.add(p),
    rename: async (from, to) => {
      files.delete(from)
      files.add(to)
    },
    remove: async (p) => {
      for (const file of files) if (file === p || file.startsWith(`${p}/`)) files.delete(file)
    },
    list: async () => [...files].map((p) => p.split('/').pop() ?? ''),
    source: 'class X {}',
    hash: 'aaaaaaaaaaaa',
    random: () => 'r1',
  }
  return { install: createInstaller(deps), files, calls }
}

const exe = '/mnt/c/Users/Me/AppData/Local/smt/smt-worker-aaaaaaaaaaaa.exe'

describe('installer', () => {
  it('compiles once into the Windows-side data folder and removes older builds', async () => {
    const old = '/mnt/c/Users/Me/AppData/Local/smt/smt-worker-bbbbbbbbbbbb.exe'
    const { install, files, calls } = setup({ existing: [old] })
    expect(await install()).toBe(exe)
    expect(files.has(exe)).toBe(true)
    expect(files.has(old)).toBe(false)
    expect([...files].some((p) => p.includes('build-r1'))).toBe(false)
    expect(calls.some((c) => c.startsWith('csc.exe /nologo') && c.includes('System.Drawing'))).toBe(
      true,
    )
  })

  it('reuses a built program without compiling again', async () => {
    const { install, calls } = setup({ existing: [exe] })
    expect(await install()).toBe(exe)
    expect(calls.some((c) => c.startsWith('csc.exe'))).toBe(false)
    await install()
    expect(calls.filter((c) => c.startsWith('cmd.exe'))).toHaveLength(1)
  })

  it('fails when the compiler fails', async () => {
    const { install, files } = setup({ compileCode: 1 })
    await expect(install()).rejects.toThrow('did not compile')
    expect([...files].some((p) => p.includes('build-r1'))).toBe(false)
  })

  it('fails when the self-test fails', async () => {
    await expect(setup({ selfTest: 'self-test failed: ping' }).install()).rejects.toThrow(
      'self-test',
    )
  })

  it('fails when Windows gives no profile folder', async () => {
    const { install } = setup({ run: async () => ({ code: 0, stdout: '%LOCALAPPDATA%' }) })
    await expect(install()).rejects.toThrow('LOCALAPPDATA')
  })

  it('fails when wslpath fails', async () => {
    const { install } = setup({
      run: async (file) =>
        file.endsWith('cmd.exe')
          ? { code: 0, stdout: 'C:\\Users\\Me\\AppData\\Local' }
          : { code: 1, stdout: '' },
    })
    await expect(install()).rejects.toThrow('wslpath')
  })
})
