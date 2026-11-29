import { describe, expect, it } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hasKnownSharpHeader, isSharpLoadable, sharpTask } from '../src/main/services/sharpInput'

describe('sharp 文件头白名单', () => {
  it('识别 sharp 支持的位图与 SVG', () => {
    expect(hasKnownSharpHeader(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe(true)
    expect(hasKnownSharpHeader(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]))).toBe(true)
    expect(hasKnownSharpHeader(Buffer.from('GIF89a......'))).toBe(true)
    expect(hasKnownSharpHeader(Buffer.from('RIFF1234WEBP'))).toBe(true)
    expect(hasKnownSharpHeader(Buffer.from([0x49, 0x49, 0x2a, 0x00]))).toBe(true)
    expect(hasKnownSharpHeader(Buffer.from([0x4d, 0x4d, 0x00, 0x2a]))).toBe(true)
    expect(hasKnownSharpHeader(Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66]))).toBe(true)
    expect(hasKnownSharpHeader(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg">'))).toBe(true)
    expect(hasKnownSharpHeader(Buffer.from('<?xml version="1.0"?><svg>'))).toBe(true)
  })

  it('拒绝普通文本与空文件', () => {
    expect(hasKnownSharpHeader(Buffer.from('hello world'))).toBe(false)
    expect(hasKnownSharpHeader(Buffer.alloc(0))).toBe(false)
  })

  it('读不到的文件与坏文件头不进 sharp', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'assetdock-sharp-'))
    const bad = join(dir, 'bad.jpg')
    await writeFile(bad, 'not an image')
    try {
      expect(await isSharpLoadable(bad)).toBe(false)
      expect(await isSharpLoadable(join(dir, 'missing.jpg'))).toBe(false)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('sharp 串行队列', () => {
  it('前一个任务结束后才启动下一个', async () => {
    const events: string[] = []
    const run = (name: string, delay: number): Promise<void> =>
      sharpTask(async () => {
        events.push(`start:${name}`)
        await new Promise((resolve) => setTimeout(resolve, delay))
        events.push(`end:${name}`)
      })

    await Promise.all([run('a', 20), run('b', 1)])
    expect(events).toEqual(['start:a', 'end:a', 'start:b', 'end:b'])
  })
})
