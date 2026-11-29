import { access, appendFile, mkdir, readdir, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { dirname, isAbsolute, join, relative } from 'node:path'

const writeLocks = new Map<string, Promise<void>>()

export async function appendRollingLog(path: string, line: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const size = await stat(path).then((entry) => entry.size, (error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    return 0
  })
  if (size >= 2 * 1024 * 1024) {
    await rm(`${path}.1`, { force: true })
    await rename(path, `${path}.1`)
  }
  await appendFile(path, line, 'utf8')
}

export function isWithinRoot(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..\\') && !rel.startsWith('../'))
}

export async function fileExists(path: string): Promise<boolean> {
  return access(path).then(() => true, () => false)
}

export async function writeFileAtomically(path: string, contents: string | Buffer): Promise<void> {
  const previous = writeLocks.get(path) ?? Promise.resolve()
  let release!: () => void
  const current = new Promise<void>((resolve) => {
    release = resolve
  })
  writeLocks.set(path, current)
  await previous
  try {
    await mkdir(dirname(path), { recursive: true })
    const temp = `${path}.tmp-${process.pid}-${randomUUID()}`
    try {
      await writeFile(temp, contents)
      try {
        await rename(temp, path)
      } catch (error) {
        if (process.platform !== 'win32' || !['EPERM', 'EEXIST'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
        await rm(path, { force: true })
        await rename(temp, path)
      }
    } finally {
      await rm(temp, { force: true })
    }
  } finally {
    release()
    if (writeLocks.get(path) === current) writeLocks.delete(path)
  }
}

export async function moveFileIfPresent(source: string, target: string): Promise<boolean> {
  try {
    await access(source)
  } catch {
    return false
  }
  await mkdir(dirname(target), { recursive: true })
  await rm(target, { force: true })
  await rename(source, target)
  return true
}

export async function removeFileAndPrune(path: string, stopRoot: string): Promise<void> {
  if (!isWithinRoot(stopRoot, path)) throw new Error('cache path escapes its source root')
  await rm(path, { force: true })
  let dir = dirname(path)
  while (dir !== stopRoot && isWithinRoot(stopRoot, dir)) {
    try {
      await rmdir(dir)
    } catch {
      break
    }
    dir = dirname(dir)
  }
}

/**
 * 扫描期孤儿清理的通用形态:缓存文件名一律是 `<指纹>.<ext>` 或 `<指纹>-<页>.jpg`,
 * 指纹不在活集合里就删。跳过 `tmp-` 前缀:那是正在进行的任务留下的临时产物。
 */
export async function collectOrphanFingerprintFiles(root: string, live: ReadonlySet<string>): Promise<number> {
  let removed = 0
  const doomed: string[] = []
  for (const name of await readdir(root).catch(() => [] as string[])) {
    if (name.startsWith('tmp-') || name.includes('.tmp-')) continue
    const fingerprint = name.replace(/-\d+\.jpg$/i, '').replace(/\.[a-z0-9]+$/i, '')
    if (!live.has(fingerprint)) doomed.push(name)
  }
  for (let i = 0; i < doomed.length; i += 16) {
    await Promise.all(doomed.slice(i, i + 16).map((name) =>
      rm(join(root, name), { recursive: true, force: true }).catch(() => undefined)
    ))
    removed += Math.min(16, doomed.length - i)
  }
  return removed
}
