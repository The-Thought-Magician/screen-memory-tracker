import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { dataDirOf, parseEnv, withEnvFile } from './env.ts'

const scratch = new URL('../../../.scratch/', import.meta.url).pathname
let dir = ''

beforeEach(async () => {
  await mkdir(scratch, { recursive: true })
  dir = await mkdtemp(join(scratch, 'env-'))
})
afterEach(() => rm(dir, { recursive: true, force: true }))

describe('parseEnv', () => {
  it('reads quoted and bare values and skips comments and blanks', () => {
    const text = `# note\n\nA='one two'\nB="three"\nexport C=four\nD='it$(x)'\nE='\n1bad=x\n`
    expect(parseEnv(text)).toEqual({ A: 'one two', B: 'three', C: 'four', D: 'it$(x)', E: "'" })
  })
})

describe('withEnvFile', () => {
  it('fills missing variables and keeps the ones already set', async () => {
    const path = join(dir, 'env')
    await writeFile(path, "DATABASE_URL='from-file'\nSMT_BATCH_CAP='5'\n")
    expect(withEnvFile({ SMT_BATCH_CAP: '9' }, path)).toEqual({
      DATABASE_URL: 'from-file',
      SMT_BATCH_CAP: '9',
    })
  })

  it('returns the environment unchanged when the file is missing', () => {
    expect(withEnvFile({ A: '1' }, join(dir, 'none'))).toEqual({ A: '1' })
  })
})

describe('dataDirOf', () => {
  it('uses SMT_DATA_DIR, else a folder under the home directory', () => {
    expect(dataDirOf({ SMT_DATA_DIR: '/x' })).toBe('/x')
    expect(dataDirOf({})).toMatch(/\.local\/share\/smt$/)
  })
})
