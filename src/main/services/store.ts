import type { Database } from 'better-sqlite3'
import type { AssetKind } from './ignore'
import type { AssetRow, AssetTag, LibraryRow, AssetListPage } from '../../shared/types'

/** 标签默认色板(与设计稿标签色一致,超出按序循环) */
const TAG_COLORS = ['#22D3EE', '#F97316', '#3ECF8E', '#E8A33D', '#FF7A93', '#3B82F6', '#A855F7', '#64748B']

export type { AssetRow, AssetTag, LibraryRow } from '../../shared/types'

export function createLibrary(d: Database, name: string, absPath: string): LibraryRow | { error: string } {
  // S2-5:查重收敛到 store 层且大小写不敏感(Windows 文件系统大小写不敏感,
  // 单靠 ipc 层拦截会让其它调用点创建出等价路径的第二个库)
  const all = d.prepare('SELECT id, name, path FROM libraries').all() as LibraryRow[]
  const lower = absPath.toLowerCase()
  if (all.some((l) => l.path.toLowerCase() === lower)) return { error: '该目录已绑定为素材库' }
  const info = d.prepare('INSERT INTO libraries(name, path) VALUES (?, ?)').run(name, absPath)
  return { id: Number(info.lastInsertRowid), name, path: absPath }
}

export function listLibraries(d: Database): LibraryRow[] {
  return d.prepare('SELECT id, name, path FROM libraries ORDER BY id').all() as LibraryRow[]
}

export function getLibrary(d: Database, id: number): LibraryRow | undefined {
  return d.prepare('SELECT id, name, path FROM libraries WHERE id = ?').get(id) as LibraryRow | undefined
}

function attachTags(d: Database, rows: (Omit<AssetRow, 'tags'> & { tags?: unknown })[]): void {
  if (rows.length === 0) return
  // S2-3:两段批量取标签替代逐行 tagStmt.all(N+1);行数大时分块避免 IN 参数超限
  const TAG_SQL = `SELECT at.asset_id AS assetId, t.name, t.color
     FROM asset_tags at JOIN tags t ON t.id = at.tag_id
     WHERE at.asset_id IN (`
  const CHUNK = 500
  const byId = new Map<number, { name: string; color: string }[]>()
  for (let i = 0; i < rows.length; i += CHUNK) {
    const chunk = rows.slice(i, i + CHUNK)
    const placeholders = chunk.map(() => '?').join(',')
    const tagRows = d
      .prepare(TAG_SQL + placeholders + ')')
      .all(...chunk.map((r) => r.id)) as { assetId: number; name: string; color: string }[]
    for (const t of tagRows) {
      let list = byId.get(t.assetId)
      if (!list) byId.set(t.assetId, (list = []))
      list.push({ name: t.name, color: t.color })
    }
  }
  for (const r of rows) r.tags = byId.get(r.id) ?? []
}

/** 单库全量资产行(含标签),供渲染层过滤 */
export function listAssets(d: Database, libraryId: number): AssetRow[] {
  const rows = d
    .prepare('SELECT * FROM assets WHERE library_id = ? ORDER BY imported_at DESC, id DESC')
    .all(libraryId) as (Omit<AssetRow, 'tags'> & { tags?: unknown })[]
  attachTags(d, rows)
  return rows as AssetRow[]
}

export function listAssetPage(d: Database, libraryId: number, page: AssetListPage): { assets: AssetRow[]; next?: { importedAt: string; id: number } } {
  const before = page.before
  if (before && (typeof before.importedAt !== 'string' || !Number.isSafeInteger(before.id))) {
    throw new Error('素材分页游标无效')
  }
  const rows = d.prepare(
    `SELECT * FROM assets WHERE library_id = ? AND (missing = 0 OR deleted_at IS NOT NULL)
     ${before ? 'AND (imported_at, id) < (?, ?)' : ''}
     ORDER BY imported_at DESC, id DESC LIMIT 513`
  ).all(...(before ? [libraryId, before.importedAt, before.id] : [libraryId])) as AssetRow[]
  const more = rows.length > 512
  if (more) rows.pop()
  attachTags(d, rows)
  const last = rows[rows.length - 1]
  return { assets: rows, ...(more && last ? { next: { importedAt: last.imported_at, id: last.id } } : {}) }
}

/** 按 id 取资产行(含标签),S1-7 增量合并用;不存在或已删除(硬删)的 id 自然缺席 */
export function assetsByIds(d: Database, libraryId: number, ids: number[]): AssetRow[] {
  const clean = [...new Set(ids.filter((id) => Number.isInteger(id)))]
  if (clean.length === 0) return []
  const placeholders = clean.map(() => '?').join(',')
  const rows = d
    .prepare(`SELECT * FROM assets WHERE library_id = ? AND id IN (${placeholders})`)
    .all(libraryId, ...clean) as (Omit<AssetRow, 'tags'> & { tags?: unknown })[]
  attachTags(d, rows)
  return rows as AssetRow[]
}

