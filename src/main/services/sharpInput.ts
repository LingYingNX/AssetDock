import { open } from 'node:fs/promises'

/**
 * sharp/libvips 的错误缓冲区是进程级共享的。两路 sharp 同时在跑时,
 * 一路在错误路径上读到另一路清空/重写的缓冲区,会让 CRT 的参数校验
 * 直接 __fastfail(0xC0000409) 结束主进程。所有 sharp 操作统一排这一条队。
 */
let tail: Promise<unknown> = Promise.resolve()

export function sharpTask<T>(task: () => Promise<T>): Promise<T> {
  const run = tail.then(task, task)
  tail = run.then(
    () => undefined,
    () => undefined
  )
  return run
}

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/**
 * 只放行 sharp 有可能识别的文件头。文件头认不出时 sharp 会走
 * `DetermineImageType` 的错误分支去读 libvips 错误缓冲区,正是崩溃点;
 * 这类文件直接交给占位图/失败分支,不要进 sharp。
 */
export function hasKnownSharpHeader(head: Buffer): boolean {
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return true
  if (head.length >= 8 && head.subarray(0, 8).equals(PNG_SIG)) return true
  const ascii = head.toString('latin1')
  if (ascii.startsWith('GIF87a') || ascii.startsWith('GIF89a')) return true
  if (ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WEBP') return true
  if (
    head.length >= 4 &&
    ((head[0] === 0x49 && head[1] === 0x49 && head[2] === 0x2a && head[3] === 0x00) ||
      (head[0] === 0x4d && head[1] === 0x4d && head[2] === 0x00 && head[3] === 0x2a))
  ) {
    return true
  }
  if (ascii.slice(4, 8) === 'ftyp') return true
  const start = head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf ? 3 : 0
  if (head.subarray(start).toString('utf8').trimStart().startsWith('<')) return true
  return false
}

/** 读不到文件或文件头不在白名单里时返回 false:调用方应跳过 sharp。 */
export async function isSharpLoadable(absPath: string): Promise<boolean> {
  const handle = await open(absPath, 'r').catch(() => null)
  if (!handle) return false
  try {
    const head = Buffer.alloc(32)
    const { bytesRead } = await handle.read(head, 0, head.length, 0)
    return bytesRead > 0 && hasKnownSharpHeader(head.subarray(0, bytesRead))
  } catch {
    return false
  } finally {
    await handle.close().catch(() => undefined)
  }
}
