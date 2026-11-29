import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appendRollingLog } from '../src/main/services/cacheFiles'
import { drainRuntimeLog, initRuntimeLog, runtimeLog } from '../src/main/services/runtimeLog'

describe('runtimeLog', () => {
  let root = ''

  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true })
  })

  it('writes structured records under the user data log folder', async () => {
    root = await mkdtemp(join(tmpdir(), 'assetdock-log-'))
    initRuntimeLog(root)

    runtimeLog('transfer-start', { items: 2 })
    await drainRuntimeLog()

    const entries = (await readFile(join(root, 'logs', 'assetdock.log'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line))
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ event: 'transfer-start', items: 2 })
    expect(entries[0].time).toEqual(expect.any(String))
    expect(entries[0].pid).toEqual(expect.any(Number))
  })

  it('rotates the previous log before appending beyond the configured limit', async () => {
    root = await mkdtemp(join(tmpdir(), 'assetdock-log-'))
    const file = join(root, 'assetdock.log')
    await appendRollingLog(file, 'a'.repeat(2 * 1024 * 1024))
    await appendRollingLog(file, 'next')

    expect((await readFile(`${file}.1`, 'utf8'))).toBe('a'.repeat(2 * 1024 * 1024))
    expect(await readFile(file, 'utf8')).toBe('next')
  })
})