/** 单个完整资产行(含标签),供迁移和信息编辑使用。 */
export function assetById(d: Database, libraryId: number, assetId: number): AssetRow | undefined {
  const row = d.prepare('SELECT * FROM assets WHERE library_id = ? AND id = ?').get(libraryId, assetId) as
    | (Omit<AssetRow, 'tags'> & { tags?: unknown })
    | undefined
  if (!row) return undefined
  row.tags = d
    .prepare('SELECT t.name, t.color FROM asset_tags at JOIN tags t ON t.id = at.tag_id WHERE at.asset_id = ?')
    .all(assetId) as { name: string; color: string }[]
  return row as AssetRow
}

export interface AssetPatch {
  name?: string
  rating?: number
  favorite?: number
  review_flag?: number
  note?: string
  source_url?: string | null
  deleted_at?: string | null
  palette?: string
  width?: number
  height?: number
  duration?: number
  codec?: string | null
  fps?: number | null
  face_count?: number | null
  vertices?: number | null
}

const EDITABLE = new Set([
  'name', 'rating', 'favorite', 'review_flag', 'note', 'source_url', 'deleted_at', 'palette',
  'width', 'height', 'duration', 'codec', 'fps', 'face_count', 'vertices'
])

/**
 * AssetPatch 逐列类型校验器(S1-4):SQLite 动态类型会照单全收字符串评分等脏值,
 * 在 store 层统一窄化,handler 边界与内部调用方(watch.ts enrich)共用。
 * 校验失败静默剔除该列(白名单之外本就走 keys.filter 过滤,语义一致)。
 */
const PATCH_VALIDATORS: Partial<Record<keyof AssetPatch, (v: unknown) => boolean>> = {
  name: (v) => typeof v === 'string' && v.length <= 512,
  rating: (v) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 5,
  favorite: (v) => v === 0 || v === 1,
  review_flag: (v) => v === 0 || v === 1,
  // note 列是 NOT NULL DEFAULT ''(空串即"无备注"),null 语义归一为空串
  note: (v) => v === null || (typeof v === 'string' && v.length <= 65536),
  source_url: (v) => v === null || typeof v === 'string',
  deleted_at: (v) => v === null || (typeof v === 'string' && !Number.isNaN(Date.parse(v))),
  palette: (v) => typeof v === 'string',
  width: (v) => v === null || (Number.isInteger(v) && (v as number) > 0),
  height: (v) => v === null || (Number.isInteger(v) && (v as number) > 0),
  duration: (v) => v === null || typeof v === 'number',
  codec: (v) => v === null || typeof v === 'string',
  fps: (v) => v === null || typeof v === 'number',
  face_count: (v) => v === null || Number.isInteger(v),
  vertices: (v) => v === null || Number.isInteger(v)
}

/** 过滤 patch,只保留通过类型校验的白名单列(S1-4,store 层二次防线) */
export function sanitizeAssetPatch(patch: AssetPatch): AssetPatch {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(patch)) {
    if (EDITABLE.has(k) && PATCH_VALIDATORS[k as keyof AssetPatch]?.(v)) out[k] = v
  }
  // note 列 NOT NULL DEFAULT '':null 哨兵在写库前归一为空串
  if (out['note'] === null) out['note'] = ''
  return out as AssetPatch
}

export function updateAsset(d: Database, libraryId: number, id: number, patch: AssetPatch): boolean {
  const clean = sanitizeAssetPatch(patch)
  const keys = Object.keys(clean)
  if (keys.length === 0) return false
  const sets = keys.map((k) => `${k} = ?`).join(', ')
  const vals = keys.map((k) => (clean as Record<string, unknown>)[k])
  return d.prepare(`UPDATE assets SET ${sets} WHERE id = ? AND library_id = ?`).run(...vals, id, libraryId).changes > 0
}

export interface TrashAssetsResult {
  trashed: number
  failed: number
  fingerprints: string[]
  documentFingerprints: string[]
  trashedIds: number[]
}

/**
 * 批量移入库内回收站:一次查行、一个事务写库。返回仍存活的指纹供调用方清缓存;
 * 已经删除过的行按成功计,避免用户重试时把已完成的条目报成失败。
 */
