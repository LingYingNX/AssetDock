import { ipcMain } from 'electron'
import type { DedupRule, DedupScanResult } from '../../shared/types'
import { send } from '../events'
import { colorOf, dHashColor, dHashHex, dedupScanRows, groupSimilar, normalizeFolder, sortByQuality, splitStoredHash, type DedupInputRow, type DedupKeyed } from '../services/dedup'
import { realPathWithinRoot } from '../services/libResolve'
import { absPathFor, releaseScope, scopeFor, type Scope } from './context'

/** 只并行路径解析/文件头检查;sharp 解码在 sharpInput.ts 里串行排队,避免 libvips 并发崩溃 */
const HASH_WORKERS = 6

export function registerDedupIpc(): void {
  ipcMain.handle('dedup:scan', async (_e, libraryId: number, rule: DedupRule, folder?: string | null): Promise<DedupScanResult> => {
    const s = scopeFor(libraryId)
    if (!s) return { error: '素材库不存在' }
    try {
      const scope = normalizeFolder(folder)
      const rows = dedupScanRows(s.db, libraryId, scope)
      const total = rows.length
      const { items, cached } = await computeHashes(s, rows, rule, (done, workTotal, hit) => {
        send('dedup:progress', { done, total: workTotal, cached: hit })
      })
      const groups = groupSimilar(items, rule).map((group) => ({
        candidates: sortByQuality(group).map((row) => ({
          id: row.id,
          relPath: row.relPath,
          name: row.name,
          width: row.width,
          height: row.height,
          sizeBytes: row.sizeBytes,
          fingerprint: row.fingerprint
        }))
      }))
      return { scanned: total, cached, groups }
    } catch (error) {
      return { error: error instanceof Error ? error.message : '去重扫描失败' }
    } finally {
      releaseScope(s)
    }
  })
}

/**
 * 逐行补哈希并汇总。已存哈希且前缀(指纹)未变的直接复用;
 * 哈希写回 phash 列,解码失败的行不进比对(下次扫描会再试)。
 */
async function computeHashes(
  s: Scope,
  rows: DedupInputRow[],
  rule: DedupRule,
  onProgress: (done: number, total: number, cached: number) => void
): Promise<{ items: DedupKeyed[]; cached: number }> {
  const pending = rows.filter((row) => {
    const stored = splitStoredHash(row.phash)
    if (stored.fp !== row.fingerprint || !stored.hash) return true
    /* 色块签名只有严格档用;其余档不要为了补它把整库重新解码 */
    return rule === 'strict' && !stored.color
  })
  const cached = rows.length - pending.length
  const workTotal = pending.length
  let done = 0
  let cursor = 0
  const computed = new Map<number, { hash: string; color?: string }>()
  const toStore = new Map<number, string>()
  onProgress(0, workTotal, cached)
  const worker = async (): Promise<void> => {
    while (cursor < pending.length) {
      const row = pending[cursor++]
      const stored = splitStoredHash(row.phash)
      const reusable = stored.fp === row.fingerprint && stored.hash ? stored.hash : null
      const real = await realPathWithinRoot(s.libPath, absPathFor(s, row.relPath))
      let probe: { hash: string; color?: string } | null = null
      if (real) {
        if (reusable) {
          const color = await colorOf(real)
          if (color) probe = { hash: reusable, color }
        } else if (rule === 'strict') {
          probe = await dHashColor(real)
        } else {
          const hash = await dHashHex(real)
          if (hash) probe = { hash }
        }
      }
      if (probe) {
        computed.set(row.id, probe)
        toStore.set(row.id, `${row.fingerprint}:${probe.hash}${probe.color ? `:${probe.color}` : ''}`)
      }
      done++
      onProgress(done, workTotal, cached)
    }
  }
  await Promise.all(Array.from({ length: Math.min(HASH_WORKERS, Math.max(1, pending.length)) }, worker))
  /* 一次事务写回本轮哈希;逐张 autocommit 会把首次扫描拖成几千次 fsync */
  if (toStore.size > 0) {
    const update = s.db.prepare('UPDATE assets SET phash = ? WHERE id = ?')
    s.db.transaction(() => {
      for (const [id, value] of toStore) update.run(value, id)
    })()
  }
  /* 本轮新算的优先(本地行对象的 phash 还是旧值);已存哈希要求前缀即当前指纹,
     对不上且本轮没算出来(解码失败)的行不参与比对 */
  return { items: rows.flatMap((row) => {
    const stored = splitStoredHash(row.phash)
    const sameFile = stored.fp === row.fingerprint
    const fresh = computed.get(row.id)
    const hash = fresh?.hash ?? (sameFile ? stored.hash : null)
    const color = fresh?.color ?? (sameFile ? stored.color : null)
    return hash ? [{ ...row, hash, ...(color ? { color } : {}) }] : []
  }), cached }
}
