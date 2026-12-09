import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { downloadModelFiles } from '../src/main/services/modelDownload'

let root = ''
let server: Server | null = null

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'assetdock-model-download-'))
})

afterEach(async () => {
  server?.closeAllConnections?.()
  await new Promise<void>((resolve) => {
    if (!server) {
      resolve()
      return
    }
    server.close(() => resolve())
  })
  server = null
  await rm(root, { recursive: true, force: true })
})

async function startServer(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<string> {
  server = createServer(handler)
  await new Promise<void>((resolve, reject) => {
    server!.once('error', reject)
    server!.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('test server has no port')
  return `http://127.0.0.1:${address.port}`
}

function sendBuffer(
  req: IncomingMessage,
  res: ServerResponse,
  data: Buffer,
  options: { ignoreRange?: boolean; delayMs?: number } = {}
): void {
  let start = 0
  let end = data.length - 1
  let status = 200
  const range = req.headers.range
  if (!options.ignoreRange && range) {
    const match = /^bytes=(\d+)-(\d*)$/.exec(range)
    if (match) {
      start = Number(match[1])
      end = match[2] ? Number(match[2]) : data.length - 1
      status = 206
      res.setHeader('Content-Range', `bytes ${start}-${end}/${data.length}`)
    }
  }
  res.statusCode = status
  res.setHeader('Content-Length', String(end - start + 1))
  if (!options.delayMs) {
    res.end(data.subarray(start, end + 1))
    return
  }
  let offset = start
  const send = (): void => {
    if (res.destroyed) return
    if (offset > end) {
      res.end()
      return
    }
    const next = Math.min(offset + 64 * 1024, end + 1)
    res.write(data.subarray(offset, next))
    offset = next
    setTimeout(send, options.delayMs)
  }
  send()
}

async function sizeOf(path: string): Promise<number | null> {
  return stat(path).then((entry) => entry.size, () => null)
}

describe('downloadModelFiles', () => {
  it('downloads multiple files and reports aggregate progress', async () => {
    const a = Buffer.alloc(1_500_000, 7)
    const b = Buffer.alloc(300_000, 9)
    const base = await startServer((req, res) => {
      if (req.url === '/a.bin') sendBuffer(req, res, a)
      else if (req.url === '/b.bin') sendBuffer(req, res, b)
      else {
        res.statusCode = 404
        res.end()
      }
    })
    const progress: number[] = []
    await downloadModelFiles({
      destDir: root,
      files: [{ path: 'a.bin', size: a.length }, { path: 'b.bin', size: b.length }],
      urlForFile: (path) => `${base}/${path}`,
      signal: new AbortController().signal,
      onProgress: (value) => progress.push(value.downloadedBytes)
    })
    expect(await readFile(join(root, 'a.bin'))).toEqual(a)
    expect(await readFile(join(root, 'b.bin'))).toEqual(b)
    expect(progress.at(-1)).toBe(a.length + b.length)
  })

  it('resumes a partial file with a Range request', async () => {
    const data = Buffer.alloc(1_000_000, 3)
    let range = ''
    const base = await startServer((req, res) => {
      range = String(req.headers.range ?? '')
      sendBuffer(req, res, data)
    })
    await writeFile(join(root, 'a.bin.part'), data.subarray(0, 1000))
    await downloadModelFiles({
      destDir: root,
      files: [{ path: 'a.bin', size: data.length }],
      urlForFile: () => `${base}/a.bin`,
      signal: new AbortController().signal
    })
    expect(range).toBe('bytes=1000-')
    expect(await readFile(join(root, 'a.bin'))).toEqual(data)
  })

  it('restarts from zero when the server ignores Range', async () => {
    const data = Buffer.alloc(1_000_000, 5)
    const base = await startServer((req, res) => sendBuffer(req, res, data, { ignoreRange: true }))
    await writeFile(join(root, 'a.bin.part'), data.subarray(0, 100))
    await downloadModelFiles({
      destDir: root,
      files: [{ path: 'a.bin', size: data.length }],
      urlForFile: () => `${base}/a.bin`,
      signal: new AbortController().signal
    })
    expect(await readFile(join(root, 'a.bin'))).toEqual(data)
  })

  it('keeps a resumable .part file when cancelled', async () => {
    const data = Buffer.alloc(1_000_000, 11)
    const base = await startServer((req, res) => sendBuffer(req, res, data, { delayMs: 20 }))
    const controller = new AbortController()
    let aborted = false
    await expect(downloadModelFiles({
      destDir: root,
      files: [{ path: 'a.bin', size: data.length }],
      urlForFile: () => `${base}/a.bin`,
      signal: controller.signal,
      onProgress: (value) => {
        if (!aborted && value.downloadedBytes > 0) {
          aborted = true
          controller.abort()
        }
      }
    })).rejects.toBeTruthy()
    const partSize = await sizeOf(join(root, 'a.bin.part'))
    expect(partSize).toBeGreaterThan(0)
    expect(partSize).toBeLessThan(data.length)
    expect(await sizeOf(join(root, 'a.bin'))).toBeNull()
  }, 15_000)
})