export function trashAssets(
  d: Database,
  libraryId: number,
  ids: number[],
  deletedAt: string,
  onProgress?: (done: number, total: number) => void
): TrashAssetsResult {
  const unique = [...new Set(ids.filter((id) => Number.isInteger(id) && id > 0))]
  if (unique.length === 0) {
    return { trashed: 0, failed: 0, fingerprints: [], documentFingerprints: [], trashedIds: [] }
  }
  type Row = { id: number; fingerprint: string; type: string; deleted_at: string | null }
  const rows: Row[] = []
  for (let i = 0; i < unique.length; i += 500) {
    const chunk = unique.slice(i, i + 500)
    rows.push(...d
      .prepare(`SELECT id, fingerprint, type, deleted_at FROM assets WHERE library_id = ? AND id IN (${chunk.map(() => '?').join(',')})`)
      .all(libraryId, ...chunk) as Row[])
  }
  const byId = new Map(rows.map((row) => [row.id, row]))
  const update = d.prepare('UPDATE assets SET deleted_at = ? WHERE id = ? AND library_id = ? AND deleted_at IS NULL')
  let trashed = 0
  const fingerprints: string[] = []
  const documentFingerprints: string[] = []
  const trashedIds: number[] = []
  d.transaction(() => {
    for (let i = 0; i < unique.length; i += 256) {
      for (const id of unique.slice(i, i + 256)) {
        const row = byId.get(id)
        if (!row) continue
        if (row.deleted_at != null) {
          trashed++
          continue
        }
        if (update.run(deletedAt, id, libraryId).changes > 0) {
          trashed++
          trashedIds.push(id)
          if (row.fingerprint) fingerprints.push(row.fingerprint)
          if (row.fingerprint && row.type === 'document') documentFingerprints.push(row.fingerprint)
        }
      }
      try {
        onProgress?.(Math.min(i + 256, unique.length), unique.length)
      } catch { /* 进度发送失败不影响写库 */ }
    }
  })()
  return {
    trashed,
    failed: unique.length - trashed,
    fingerprints: [...new Set(fingerprints)],
    documentFingerprints: [...new Set(documentFingerprints)],
    trashedIds
  }
}

export function setAssetMissing(d: Database, libraryId: number, relPath: string, missing: boolean): boolean {
  const r = d
    .prepare('UPDATE assets SET missing = ? WHERE library_id = ? AND rel_path = ?')
    .run(missing ? 1 : 0, libraryId, relPath)
  return r.changes > 0
}

/** 启动对账确认文件已不在磁盘后，删除存活素材记录；回收站行不动。 */
export function deleteLiveAssetsByIds(d: Database, libraryId: number, ids: number[]): number {
  const unique = [...new Set(ids.filter((id) => Number.isInteger(id) && id > 0))]
  if (unique.length === 0) return 0
  const hasEagleFolders = d
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'eagle_asset_folders'")
    .get() != null
  return d.transaction(() => {
    let removed = 0
    for (let i = 0; i < unique.length; i += 500) {
      const chunk = unique.slice(i, i + 500)
      const placeholders = chunk.map(() => '?').join(',')
      const liveIds = (d.prepare(
        `SELECT id FROM assets WHERE library_id = ? AND deleted_at IS NULL AND id IN (${placeholders})`
      ).all(libraryId, ...chunk) as { id: number }[]).map((row) => row.id)
      if (liveIds.length === 0) continue
      const livePlaceholders = liveIds.map(() => '?').join(',')
      d.prepare(`DELETE FROM asset_tags WHERE asset_id IN (${livePlaceholders})`).run(...liveIds)
      if (hasEagleFolders) {
        d.prepare(`DELETE FROM eagle_asset_folders WHERE asset_id IN (${livePlaceholders})`).run(...liveIds)
      }
      removed += d.prepare(
        `DELETE FROM assets WHERE library_id = ? AND deleted_at IS NULL AND id IN (${placeholders})`
      ).run(libraryId, ...chunk).changes
    }
    return removed
  })()
}

/**
 * 有用户元数据的存活行:标签、评分、收藏、待审、备注、来源链接或 Eagle 归属。
 * 外部删除清理必须保留这些行,只标缺失,避免用户误删后从回收站还原时丢掉手工整理的信息。
 */
export function liveAssetsWithUserMetadata(d: Database, libraryId: number, ids: number[]): Set<number> {
  const unique = [...new Set(ids.filter((id) => Number.isInteger(id) && id > 0))]
  const found = new Set<number>()
  if (unique.length === 0) return found
  const hasEagleFolders = d
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'eagle_asset_folders'")
    .get() != null
  for (let i = 0; i < unique.length; i += 500) {
    const chunk = unique.slice(i, i + 500)
    const placeholders = chunk.map(() => '?').join(',')
    const rows = d.prepare(
      `SELECT id FROM assets
       WHERE library_id = ? AND deleted_at IS NULL AND id IN (${placeholders})
         AND (rating > 0 OR favorite = 1 OR review_flag = 1
              OR note <> '' OR (source_url IS NOT NULL AND source_url <> '')
              OR EXISTS(SELECT 1 FROM asset_tags t WHERE t.asset_id = assets.id)
              ${hasEagleFolders ? 'OR EXISTS(SELECT 1 FROM eagle_asset_folders f WHERE f.asset_id = assets.id)' : ''})`
    ).all(libraryId, ...chunk) as { id: number }[]
    for (const row of rows) found.add(row.id)
  }
  return found
}

