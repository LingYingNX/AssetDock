import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createServer, type Server } from 'node:http'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compareVersion, parseUpdateManifest } from '../src/shared/appUpdate'
import { downloadUpdate, resolveDownloadedUpdatePath, resolveUpdateFromTexts, updateDownloadName } from '../src/main/services/appUpdate'

describe('compareVersion', () => {
  it('orders by major, minor and patch', () => {
    expect(compareVersion('1.2.3', '1.2.3')).toBe(0)
    expect(compareVersion('1.2.4', '1.2.3')).toBe(1)
    expect(compareVersion('1.2.3', '1.2.4')).toBe(-1)
    expect(compareVersion('2.0.0', '1.9.9')).toBe(1)
    expect(compareVersion('1.10.0', '1.9.0')).toBe(1)
  })

  it('tolerates v-prefix and prerelease suffixes', () => {
    expect(compareVersion('v1.0.0', '1.0.0')).toBe(0)
    expect(compareVersion('1.1.0-beta.1', '1.0.0')).toBe(1)
  })

  it('falls back to 0.0.0 for unparseable input', () => {
    expect(compareVersion('dev', '0.0.0')).toBe(0)
    expect(compareVersion('', '1.0.0')).toBe(-1)
  })
})

describe('parseUpdateManifest', () => {
  it('parses the native manifest shape', () => {
    const manifest = parseUpdateManifest(JSON.stringify({
      version: '1.1.0',
      publishedAt: '2026-11-19',
      downloadUrl: 'https://example.com/AssetDock-1.1.0.exe',
      sizeBytes: 1024,
      notes: ['新增关于页', '修复缩略图']
    }))
    expect(manifest).toEqual({
      version: '1.1.0',
      publishedAt: '2026-11-19',
      downloadUrl: 'https://example.com/AssetDock-1.1.0.exe',
      sizeBytes: 1024,
      notes: ['新增关于页', '修复缩略图']
    })
  })

  it('normalizes a GitHub release and prefers the installer asset', () => {
    const manifest = parseUpdateManifest(JSON.stringify({
      tag_name: 'v1.2.0',
      published_at: '2026-11-19T08:00:00Z',
      body: '# 新功能\n- 更新检测\n* 进度条',
      assets: [
        { name: 'source.zip', browser_download_url: 'https://example.com/source.zip', size: 10 },
        { name: 'AssetDock-Setup-1.2.0.exe', browser_download_url: 'https://example.com/setup.exe', size: 2048 }
      ]
    }))
    expect(manifest?.version).toBe('v1.2.0')
    expect(manifest?.publishedAt).toBe('2026-11-19')
    expect(manifest?.downloadUrl).toBe('https://example.com/setup.exe')
    expect(manifest?.sizeBytes).toBe(2048)
    expect(manifest?.notes).toEqual(['新功能', '更新检测', '进度条'])
  })

  it('returns null for bad JSON or a manifest without a version', () => {
    expect(parseUpdateManifest('not json')).toBeNull()
    expect(parseUpdateManifest('[]')).toBeNull()
    expect(parseUpdateManifest(JSON.stringify({ notes: ['x'] }))).toBeNull()
  })

  it('leaves download fields empty when the release has no assets', () => {
    const manifest = parseUpdateManifest(JSON.stringify({ tag_name: 'v1.0.1', body: '' }))
    expect(manifest?.downloadUrl).toBe('')
    expect(manifest?.sizeBytes).toBeNull()
    expect(manifest?.notes).toEqual([])
  })
})

describe('resolveUpdateFromTexts', () => {
  const manifest = JSON.stringify({ version: '1.1.0', notes: ['一条更新'] })

  it('takes the first parseable source and skips null entries', () => {
    const result = resolveUpdateFromTexts('1.0.0', [null, manifest])
    expect(result.hasUpdate).toBe(true)
    expect(result.manifest?.version).toBe('1.1.0')
    expect(result.error).toBe('')
  })

  it('stops at the first usable manifest without consulting later ones', () => {
    const result = resolveUpdateFromTexts('1.1.0', [manifest, JSON.stringify({ version: '9.9.9' })])
    expect(result.hasUpdate).toBe(false)
    expect(result.manifest?.version).toBe('1.1.0')
  })

  it('reports failure when every source is empty or malformed', () => {
    expect(resolveUpdateFromTexts('1.0.0', [null, '', 'not json']).error).toBe('暂无可用更新来源')
    expect(resolveUpdateFromTexts('1.0.0', [null]).manifest).toBeNull()
  })
})

