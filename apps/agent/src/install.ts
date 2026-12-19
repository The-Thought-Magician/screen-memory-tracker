const CMD = '/mnt/c/Windows/System32/cmd.exe'
const CSC = '/mnt/c/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe'
const WSLPATH = '/usr/bin/wslpath'
const WINDOWS_PATH = /^[A-Za-z]:\\[^\r\n"<>|*?]+$/
const OLD = /^smt-worker-[0-9a-f]{12}\.exe$/
const BUILD_MS = 120_000

export type Run = (
  file: string,
  args: string[],
  options: { cwd: string; timeoutMs: number },
) => Promise<{ code: number; stdout: string }>

export type InstallDeps = {
  run: Run
  exists(path: string): Promise<boolean>
  mkdir(path: string): Promise<void>
  write(path: string, text: string): Promise<void>
  rename(from: string, to: string): Promise<void>
  remove(path: string): Promise<void>
  list(path: string): Promise<string[]>
  source: string
  hash: string
  random(): string
}

export function createInstaller(deps: InstallDeps): () => Promise<string> {
  const { run, source, hash } = deps
  let folder: string | undefined

  async function convert(flag: '-u' | '-w', path: string): Promise<string> {
    const result = await run(WSLPATH, [flag, path], { cwd: '/mnt/c', timeoutMs: 10_000 })
    const out = result.stdout.trim()
    if (result.code !== 0 || !out) throw new Error('wslpath failed')
    return out
  }

  async function where(): Promise<string> {
    if (folder) return folder
    const asked = await run(CMD, ['/c', 'echo %LOCALAPPDATA%'], {
      cwd: '/mnt/c',
      timeoutMs: 30_000,
    })
    const local = asked.stdout.trim()
    if (asked.code !== 0 || !WINDOWS_PATH.test(local)) throw new Error('no LOCALAPPDATA folder')
    folder = `${await convert('-u', local)}/smt`
    return folder
  }

  async function build(dir: string, exe: string): Promise<void> {
    await deps.mkdir(dir)
    const work = `${dir}/build-${deps.random()}`
    await deps.mkdir(work)
    try {
      const code = `${work}/worker.cs`
      const fresh = `${work}/worker.exe`
      await deps.write(code, source)
      const compiled = await run(
        CSC,
        [
          '/nologo',
          '/target:exe',
          '/optimize',
          `/out:${await convert('-w', fresh)}`,
          '/r:System.Drawing.dll',
          '/r:System.Web.Extensions.dll',
          await convert('-w', code),
        ],
        { cwd: '/mnt/c', timeoutMs: BUILD_MS },
      )
      if (compiled.code !== 0) throw new Error(`worker did not compile: ${compiled.stdout}`)
      const check = await run(fresh, ['--self-test'], { cwd: '/mnt/c', timeoutMs: 30_000 })
      if (!check.stdout.startsWith('self-test ok')) throw new Error('worker failed its self-test')
      await deps.rename(fresh, exe)
    } finally {
      await deps.remove(work)
    }
    for (const name of await deps.list(dir)) {
      if (OLD.test(name) && `${dir}/${name}` !== exe) await deps.remove(`${dir}/${name}`)
    }
  }

  return async () => {
    const dir = await where()
    const exe = `${dir}/smt-worker-${hash}.exe`
    if (!(await deps.exists(exe))) await build(dir, exe)
    return exe
  }
}