export interface MovedAssetRow {
  id: number
  rel_path: string
  fingerprint: string
}

/** 提交已经成功移动到磁盘的素材子集;失败前成功移动的行不会留在旧路径。 */
export function applyMovedAssets(
  d: Database,
  libraryId: number,
  items: MovedAssetRow[],
  newRelPaths: ReadonlyMap<number, string>
): number {
  const update = d.prepare('UPDATE assets SET rel_path = ?, folder_path = NULL WHERE id = ? AND library_id = ?')
  return d.transaction(() => {
    let moved = 0
    for (const item of items) {
      const relPath = newRelPaths.get(item.id) ?? item.rel_path
      if (update.run(relPath, item.id, libraryId).changes > 0) moved++
    }
    return moved
  })()
}

export function renameAssetFolder(d: Database, libraryId: number, oldPath: string, newPath: string): void {
  d.transaction(() => {
    d.prepare(
      `UPDATE assets
       SET rel_path = CASE
         WHEN rel_path = ? THEN ?
         ELSE ? || substr(rel_path, length(?) + 1)
       END
       WHERE library_id = ? AND (rel_path = ? OR instr(rel_path, ?) = 1)`
    ).run(oldPath, newPath, newPath, oldPath, libraryId, oldPath, `${oldPath}/`)
    d.prepare(
      `UPDATE assets
       SET folder_path = CASE
         WHEN folder_path = ? THEN ?
         ELSE ? || substr(folder_path, length(?) + 1)
       END
       WHERE library_id = ? AND (folder_path = ? OR instr(folder_path, ?) = 1)`
    ).run(oldPath, newPath, newPath, oldPath, libraryId, oldPath, `${oldPath}/`)
  })()
}

export function listFolderOrders(d: Database, libraryId: number): Map<string, number> {
  const rows = d.prepare('SELECT path, position FROM folder_orders WHERE library_id = ?').all(libraryId) as { path: string; position: number }[]
  return new Map(rows.map((row) => [row.path, row.position]))
}

export function renameFolderOrders(d: Database, libraryId: number, oldPath: string, newPath: string): void {
  d.transaction(() => {
    // 物理目录已不存在的旧目标记录会与新路径触发 PRIMARY KEY 冲突;移动时以真实目录为准清掉它。
    d.prepare(
      'DELETE FROM folder_orders WHERE library_id = ? AND (path = ? OR instr(path, ?) = 1)'
    ).run(libraryId, newPath, `${newPath}/`)
    d.prepare(
      `UPDATE folder_orders
       SET path = CASE WHEN path = ? THEN ? ELSE ? || substr(path, length(?) + 1) END
       WHERE library_id = ? AND (path = ? OR instr(path, ?) = 1)`
    ).run(oldPath, newPath, newPath, oldPath, libraryId, oldPath, `${oldPath}/`)
  })()
}

/**
 * 文件夹改名/移动后,自定义图标与颜色跟着路径一起搬。
 * 目标路径不可能存在真实目录(磁盘侧已有同名检查),因此目标上的旧记录直接让位,
 * 与 renameFolderOrders 的冲突处理保持一致。
 */
export function renameFolderStyles(d: Database, libraryId: number, oldPath: string, newPath: string): void {
  d.transaction(() => {
    d.prepare(
      'DELETE FROM folder_styles WHERE library_id = ? AND (path = ? OR instr(path, ?) = 1)'
    ).run(libraryId, newPath, `${newPath}/`)
    d.prepare(
      `UPDATE folder_styles
       SET path = CASE WHEN path = ? THEN ? ELSE ? || substr(path, length(?) + 1) END
       WHERE library_id = ? AND (path = ? OR instr(path, ?) = 1)`
    ).run(oldPath, newPath, newPath, oldPath, libraryId, oldPath, `${oldPath}/`)
  })()
}

/** 删除目录清单里已经不存在(被搬走/删掉)的样式记录;返回清掉的条数。 */
export function pruneFolderStyles(d: Database, libraryId: number, keepPaths: readonly string[]): number {
  const keep = new Set(keepPaths)
  const rows = d.prepare('SELECT path FROM folder_styles WHERE library_id = ?').all(libraryId) as { path: string }[]
  const del = d.prepare('DELETE FROM folder_styles WHERE library_id = ? AND path = ?')
  return d.transaction(() => {
    let removed = 0
    for (const row of rows) if (!keep.has(row.path) && del.run(libraryId, row.path).changes > 0) removed++
    return removed
  })()
}

export interface FolderTreeDeleteResult {
  assets: number
  fingerprints: string[]
}