/**
 * 下载校验:响应带 content-length 且清单给了 sizeBytes 时才比对。
 * 用本地 HTTP 服务模拟两种服务器(声明正确大小 / 声明更大但实际更短),
 * 不依赖外网。
 */
describe('downloadUpdate size check', () => {
  let root = ''
  let server: Server | null = null
  let baseUrl = ''
  const payload = Buffer.from('assetdock-installer-payload')

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'mediahub-update-'))
    server = createServer((req, res) => {
      if (req.url === '/honest') {
        res.writeHead(200, { 'content-length': String(payload.length) })
        res.end(payload)
        return
      }
      /* 服务器声明了比实际更长的内容,然后提前结束:模拟被截断的安装包 */
      res.writeHead(200, { 'content-length': String(payload.length + 32) })
      res.write(payload)
      res.end()
    })
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('server did not bind')
    baseUrl = `http://127.0.0.1:${address.port}`
  })
  afterEach(async () => {
    await new Promise<void>((resolve) => server?.close(() => resolve()) ?? resolve())
    server = null
    await rm(root, { recursive: true, force: true })
  })

  it('keeps the file when the received bytes match the manifest size', async () => {
    const dest = join(root, 'updates', 'update.bin')
    await downloadUpdate(`${baseUrl}/honest`, dest, () => {}, payload.length)
    await expect(readFile(dest)).resolves.toEqual(payload)
  })

  it('deletes the partial file and throws when the size does not match', async () => {
    const dest = join(root, 'updates', 'update.bin')
    await expect(downloadUpdate(`${baseUrl}/honest`, dest, () => {}, payload.length + 1))
      .rejects.toThrow('安装包大小不符')
    await expect(stat(dest)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('skips the check when the manifest has no size or the server omits content-length', async () => {
    const dest = join(root, 'updates', 'no-size.bin')
    await downloadUpdate(`${baseUrl}/honest`, dest, () => {}, null)
    await expect(readFile(dest)).resolves.toEqual(payload)

    /* 服务器不给 content-length 时无法比对,保持原有行为不报错 */
    const chunked = createServer((_req, res) => {
      res.writeHead(200, { 'transfer-encoding': 'chunked' })
      res.end(payload)
    })
    await new Promise<void>((resolve) => chunked.listen(0, '127.0.0.1', resolve))
    const address = chunked.address()
    if (!address || typeof address === 'string') throw new Error('server did not bind')
    const chunkedDest = join(root, 'updates', 'chunked.bin')
    try {
      await downloadUpdate(`http://127.0.0.1:${address.port}/`, chunkedDest, () => {}, 1)
      await expect(readFile(chunkedDest)).resolves.toEqual(payload)
    } finally {
      await new Promise<void>((resolve) => chunked.close(() => resolve()))
    }
  })
})

describe('resolveDownloadedUpdatePath', () => {
  let updatesDir = ''
  let outside = ''

  beforeEach(async () => {
    updatesDir = await mkdtemp(join(tmpdir(), 'mediahub-updates-dir-'))
    outside = await mkdtemp(join(tmpdir(), 'mediahub-updates-outside-'))
  })
  afterEach(async () => {
    await rm(updatesDir, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  })

  it('accepts a downloaded installer inside the updates directory', async () => {
    const file = join(updatesDir, 'update-1.bin')
    await writeFile(file, 'installer')
    await expect(resolveDownloadedUpdatePath(updatesDir, file)).resolves.toBeTruthy()
  })

  it('rejects paths outside the updates directory and missing files', async () => {
    const outsideFile = join(outside, 'secret.exe')
    await writeFile(outsideFile, 'nope')
    await expect(resolveDownloadedUpdatePath(updatesDir, outsideFile)).resolves.toBeNull()
    await expect(resolveDownloadedUpdatePath(updatesDir, join(updatesDir, 'missing.bin'))).resolves.toBeNull()
    await expect(resolveDownloadedUpdatePath(updatesDir, '')).resolves.toBeNull()
  })
})

describe('updateDownloadName', () => {
  it('keeps the installer extension so the shell can launch it', () => {
    expect(updateDownloadName('https://example.com/AssetDock-1.2.1-Setup.exe', 1)).toBe('update-1.exe')
    expect(updateDownloadName('https://example.com/AssetDock.msi', 2)).toBe('update-2.msi')
  })

  it('falls back to .bin for unknown or unparseable URLs', () => {
    expect(updateDownloadName('https://example.com/download', 3)).toBe('update-3.bin')
    expect(updateDownloadName('https://example.com/file.php?f=setup.exe', 4)).toBe('update-4.bin')
    expect(updateDownloadName('not a url', 5)).toBe('update-5.bin')
  })
})
