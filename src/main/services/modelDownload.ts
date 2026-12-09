import { mkdir, open, rename, rm, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative } from 'node:path'

export interface ModelDownloadFile {
  path: string
  size: number
}

export interface ModelDownloadProgress {
  downloadedBytes: number
  totalBytes: number
  currentFile?: string
}

export interface ModelDownloadOptions {
  destDir: string
  files: ModelDownloadFile[]
  urlForFile: (path: string) => string
  signal: AbortSignal
  headers?: Record<string, string>
  onProgress?: (progress: ModelDownloadProgress) => void
}

const HEADER_TIMEOUT_MS = 30_000
const IDLE_TIMEOUT_MS = 60_000

class ModelDownloadAbortError extends Error {
  readonly name = 'AbortError'
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new ModelDownloadAbortError('已取消下载')
}

async function fileSize(path: string): Promise<number | null> {
  try {
    return (await stat(path)).size
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

function modelFilePath(root: string, relativePath: string): string {
  if (!relativePath || isAbsolute(relativePath)) {
    throw new Error(`模型文件路径无效：${relativePath}`)
  }
  const target = join(root, relativePath)
  const rel = relative(root, target)
  if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`)) {
    throw new Error(`模型文件路径越界：${relativePath}`)
  }
  return target
}

function timeoutError(message: string): Error {
  const error = new Error(message)
  error.name = 'TimeoutError'
  return error
}

/**
 * 大文件下载专用：流式写 `.part`、支持 Range 续传，不把整块权重读进内存。
 * 不套 writeFileAtomically 是因为它按 Buffer 写临时文件，GB 级模型会直接吃满内存。
 */
export async function downloadModelFiles(options: ModelDownloadOptions): Promise<void> {
  const totalBytes = options.files.reduce((sum, file) => sum + file.size, 0)
  let completedBytes = 0

  const report = (currentFile?: string, fileBytes = 0): void => {
    options.onProgress?.({ downloadedBytes: completedBytes + fileBytes, totalBytes, currentFile })
  }

  for (const file of options.files) {
    throwIfAborted(options.signal)
    if (!file.path || !Number.isFinite(file.size) || file.size <= 0) {
      throw new Error(`模型文件清单无效：${file.path || '(empty)'}`)
    }
    const finalPath = modelFilePath(options.destDir, file.path)
    const partPath = `${finalPath}.part`
    await mkdir(dirname(finalPath), { recursive: true })

    const existingFinal = await fileSize(finalPath)
    if (existingFinal === file.size) {
      completedBytes += file.size
      report()
      continue
    }
    if (existingFinal != null) await rm(finalPath, { force: true })

    let partSize = await fileSize(partPath)
    if (partSize != null && partSize > file.size) {
      await rm(partPath, { force: true })
      partSize = null
    }
    if (partSize === file.size) {
      await rm(finalPath, { force: true })
      await rename(partPath, finalPath)
      completedBytes += file.size
      report()
      continue
    }

    const start = partSize ?? 0
    const headers: Record<string, string> = {
      Accept: 'application/octet-stream',
      ...options.headers
    }
    if (start > 0) headers.Range = `bytes=${start}-`

    const controller = new AbortController()
    let headerTimedOut = false
    let idleTimedOut = false
    let idleTimer: ReturnType<typeof setTimeout> | null = null
    const onAbort = (): void => controller.abort()
    options.signal.addEventListener('abort', onAbort, { once: true })
    const headerTimer = setTimeout(() => {
      headerTimedOut = true
      controller.abort()
    }, HEADER_TIMEOUT_MS)

    try {
      let response: Response
      try {
        response = await fetch(options.urlForFile(file.path), {
          method: 'GET',
          headers,
          signal: controller.signal,
          redirect: 'follow'
        })
      } catch (error) {
        if (headerTimedOut) throw timeoutError('连接下载源超时')
        const message = error instanceof Error ? error.message : ''
        if (/fetch failed|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT/i.test(message)) {
          throw new Error('无法连接下载源，请检查网络或切换下载源')
        }
        throw error
      }
      clearTimeout(headerTimer)
      if (headerTimedOut) throw timeoutError('连接 HuggingFace 超时')
      throwIfAborted(options.signal)

      if (response.status === 416 && start === file.size) {
        await rm(finalPath, { force: true })
        await rename(partPath, finalPath)
        completedBytes += file.size
        report()
        continue
      }
      if (response.status !== 200 && response.status !== 206) {
        throw new Error(`下载失败（HTTP ${response.status}）`)
      }
      const reader = response.body?.getReader()
      if (!reader) throw new Error('下载响应没有内容')

      /* 有些代理会忽略 Range 直接回 200；此时必须从头覆盖，不能接着旧 .part 追加。 */
      const append = start > 0 && response.status === 206
      const fileStart = append ? start : 0
      const handle = await open(partPath, append ? 'a' : 'w')
      let fileWritten = 0
      idleTimer = setTimeout(() => {
        idleTimedOut = true
        controller.abort()
      }, IDLE_TIMEOUT_MS)
      try {
        while (true) {
          throwIfAborted(options.signal)
          const { done, value } = await reader.read()
          if (done) break
          if (!value || value.byteLength === 0) continue
          if (idleTimer) clearTimeout(idleTimer)
          idleTimer = setTimeout(() => {
            idleTimedOut = true
            controller.abort()
          }, IDLE_TIMEOUT_MS)
          await handle.write(value)
          fileWritten += value.byteLength
          report(file.path, fileStart + fileWritten)
        }
      } catch (error) {
        if (idleTimedOut) throw timeoutError('下载连接超时（60 秒无数据）')
        throw error
      } finally {
        if (idleTimer) clearTimeout(idleTimer)
        await handle.close()
      }

      const partWritten = await fileSize(partPath)
      if (partWritten !== file.size) {
        throw new Error(`下载不完整：${file.path}（${partWritten ?? 0}/${file.size}）`)
      }
      await rm(finalPath, { force: true })
      await rename(partPath, finalPath)
      completedBytes += file.size
      report()
    } finally {
      clearTimeout(headerTimer)
      if (idleTimer) clearTimeout(idleTimer)
      options.signal.removeEventListener('abort', onAbort)
    }

  }
}