/** 删除目录树对应的资产与排序记录;磁盘目录必须先成功移入回收站。 */
export function deleteFolderTree(d: Database, libraryId: number, folderPath: string): FolderTreeDeleteResult {
  if (!folderPath) return { assets: 0, fingerprints: [] }
  const prefix = `${folderPath}/`
  return d.transaction(() => {
    const rows = d
      .prepare('SELECT fingerprint FROM assets WHERE library_id = ? AND instr(rel_path, ?) = 1')
      .all(libraryId, prefix) as { fingerprint: string }[]
    const removed = d
      .prepare('DELETE FROM assets WHERE library_id = ? AND instr(rel_path, ?) = 1')
      .run(libraryId, prefix).changes
    d.prepare(
      'DELETE FROM folder_orders WHERE library_id = ? AND (path = ? OR instr(path, ?) = 1)'
    ).run(libraryId, folderPath, prefix)
    d.prepare(
      'DELETE FROM folder_styles WHERE library_id = ? AND (path = ? OR instr(path, ?) = 1)'
    ).run(libraryId, folderPath, prefix)
    return {
      assets: removed,
      fingerprints: [...new Set(rows.map((row) => row.fingerprint).filter(Boolean))]
    }
  })()
}

/** 软删除的文件夹条目:path 用于恢复，deletedAt 用于回收站的「已删除的文件夹」列表。 */
export interface DeletedFolderEntry {
  path: string
  /** SQLite datetime('now') 的 UTC 文本（`YYYY-MM-DD HH:MM:SS`），渲染层按 UTC 解析 */
  deletedAt: string
}

/** 导航栏删除的文件夹只做软删除:磁盘目录和素材行原地保留，撤销时无需搬文件。 */
export function listDeletedFoldersDetailed(d: Database, libraryId: number): DeletedFolderEntry[] {
  return (d
    .prepare('SELECT path, deleted_at FROM deleted_folders WHERE library_id = ? ORDER BY path')
    .all(libraryId) as { path: string; deleted_at: string }[]).map((row) => ({
      path: row.path,
      deletedAt: row.deleted_at
    }))
}

/** 只要路径的调用点走这里，避免再写一份 SELECT（回收站列表用 detailed 版本）。 */
export function listDeletedFolders(d: Database, libraryId: number): string[] {
  return listDeletedFoldersDetailed(d, libraryId).map((entry) => entry.path)
}

/**
 * 路径被哪些祖先墓碑隐藏。恢复只摘自身墓碑，父级墓碑仍在时 `folderChainFor`
 * 仍返回空——调用方必须把这一点告诉用户，不能静默恢复一个看不见的目录。
 */
export function deletedAncestorsOf(path: string, deletedFolders: readonly string[]): string[] {
  const hidden = new Set(deletedFolders)
  const parts = path.split('/').filter(Boolean)
  const ancestors: string[] = []
  for (let i = 1; i < parts.length; i++) {
    const ancestor = parts.slice(0, i).join('/')
    if (hidden.has(ancestor)) ancestors.push(ancestor)
  }
  return ancestors
}

export function isPathInDeletedFolder(path: string, deletedFolders: readonly string[]): boolean {
  return deletedFolders.some((folder) => path === folder || path.startsWith(`${folder}/`))
}

export function markFolderDeleted(d: Database, libraryId: number, folderPath: string): void {
  d.prepare('INSERT OR IGNORE INTO deleted_folders(library_id, path) VALUES (?, ?)').run(libraryId, folderPath)
}

export function markFoldersDeleted(d: Database, libraryId: number, folderPaths: readonly string[]): void {
  const insert = d.prepare('INSERT OR IGNORE INTO deleted_folders(library_id, path) VALUES (?, ?)')
  d.transaction(() => {
    for (const folderPath of folderPaths) insert.run(libraryId, folderPath)
  })()
}

/** 撤销删除:只摘掉该路径的墓碑，子文件夹自己独立的墓碑保留。 */
export function restoreFolderDeleted(d: Database, libraryId: number, folderPath: string): boolean {
  return d.prepare('DELETE FROM deleted_folders WHERE library_id = ? AND path = ?').run(libraryId, folderPath).changes > 0
}

export interface FolderRestoreResult {
  restored: number
  /** 为了让目标重新可见而一并摘掉的上级墓碑（按路径排序） */
  ancestors: string[]
}

/**
 * 恢复文件夹并保证它真的可见。只摘目标路径自己的墓碑——子目录当初若单独删过，
 * 它自己的墓碑保留，恢复父级不会顺手把子目录放出来。
 *
 * 但 `folderChainFor` 遇到任一祖先墓碑就整段返回空：父级仍被隐藏时，只摘子目录
 * 墓碑等于恢复了一个看不见的目录。这里连同被删的祖先一起摘掉，并把祖先路径
 * 返回给界面，让用户知道「上级文件夹也被一起恢复了」，而不是静默。
 */
export function restoreFoldersVisible(
  d: Database,
  libraryId: number,
  folderPaths: readonly string[]
): FolderRestoreResult {
  const remove = d.prepare('DELETE FROM deleted_folders WHERE library_id = ? AND path = ?')
  return d.transaction(() => {
    let restored = 0
    const ancestors = new Set<string>()
    for (const folderPath of folderPaths) {
      if (remove.run(libraryId, folderPath).changes > 0) restored++
      for (const ancestor of deletedAncestorsOf(folderPath, listDeletedFolders(d, libraryId))) {
        if (remove.run(libraryId, ancestor).changes > 0) ancestors.add(ancestor)
      }
    }
    return { restored, ancestors: [...ancestors].sort() }
  })()
}

/** 重新创建同名文件夹时清掉旧墓碑，避免新目录一创建就被隐藏。 */
export function clearFolderTombstones(d: Database, libraryId: number, folderPath: string): void {
  d.prepare('DELETE FROM deleted_folders WHERE library_id = ? AND (path = ? OR instr(path, ?) = 1)')
    .run(libraryId, folderPath, `${folderPath}/`)
}

/** 文件夹改名/移动时把墓碑路径一起搬走，隐藏状态跟着目录走。 */
export function renameDeletedFolders(d: Database, libraryId: number, from: string, to: string): void {
  if (from === to) return
  const rows = listDeletedFolders(d, libraryId)
  const moved = rows.filter((path) => path === from || path.startsWith(`${from}/`))
  if (moved.length === 0) return
  d.transaction(() => {
    d.prepare('DELETE FROM deleted_folders WHERE library_id = ? AND (path = ? OR instr(path, ?) = 1)')
      .run(libraryId, from, `${from}/`)
    const insert = d.prepare('INSERT OR IGNORE INTO deleted_folders(library_id, path) VALUES (?, ?)')
    for (const path of moved) insert.run(libraryId, `${to}${path.slice(from.length)}`)
  })()
}

/**
 * 素材的目录链。子树被软删除后整段返回空，素材在界面里就是「未分类」；
 * 物理 rel_path 不变，文件仍可正常读取。
 */
export function folderChainFor(relPath: string, deletedFolders: readonly string[]): string[] {
  const hidden = new Set(deletedFolders)
  const parts = relPath.split('/').filter(Boolean).slice(0, -1)
  const chain: string[] = []
  for (let i = 0; i < parts.length; i++) {
    const path = parts.slice(0, i + 1).join('/')
    if (hidden.has(path)) return []
    chain.push(path)
  }
  return chain
}

export function replaceFolderOrders(d: Database, libraryId: number, paths: readonly string[]): void {
  const clear = d.prepare('DELETE FROM folder_orders WHERE library_id = ?')
  const insert = d.prepare('INSERT INTO folder_orders(library_id, path, position) VALUES (?, ?, ?)')
  d.transaction(() => {
    clear.run(libraryId)
    paths.forEach((path, position) => insert.run(libraryId, path, position))
  })()
}

export function addTag(d: Database, libraryId: number, assetId: number, name: string): boolean {
  const trimmed = name.trim()
  if (!trimmed) return false
  const color = TAG_COLORS[Math.abs(hashStr(trimmed)) % TAG_COLORS.length]
  return d.transaction(() => {
    if (!d.prepare('SELECT 1 FROM assets WHERE library_id = ? AND id = ?').get(libraryId, assetId)) return false
    let tag = d.prepare('SELECT id FROM tags WHERE name = ?').get(trimmed) as { id: number } | undefined
    if (!tag) tag = { id: Number(d.prepare('INSERT INTO tags(name, color) VALUES (?, ?)').run(trimmed, color).lastInsertRowid) }
    d.prepare('INSERT OR IGNORE INTO asset_tags(asset_id, tag_id) VALUES (?, ?)').run(assetId, tag.id)
    return true
  })()
}

export function removeTag(d: Database, libraryId: number, assetId: number, name: string): boolean {
  if (!d.prepare('SELECT 1 FROM assets WHERE library_id = ? AND id = ?').get(libraryId, assetId)) return false
  d.prepare('DELETE FROM asset_tags WHERE asset_id = ? AND tag_id = (SELECT id FROM tags WHERE name = ?)').run(assetId, name)
  return true
}

export function clearTags(d: Database, libraryId: number, assetId: number): boolean {
  if (!d.prepare('SELECT 1 FROM assets WHERE library_id = ? AND id = ?').get(libraryId, assetId)) return false
  d.prepare('DELETE FROM asset_tags WHERE asset_id = ?').run(assetId)
  return true
}

export interface FolderStyle {
  path: string
  icon: string
  color: string
}

/** 文件夹自定义图标/颜色;未设置过的文件夹不在返回集里。 */
export function listFolderStyles(d: Database, libraryId: number): FolderStyle[] {
  return d.prepare('SELECT path, icon, color FROM folder_styles WHERE library_id = ? ORDER BY path')
    .all(libraryId) as FolderStyle[]
}

/**
 * 批量写入。icon/color 传 null 表示清除该字段;两字段都空时删除整行(恢复默认)。
 * 调用方(ipc/assets.ts 的 folders:setStyles)必须只传文件夹清单内的路径,避免旧路径落库。
 */
export function setFolderStyles(
  d: Database,
  libraryId: number,
  paths: string[],
  patch: { icon?: string | null; color?: string | null }
): boolean {
  if (!Array.isArray(paths) || paths.length === 0) return false
  const select = d.prepare('SELECT icon, color FROM folder_styles WHERE library_id = ? AND path = ?')
  const del = d.prepare('DELETE FROM folder_styles WHERE library_id = ? AND path = ?')
  const put = d.prepare(`INSERT INTO folder_styles(library_id, path, icon, color) VALUES (?, ?, ?, ?)
    ON CONFLICT(library_id, path) DO UPDATE SET icon = excluded.icon, color = excluded.color`)
  d.transaction(() => {
    for (const path of paths) {
      if (typeof path !== 'string' || !path) continue
      const current = select.get(libraryId, path) as { icon: string; color: string } | undefined
      const icon = patch.icon === undefined ? current?.icon ?? '' : patch.icon ?? ''
      const color = patch.color === undefined ? current?.color ?? '' : patch.color ?? ''
      if (!icon && !color) del.run(libraryId, path)
      else put.run(libraryId, path, icon, color)
    }
  })()
  return true
}
export interface ScanEntry {
  relPath: string
  name: string
  type: AssetKind
  format: string
  sizeBytes: number
  mtimeMs: number
  fingerprint: string
  width?: number
  height?: number
  duration?: number
  codec?: string
  fps?: number
  pageCount?: number
  sheetCount?: number
  slideCount?: number
  textEncoding?: string
  faceCount?: number
  vertices?: number
}

export interface ScanUpsertResult {
  assetId: number
  action: 'added' | 'changed' | 'unchanged' | 'relocated'
  relPath: string
  previousRelPath?: string
}

export function upsertScanned(d: Database, libraryId: number, entries: ScanEntry[]): ScanUpsertResult[] {
  const purged = new Set(
    (d.prepare('SELECT rel_path FROM purged_paths WHERE library_id = ?').all(libraryId) as { rel_path: string }[])
      .map((row) => row.rel_path.toLowerCase())
  )
  const existing = d.prepare(
    'SELECT id, size_bytes, mtime_ms, fingerprint, missing FROM assets WHERE library_id = ? AND rel_path = ?'
  )
  const insert = d.prepare(
    `INSERT INTO assets(library_id, rel_path, name, type, format, width, height, duration, codec, fps, face_count, vertices,
       page_count, sheet_count, slide_count, text_encoding, size_bytes, mtime_ms, fingerprint, imported_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
  const updateScanned = d.prepare(
    `UPDATE assets
     SET name = ?, type = ?, format = ?, width = ?, height = ?, duration = ?, codec = ?, fps = ?, face_count = ?, vertices = ?,
         page_count = ?, sheet_count = ?, slide_count = ?, text_encoding = ?,
         size_bytes = ?, mtime_ms = ?, fingerprint = ?, missing = 0
     WHERE id = ?`
  )
  // S2-6:完整 ISO 毫秒精度——同分钟多次变更可区分,与文件 mtime(毫秒)比较不错位;展示层自行截断
  const now = new Date().toISOString()
  const results: ScanUpsertResult[] = []
  const writeScanned = (entry: ScanEntry, assetId: number): void => {
    updateScanned.run(
      entry.name,
      entry.type,
      entry.format,
      entry.width ?? null,
      entry.height ?? null,
      entry.duration ?? null,
      entry.codec ?? null,
      entry.fps ?? null,
      entry.faceCount ?? null,
      entry.vertices ?? null,
      entry.pageCount ?? null,
      entry.sheetCount ?? null,
      entry.slideCount ?? null,
      entry.textEncoding ?? null,
      entry.sizeBytes,
      entry.mtimeMs,
      entry.fingerprint,
      assetId
    )
  }
  d.transaction(() => {
    for (const e of entries) {
      const relPath = e.relPath
      if (purged.has(relPath.toLowerCase())) continue
      const row = existing.get(libraryId, relPath) as
        | { id: number; size_bytes: number; mtime_ms: number; fingerprint: string; missing: number }
        | undefined
      if (row) {
        /* 缺失行必须借这次扫描回到 live:文件回来后 size/mtime/指纹都没变,按 unchanged 跳过 UPDATE
           会让 missing 永远清不掉(侧栏一直 0 件,打不开也搬不走) */
        const action =
          !row.missing && row.size_bytes === e.sizeBytes && row.mtime_ms === e.mtimeMs && row.fingerprint === e.fingerprint
            ? 'unchanged'
            : 'changed'
        // S2-4:unchanged 跳过 UPDATE——避免对账写入放大,且 updated_at/排序语义不被无变化写入污染
        if (action === 'changed') writeScanned(e, row.id)
        results.push({ assetId: row.id, action, relPath })
      } else {
        const info = insert.run(
          libraryId,
          relPath,
          e.name,
          e.type,
          e.format,
          e.width ?? null,
          e.height ?? null,
          e.duration ?? null,
          e.codec ?? null,
          e.fps ?? null,
          e.faceCount ?? null,
          e.vertices ?? null,
          e.pageCount ?? null,
          e.sheetCount ?? null,
          e.slideCount ?? null,
          e.textEncoding ?? null,
          e.sizeBytes,
          e.mtimeMs,
          e.fingerprint,
          now
        )
        results.push({ assetId: Number(info.lastInsertRowid), action: 'added', relPath })
      }
    }
  })()
  return results
}

/** 记录被彻底清除的相对路径;扫描/监听/导入都经 upsertScanned 统一跳过,磁盘原文件不动。 */
export function addPurgedPaths(d: Database, libraryId: number, relPaths: readonly string[]): void {
  const insert = d.prepare('INSERT OR IGNORE INTO purged_paths(library_id, rel_path) VALUES (?, ?)')
  const now = new Date().toISOString()
  const stamp = d.prepare('UPDATE purged_paths SET purged_at = ? WHERE library_id = ? AND rel_path = ?')
  d.transaction(() => {
    for (const relPath of new Set(relPaths)) {
      if (insert.run(libraryId, relPath).changes === 0) stamp.run(now, libraryId, relPath)
    }
  })()
}

/** 用户明确导入/创建了某个路径时，允许它重新进入索引。 */
export function clearPurgedPaths(d: Database, libraryId: number, relPaths: readonly string[]): void {
  const unique = [...new Set(relPaths.filter(Boolean))]
  if (unique.length === 0) return
  const remove = d.prepare('DELETE FROM purged_paths WHERE library_id = ? AND lower(rel_path) = lower(?)')
  d.transaction(() => {
    for (const relPath of unique) remove.run(libraryId, relPath)
  })()
}

/* ---- 标签页持久化 ---- */

export function getOpenTabs(d: Database): { libraryId: number; position: number }[] {
  const rows = d.prepare('SELECT library_id, position FROM open_tabs ORDER BY position').all() as {
    library_id: number
    position: number
  }[]
  return rows.map((r) => ({ libraryId: r.library_id, position: r.position }))
}

export function saveOpenTabs(d: Database, libraryIds: number[]): void {
  d.transaction(() => {
    d.prepare('DELETE FROM open_tabs').run()
    const ins = d.prepare('INSERT INTO open_tabs(library_id, position) VALUES (?, ?)')
    libraryIds.forEach((id, i) => ins.run(id, i))
  })()
}

/**
 * app_state 预注册键白名单(S1-9):渲染层经 state:get/set 只能碰这些键,
 * 每键带值校验器;主进程自用键(windowBounds/preferences)也在册,
 * 但渲染层没有写它们的场景——写错值在下次读取时按坏值回退默认。
 * 新增持久化状态时先在此登记,再在渲染层使用。
 */
export const APP_STATE_KEYS: Readonly<Record<string, (value: string) => boolean>> = {
  uiPrefs: (v) => v.length <= 64 * 1024,
  preferences: (v) => v.length <= 64 * 1024,
  modelSettings: (v) => v.length <= 256 * 1024,
  localModels: (v) => v.length <= 16 * 1024,
  windowBounds: (v) => v.length <= 4096,
  activeTabLibrary: (v) => v === '' || /^\d+$/.test(v),
  viewerExposure: (v) => { const n = Number(v); return Number.isFinite(n) && n >= 0 && n <= 10 },
  'dedup-rule': (v) => v === 'strict' || v === 'balanced' || v === 'loose',
  'dedup-view': (v) => v === 'grid' || v === 'list',
  'dedup-card-width': (v) => {
    const n = Number(v)
    return Number.isInteger(n) && n >= 150 && n <= 320
  }
}

/** 主进程自用键（凭据密文/模型目录）：保留校验器供主进程写入，但渲染层不能经 state:* 读写。 */
export const INTERNAL_APP_STATE_KEYS: ReadonlySet<string> = new Set(['modelSettings', 'localModels'])

export function getAppState(d: Database, key: string): string | null {
  const r = d.prepare('SELECT value FROM app_state WHERE key = ?').get(key) as { value: string } | undefined
  return r?.value ?? null
}

export function setAppState(d: Database, key: string, value: string): void {
  const validate = APP_STATE_KEYS[key]
  if (!validate) throw new Error(`unknown app_state key: ${key}`)
  if (!validate(value)) throw new Error(`invalid app_state value for key: ${key}`)
  d.prepare('INSERT INTO app_state(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value)
}

function hashStr(s: string): number {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0
  return h
}
