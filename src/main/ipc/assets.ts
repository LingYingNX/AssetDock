import { ipcMain, dialog, clipboard, shell } from 'electron'
import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { getDb } from '../services/db'
import {
  addTag, removeTag, clearTags, applyMovedAssets, renameAssetFolder, renameFolderOrders, renameFolderStyles,
  pruneFolderStyles,
  listFolderOrders, replaceFolderOrders, listFolderStyles, setFolderStyles, listAssetPage, updateAsset, getLibrary, sanitizeAssetPatch, assetById,
  upsertScanned, addPurgedPaths, clearPurgedPaths, getAppState, trashAssets, type AssetPatch,
  listDeletedFolders, listDeletedFoldersDetailed, isPathInDeletedFolder, markFoldersDeleted,
  restoreFoldersVisible, clearFolderTombstones,
  renameDeletedFolders, folderChainFor
} from '../services/store'
import { ensureLibraryStorage, hasLibDb } from '../services/libraryDb'
import {
  assertLibraryFolder, createLibraryFolder, exportLibraryAsset, insertCreatedFolderPath,
  listLibraryFolders, moveLibraryAsset, moveLibraryFolder, orderLibraryFolders, renameLibraryAsset,
  renameLibraryFolder, resolveLibraryFolder, removeEmptyFolderChain, removeFileFreeLibraryFolder
} from '../services/folders'
import { ensureThumb, removeThumbsIfUnused, retargetThumb } from '../services/thumbs'
import { readShellAsset, readTextAsset, renameShellAlongside, writeShellAsset, writeTextAsset } from '../services/textAssets'
import { copyFilesToClipboard } from '../services/clipboardFiles'
import { copyEagleLibraryAssets, scanEagleLibrary, type EagleScan } from '../services/eagle'
import { assetsByIds } from '../services/store'
import { send } from '../events'
import { absPathFor, libRootOf, releaseScope, scopeFor, win, type Scope } from './context'
import { queueThumbWarmup } from './thumbs'
import { attachRootWatcher, watchManager, withoutRootWatcher } from './watch'
import { formatSpec, needsVideoTranscode } from '../../shared/formats'
import { realPathWithinRoot, removeFilesWithinRoot } from '../services/libResolve'
import { collectOrphanTranscodes, ensureTranscodedVideo } from '../services/transcode'
import { ensureBlendPreview } from '../services/externalPreview'
import { collectOrphanImagePreviews, ensureImagePreview } from '../services/imagePreview'
import { configuredToolPath, probeTool, type ExternalToolKey } from '../services/externalTools'
import { collectOrphanAiPreviews, countPdfPages } from '../services/aiPreview'
import { playerWrapperUrl } from '../services/htmlPlayer'
import { importDroppedFiles } from '../services/fileImport'
import { collectOrphanDocumentPreviews, ensureDocumentPreview, removeDocumentPreviewIfUnused } from '../services/documentPreview'
import { transferAssets, transferFolderTree } from '../services/assetTransfer'
import { cacheFolderList, cachedFolderList, invalidateFolderList } from './folderListCache'
import { runtimeLog, errorCode } from '../services/runtimeLog'
import { buildSvgFontSheet, parseSvgFont } from '../services/svgFont'
import { inferImageTags } from '../services/imageTagging'
import type { AssetListPage } from '../../shared/types'

function folderParent(path: string): string {
  const index = path.lastIndexOf('/')
  return index < 0 ? '' : path.slice(0, index)
}

function compactAssetRow(row: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null))
}

/**
 * 素材被搬走之后源目录可能就空了:摘掉空目录,并让两侧目录树重新读盘。
 *
 * 不摘的话侧栏会留一个 0 件的空文件夹,素材早就不在库里,点进去什么都没有;
 * 只在真的摘掉了目录时才重排顺序/失效缓存,没搬空就不动用户排好的目录顺序。
 */
async function pruneEmptiedFolders(s: Scope, libraryId: number, relPaths: readonly string[]): Promise<number> {
  let removed = 0
  const folders = [...new Set(relPaths.map(folderParent).filter(Boolean))]
  for (let i = 0; i < folders.length; i += 16) {
    const batch = await Promise.all(folders.slice(i, i + 16).map((folder) =>
      removeEmptyFolderChain(s.libPath, folder).catch(() => 0)
    ))
    for (const count of batch) removed += count
  }
  if (removed > 0) {
    replaceFolderOrders(
      s.db,
      libraryId,
      orderLibraryFolders(await listLibraryFolders(s.libPath), listFolderOrders(s.db, libraryId))
    )
    invalidateFolderList(libraryId)
  }
  return removed
}

interface TrashRow {
  id: number
  fingerprint: string
  rel_path: string
  type: string
}

const PURGE_PROGRESS_STEP = 64
const PURGE_PROGRESS_INTERVAL_MS = 150

function purgeProgressReporter(libraryId: number, total: number, label: string): (done: number) => void {
  let last = -1
  let lastAt = 0
  return (done) => {
    const now = Date.now()
    if (done !== 0 && done !== total && done - last < PURGE_PROGRESS_STEP && now - lastAt < PURGE_PROGRESS_INTERVAL_MS) return
    last = done
    lastAt = now
    send('assets:purge-progress', { libraryId, done, total, label })
  }
}

/**
 * 彻底删除回收站记录:先删磁盘原文件,删不掉的保留记录供重试。
 * 若先清库再删文件,删文件失败就会留下扫描可见、界面却看不到的孤儿文件。
 */
async function purgeTrashRows(
  s: Scope,
  libraryId: number,
  rows: TrashRow[],
  label: string
): Promise<{ ok: boolean; purged: number; failed: number }> {
  const startedAt = Date.now()
  /* 文件删除与缓存清理各占一半,否则清理阶段进度条停在 100% 像卡死 */
  const totalWork = rows.length * 2
  const report = purgeProgressReporter(libraryId, totalWork, label)
  report(0)
  const removed = await removeFilesWithinRoot(
    s.libPath,
    rows.map((row) => absPathFor(s, row.rel_path)),
    (done) => report(done)
  )
  const deleted = rows.filter((_row, index) => removed[index])
  report(rows.length)
  const CHUNK = 500
  const purged = s.db.transaction(() => {
    let count = 0
    for (let i = 0; i < deleted.length; i += CHUNK) {
      const ids = deleted.slice(i, i + CHUNK).map((row) => row.id)
      const placeholders = ids.map(() => '?').join(',')
      count += s.db
        .prepare(`DELETE FROM assets WHERE library_id = ? AND deleted_at IS NOT NULL AND id IN (${placeholders})`)
        .run(libraryId, ...ids).changes
    }
    return count
  })()
  addPurgedPaths(s.db, libraryId, deleted.map((row) => row.rel_path))
  await removeThumbsIfUnused(s.libPath, s.db, libraryId, deleted.map((row) => row.fingerprint))
  if (deleted.length > 0) {
    /* 派生缓存按指纹目录存放:删完行后只按 live 集合清孤儿,不再为每条文档单独查一次库 */
    const live = new Set(
      (s.db.prepare('SELECT DISTINCT fingerprint FROM assets WHERE library_id = ? AND deleted_at IS NULL')
        .all(libraryId) as { fingerprint: string }[]).map((row) => row.fingerprint)
    )
    await Promise.all([
      collectOrphanDocumentPreviews(s.libPath, live),
      collectOrphanAiPreviews(s.libPath, live),
      collectOrphanImagePreviews(s.libPath, live),
      collectOrphanTranscodes(s.libPath, live)
    ]).catch(() => undefined)
    await pruneEmptiedFolders(s, libraryId, deleted.map((row) => row.rel_path))
  }
  if (totalWork > 0) send('assets:purge-progress', { libraryId, done: totalWork, total: totalWork, label })
  const failed = rows.length - deleted.length
  runtimeLog('assets-purge-done', { libraryId, rows: rows.length, purged, failed, ms: Date.now() - startedAt })
  return { ok: failed === 0, purged, failed }
}

/**
 * 跨库传输的进度外报(源库归属)。
 *
 * 几千件素材逐条 send 会把通道打满,所以按件数节流;但 0% 与 100% 一定发,
 * 进度条要有起点和收尾。渲染层只在操作进行中显示,结束后由操作方清空。
 */
const TRANSFER_PROGRESS_STEP = 25
const TRANSFER_PROGRESS_INTERVAL_MS = 1000

function transferProgressReporter(libraryId: number): (done: number, total: number) => void {
  let lastSent = 0
  let lastSentAt = 0
  return (done, total) => {
    const now = Date.now()
    if (done !== 0 && done !== total && done - lastSent < TRANSFER_PROGRESS_STEP && now - lastSentAt < TRANSFER_PROGRESS_INTERVAL_MS) return
    lastSent = done
    lastSentAt = now
    send('transfer:progress', { libraryId, done, total })
  }
}

function moveFolderBlock(paths: readonly string[], source: string, target: string, placement: 'before' | 'after' | 'inside'): string[] {
  const block = paths.filter((path) => path === source || path.startsWith(`${source}/`))
  const rest = paths.filter((path) => !block.includes(path))
  if (target === '' && placement === 'inside') return [...rest, ...block]
  const targetIndex = rest.indexOf(target)
  if (targetIndex < 0) return paths.slice()
  if (placement === 'before') return [...rest.slice(0, targetIndex), ...block, ...rest.slice(targetIndex)]
  let after = targetIndex + 1
  while (after < rest.length && rest[after].startsWith(`${target}/`)) after++
  return [...rest.slice(0, after), ...block, ...rest.slice(after)]
}

/** 资产/文件夹/Eagle 域 handler(S1-1 拆分) */
export function registerAssetsIpc(): void {
  ipcMain.handle('folders:list', async (_e, libraryId: number) => {
    const s = scopeFor(libraryId)
    if (!s) return { error: '素材库不存在' }
    try {
      const cached = cachedFolderList(libraryId)
      if (cached) return { paths: cached }
      const physical = await listLibraryFolders(s.libPath)
      const hidden = listDeletedFolders(s.db, libraryId)
      const paths = orderLibraryFolders(physical, listFolderOrders(s.db, libraryId))
        .filter((path) => !isPathInDeletedFolder(path, hidden))
      cacheFolderList(libraryId, paths)
      return { paths }
    } catch {
      return { error: '无法读取素材库文件夹' }
    } finally {
      releaseScope(s)
    }
  })

  ipcMain.handle('folders:styles', async (_e, libraryId: number) => {
    const s = scopeFor(libraryId)
    if (!s) return { error: '素材库不存在' }
    try {
      return { styles: listFolderStyles(s.db, libraryId) }
    } finally {
      releaseScope(s)
    }
  })

  ipcMain.handle('folders:setStyles', async (
    _e,
    libraryId: number,
    paths: string[],
    patch: { icon?: string | null; color?: string | null }
  ) => {
    const s = scopeFor(libraryId)
    if (!s) return { error: '素材库不存在' }
    const icon = patch?.icon === undefined ? undefined : patch.icon
    const color = patch?.color === undefined ? undefined : patch.color
    // 只接受内置图标键与十六进制色;null 表示清除
    if (icon !== undefined && icon !== null && !/^[a-z-]{1,24}$/.test(icon)) return { error: '图标无效' }
    if (color !== undefined && color !== null && !/^#[0-9a-f]{6}$/i.test(color)) return { error: '颜色无效' }
    try {
      const requested = Array.isArray(paths) ? paths.filter((p): p is string => typeof p === 'string' && p !== '') : []
      // 只接受当前真实存在的目录:过期路径(切库残留、刚被删掉的目录)不许写进库
      const hidden = listDeletedFolders(s.db, libraryId)
      const known = (cachedFolderList(libraryId) ?? await listLibraryFolders(s.libPath))
        .filter((path) => !isPathInDeletedFolder(path, hidden))
      if (!cachedFolderList(libraryId)) cacheFolderList(libraryId, known)
      const ok = setFolderStyles(s.db, libraryId, requested.filter((path) => known.includes(path)), { icon, color })
      return ok ? { ok: true } : { error: '没有可设置的文件夹' }
    } finally {
      releaseScope(s)
    }
  })

  ipcMain.handle('folders:create', async (_e, libraryId: number, parentPath = '') => {
    const root = libRootOf(libraryId)
    const s = scopeFor(libraryId)
    if (!root || !s) return { error: '素材库不存在' }
    if (typeof parentPath !== 'string') return { error: '父文件夹无效' }
    try {
      const path = await withoutRootWatcher(libraryId, root, () => createLibraryFolder(root, parentPath))
      clearFolderTombstones(s.db, libraryId, path)
      const ordered = insertCreatedFolderPath(
        orderLibraryFolders(await listLibraryFolders(root), listFolderOrders(s.db, libraryId)),
        path,
        parentPath
      )
      replaceFolderOrders(s.db, libraryId, ordered)
      const hidden = listDeletedFolders(s.db, libraryId)
      cacheFolderList(libraryId, ordered.filter((item) => !isPathInDeletedFolder(item, hidden)))
      send('assets:changed', { libraryId })
      return { path }
    } catch (error) {
      return { error: error instanceof Error ? error.message : '新建文件夹失败' }
    } finally {
      releaseScope(s)
    }
  })

  ipcMain.handle('folders:open', async (_e, libraryId: number, relPath: string) => {
    const root = libRootOf(libraryId)
    const s = scopeFor(libraryId)
    if (!root || !s) return { error: '素材库不存在' }
    try {
      const physical = await listLibraryFolders(root)
      if (!physical.includes(relPath)) return { error: '只能打开资源库中的本地文件夹' }
      const real = await resolveLibraryFolder(root, relPath)
      const fallback = await shell.openPath(real)
      return fallback ? { error: fallback } : { ok: true }
    } catch (error) {
      return { error: error instanceof Error ? error.message : '无法打开源目录' }
    } finally {
      releaseScope(s)
    }
  })

  ipcMain.handle('folders:trash', async (_e, libraryId: number, relPath: string | string[]) => {
    const root = libRootOf(libraryId)
    const s = scopeFor(libraryId)
    if (!root || !s) return { error: '素材库不存在' }
    try {
      const paths = [...new Set((Array.isArray(relPath) ? relPath : [relPath]).filter((path) => typeof path === 'string' && path))]
      if (paths.length === 0) return { error: '没有可删除的文件夹' }
      const physical = await listLibraryFolders(root)
      if (paths.some((path) => !physical.includes(path))) return { error: '只能删除资源库中的本地文件夹' }
      /* 磁盘上 0 文件、无素材行、且没有已删除子目录的文件夹永久删除,不写回收站墓碑 */
      const countStmt = s.db.prepare('SELECT COUNT(*) AS count FROM assets WHERE library_id = ? AND deleted_at IS NULL AND instr(rel_path, ?) = 1')
      const tombstones = listDeletedFolders(s.db, libraryId)
      const permanentPaths: string[] = []
      const trashedPaths: string[] = []
      for (const path of paths) {
        const hiddenInside = tombstones.some((folder) => folder === path || folder.startsWith(`${path}/`))
        const count = (countStmt.get(libraryId, `${path}/`) as { count: number }).count
        if (!hiddenInside && count === 0 && await removeFileFreeLibraryFolder(root, path)) permanentPaths.push(path)
        else trashedPaths.push(path)
      }
      const prefixes = trashedPaths.map((path) => `${path}/`)
      const affectedAssets = prefixes.length === 0 ? 0 : (s.db
        .prepare(`SELECT COUNT(*) AS count FROM assets WHERE library_id = ? AND deleted_at IS NULL AND (${prefixes.map(() => 'instr(rel_path, ?) = 1').join(' OR ')})`)
        .get(libraryId, ...prefixes) as { count: number }).count
      if (trashedPaths.length > 0) markFoldersDeleted(s.db, libraryId, trashedPaths)
      if (permanentPaths.length > 0) {
        const remaining = await listLibraryFolders(root)
        pruneFolderStyles(s.db, libraryId, remaining)
        replaceFolderOrders(s.db, libraryId, orderLibraryFolders(remaining, listFolderOrders(s.db, libraryId)))
      }
      invalidateFolderList(libraryId)
      return { ok: true, affectedAssets, paths: trashedPaths, permanentPaths }
    } catch (error) {
      return { error: error instanceof Error ? error.message : '无法删除文件夹' }
    } finally {
      releaseScope(s)
    }
  })

  ipcMain.handle('folders:count', (_e, libraryId: number, relPath: string | string[]) => {
    const s = scopeFor(libraryId)
    if (!s) return { error: '素材库不存在' }
    try {
      const paths = [...new Set((Array.isArray(relPath) ? relPath : [relPath]).filter((path) => typeof path === 'string' && path))]
      if (paths.length === 0) return { count: 0 }
      const prefixes = paths.map((path) => `${path}/`)
      const count = (s.db
        .prepare(`SELECT COUNT(*) AS count FROM assets WHERE library_id = ? AND deleted_at IS NULL AND (${prefixes.map(() => 'instr(rel_path, ?) = 1').join(' OR ')})`)
        .get(libraryId, ...prefixes) as { count: number }).count
      return { count }
    } catch (error) {
      return { error: error instanceof Error ? error.message : '无法统计文件夹内容' }
    } finally {
      releaseScope(s)
    }
  })

  /* 回收站「已删除的文件夹」:返回 path + deleted_at，恢复入口在渲染层 */
  ipcMain.handle('folders:deleted', (_e, libraryId: number) => {
    const s = scopeFor(libraryId)
    if (!s) return { error: '素材库不存在' }
    try {
      return { folders: listDeletedFoldersDetailed(s.db, libraryId) }
    } catch {
      return { error: '无法读取已删除的文件夹' }
    } finally {
      releaseScope(s)
    }
  })

  ipcMain.handle('folders:restore', async (_e, libraryId: number, relPath: string | string[]) => {
    const s = scopeFor(libraryId)
    if (!s) return { error: '素材库不存在' }
    try {
      const paths = [...new Set((Array.isArray(relPath) ? relPath : [relPath]).filter((path) => typeof path === 'string' && path))]
      /* 只摘目标自身的墓碑；被隐藏的祖先一并摘掉并回传，否则目录树与素材目录链里
         这个目录仍然不可见（folderChainFor 遇到祖先墓碑就整段返回空） */
      const result = restoreFoldersVisible(s.db, libraryId, paths)
      if (result.restored === 0 && result.ancestors.length === 0) return { error: '没有可恢复的文件夹' }
      invalidateFolderList(libraryId)
      return { ok: true, restored: result.restored, ancestors: result.ancestors }
    } catch (error) {
      return { error: error instanceof Error ? error.message : '无法恢复文件夹' }
    } finally {
      releaseScope(s)
    }
  })

  ipcMain.handle('folders:rename', async (_e, libraryId: number, relPath: string, name: string) => {
    const root = libRootOf(libraryId)
    const s = scopeFor(libraryId)
    if (!root || !s) return { error: '素材库不存在' }
    let path: string | null = null
    try {
      path = await withoutRootWatcher(libraryId, root, () => renameLibraryFolder(root, relPath, name))
      renameAssetFolder(s.db, libraryId, relPath, path)
      renameFolderOrders(s.db, libraryId, relPath, path)
      renameFolderStyles(s.db, libraryId, relPath, path)
      renameDeletedFolders(s.db, libraryId, relPath, path)
      invalidateFolderList(libraryId)
      send('assets:changed', { libraryId })
      return { path }
    } catch (error) {
      if (path) {
        const oldName = relPath.split('/').pop()
        try {
          if (oldName) await renameLibraryFolder(root, path, oldName)
        } catch {
          return { error: '重命名后的数据库同步失败，且无法自动恢复目录名称' }
        }
      }
      return { error: error instanceof Error ? error.message : '重命名文件夹失败' }
    } finally {
      releaseScope(s)
    }
  })

  ipcMain.handle('folders:move', async (
    _e,
    libraryId: number,
    sourcePath: string,
    targetPath: string,
    placement: 'before' | 'after' | 'inside'
  ) => {
    const root = libRootOf(libraryId)
    const s = scopeFor(libraryId)
    if (!root || !s) return { error: '素材库不存在' }
    if (!['before', 'after', 'inside'].includes(placement) || typeof sourcePath !== 'string') return { error: '文件夹移动参数无效' }
    let path = sourcePath
    let beforeOrders: string[] = []
    let movedOnDisk = false
    let assetsRenamed = false
    let ordersRenamed = false
    let stylesRenamed = false
    try {
      const physical = await listLibraryFolders(root)
      if (!physical.includes(sourcePath)) return { error: '只能调整资源库中的本地文件夹' }
      const toRoot = targetPath === '' && placement === 'inside'
      if (!toRoot && !physical.includes(targetPath)) return { error: '目标文件夹不存在' }
      const destinationParent = toRoot ? '' : placement === 'inside' ? targetPath : folderParent(targetPath)
      if (destinationParent === sourcePath || destinationParent.startsWith(`${sourcePath}/`)) return { error: '不能移动到自身或子文件夹' }

      beforeOrders = orderLibraryFolders(physical, listFolderOrders(s.db, libraryId))
      if (folderParent(sourcePath) !== destinationParent) {
        path = await withoutRootWatcher(libraryId, root, () => moveLibraryFolder(root, sourcePath, destinationParent))
        movedOnDisk = path !== sourcePath
        renameAssetFolder(s.db, libraryId, sourcePath, path)
        assetsRenamed = true
        renameFolderOrders(s.db, libraryId, sourcePath, path)
        ordersRenamed = true
        renameFolderStyles(s.db, libraryId, sourcePath, path)
        stylesRenamed = true
        renameDeletedFolders(s.db, libraryId, sourcePath, path)
      }
      const ordered = moveFolderBlock(
        orderLibraryFolders(await listLibraryFolders(root), listFolderOrders(s.db, libraryId)),
        path,
        targetPath,
        placement
      )
      replaceFolderOrders(s.db, libraryId, ordered)
      const hidden = listDeletedFolders(s.db, libraryId)
      cacheFolderList(libraryId, ordered.filter((item) => !isPathInDeletedFolder(item, hidden)))
      // 缩略图按指纹命名,文件夹移动后文件继续有效,只需同步清单里的路径记录
      if (path !== sourcePath) {
        const moved = s.db.prepare('SELECT fingerprint, rel_path FROM assets WHERE library_id = ? AND rel_path LIKE ?').all(libraryId, sourcePath + '/%') as { fingerprint: string; rel_path: string }[]
        for (const row of moved) await retargetThumb(s.libPath, row.fingerprint, row.rel_path)
      }
      send('assets:changed', { libraryId })
      return { path }
    } catch (error) {
      // 物理目录已移动但后续数据库/缩略图同步失败时，尽量恢复磁盘与索引一致。
      invalidateFolderList(libraryId)
      try {
        if (movedOnDisk && path !== sourcePath) {
          await withoutRootWatcher(libraryId, root, () => moveLibraryFolder(root, path, sourcePath.includes('/') ? folderParent(sourcePath) : ''))
        }
        if (ordersRenamed) renameFolderOrders(s.db, libraryId, path, sourcePath)
        if (stylesRenamed) renameFolderStyles(s.db, libraryId, path, sourcePath)
        if (path && path !== sourcePath) renameDeletedFolders(s.db, libraryId, path, sourcePath)
        if (assetsRenamed) renameAssetFolder(s.db, libraryId, path, sourcePath)
        if (beforeOrders) replaceFolderOrders(s.db, libraryId, beforeOrders)
      } catch {
        return { error: '移动文件夹失败，且自动恢复不完整，请重新扫描素材库' }
      }
      return { error: error instanceof Error ? error.message : '移动文件夹失败' }
    } finally {
      releaseScope(s)
    }
  })

  /**
   * 文件夹跨库移动:整棵子树按原相对路径搬到目标库,搬空后摘掉源的空目录。
   *
   * 源/目标 id 分开传(与 assets:transfer 同规矩),两侧监听都要暂停 ——
   * 目标库里新出现的文件不能被 target 的 watcher 当成外部新增再扫一遍。
   * 结构映射与「只摘空目录」的策略都在 services/assetTransfer.ts 的 transferFolderTree 里。
   */
  ipcMain.handle('folders:transfer', async (
    _e,
    sourceLibraryId: number,
    targetLibraryId: number,
    relPath: string,
    destFolder: string
  ) => {
    if (!Number.isInteger(sourceLibraryId) || !Number.isInteger(targetLibraryId)) return { error: '文件夹移动参数无效' }
    if (typeof relPath !== 'string' || !relPath) return { error: '不能移动素材库根目录' }
    if (typeof destFolder !== 'string') return { error: '文件夹移动参数无效' }
    const from = scopeFor(sourceLibraryId)
    const to = scopeFor(targetLibraryId)
    if (!from || !to) {
      if (from) releaseScope(from)
      if (to) releaseScope(to)
      return { error: '素材库不存在' }
    }
    try {
      const run = async (): Promise<unknown> => {
        const result = await transferFolderTree(
          { libraryId: sourceLibraryId, root: from.libPath, db: from.db },
          { libraryId: targetLibraryId, root: to.libPath, db: to.db },
          relPath,
          destFolder,
          transferProgressReporter(sourceLibraryId)
        )
        /* 搬空的源目录已经从磁盘消失:清单缓存两侧都要失效,源库的目录顺序重排一次 */
        if (result.removedFolders > 0) {
          const remaining = await listLibraryFolders(from.libPath)
          replaceFolderOrders(
            from.db,
            sourceLibraryId,
            orderLibraryFolders(remaining, listFolderOrders(from.db, sourceLibraryId))
          )
          pruneFolderStyles(from.db, sourceLibraryId, remaining)
          /* 目录已不在源库,墓碑不摘掉的话同名目录将来重建出来会直接隐身 */
          clearFolderTombstones(from.db, sourceLibraryId, relPath)
        }
        if (result.transferred > 0 || result.removedFolders > 0) {
          invalidateFolderList(sourceLibraryId)
          invalidateFolderList(targetLibraryId)
          send('assets:changed', { libraryId: sourceLibraryId })
          send('assets:changed', { libraryId: targetLibraryId, assetIds: result.targetIds })
        }
        if (result.transferred > 0) queueThumbWarmup(targetLibraryId, result.fingerprints)
        return result
      }
      return sourceLibraryId === targetLibraryId
        ? await withoutRootWatcher(sourceLibraryId, from.libPath, run)
        : await withoutRootWatcher(sourceLibraryId, from.libPath, () =>
            withoutRootWatcher(targetLibraryId, to.libPath, run)
          )
    } catch (error) {
      runtimeLog('folder-transfer-ipc-error', { sourceLibraryId, targetLibraryId, code: errorCode(error) })
      return { error: error instanceof Error ? error.message : '移动文件夹失败' }
    } finally {
      releaseScope(from)
      releaseScope(to)
    }
  })

  ipcMain.handle('assets:list', async (_e, libraryId: number, page?: AssetListPage) => {
    const s = scopeFor(libraryId)
    if (!s) return { error: 'library not found' }
    try {
      // 每页最多 512 行,让大库响应分段返回;同批到达的 folders:list 仍优先回包。
      await new Promise<void>((resolve) => setImmediate(resolve))
      const lib = getLibrary(getDb(), libraryId)!
      const batch = listAssetPage(s.db, libraryId, page ?? {})
      const deletedFolders = listDeletedFolders(s.db, libraryId)
      const rows = batch.assets
        /* 文件已缺失的行任何视图都不展示(回收站里的例外:还要能清空),不再占 31% 的响应体 */
        .filter((r) => !r.missing || r.deleted_at != null)
        .map((r) => compactAssetRow({
          ...r,
          folders: folderChainFor(r.rel_path, deletedFolders),
          absPath: absPathFor(s, r.rel_path)
        }))
      return {
        library: { id: lib.id, name: lib.name, path: lib.path },
        assets: rows,
        ...(batch.next ? { next: batch.next } : {})
      }
    } catch (error) {
      runtimeLog('asset-list-error', { libraryId, code: errorCode(error) })
      return { error: error instanceof Error ? error.message : '素材列表读取失败' }
    } finally {
      releaseScope(s)
    }
  })

  ipcMain.handle('assets:update', async (_e, libraryId: number, id: number, patch: AssetPatch) => {
    const s = scopeFor(libraryId)
    if (!s) return { ok: false }
    // S1-4:handler 边界先清洗 patch——非法列值直接剔除,全空则拒绝
    const clean: AssetPatch = sanitizeAssetPatch(patch ?? {})
    if (Object.keys(clean).length === 0 || !Number.isInteger(id)) return { ok: false }
    try {
      const changesDeletedAt = 'deleted_at' in clean
      const trashing = changesDeletedAt && !!clean.deleted_at
      const restoring = changesDeletedAt && clean.deleted_at === null
      const row = changesDeletedAt
        ? (s.db.prepare('SELECT fingerprint FROM assets WHERE library_id = ? AND id = ?').get(libraryId, id) as
            | { fingerprint: string }
            | undefined)
        : undefined
      // 先落库再处理缓存,否则恢复时预热仍会读到旧的 deleted_at 而跳过该素材
      if (!updateAsset(s.db, libraryId, id, clean)) return { ok: false }
      if (row && trashing) await removeThumbsIfUnused(s.libPath, s.db, libraryId, [row.fingerprint])
      if (row && trashing) await removeDocumentPreviewIfUnused(s.libPath, s.db, libraryId, row.fingerprint)
      if (row && restoring) queueThumbWarmup(libraryId, [row.fingerprint])
      // 单素材编辑(评分/收藏/备注/回收站)走增量:渲染层只合并这一行
      send('assets:changed', { libraryId, assetIds: [id] })
      return { ok: true }
    } catch (error) {
      runtimeLog('asset-update-error', { libraryId, id, code: errorCode(error) })
      throw error
    } finally {
      releaseScope(s)
    }
  })

  /* 去重清理和多选删除共用:一次 IPC、一个事务,避免几千个并发写库把主进程拖崩 */
  ipcMain.handle('assets:trash', async (_e, libraryId: number, ids: number[]) => {
    const s = scopeFor(libraryId)
    const requested = Array.isArray(ids) ? ids.length : 0
    if (!s) return { trashed: 0, failed: requested }
    const list = Array.isArray(ids) ? ids : []
    try {
      let result: ReturnType<typeof trashAssets>
      try {
        result = trashAssets(s.db, libraryId, list, new Date().toISOString(), (done, total) => {
          send('assets:trash-progress', { done, total })
        })
      } catch (error) {
        runtimeLog('assets-trash-error', { libraryId, code: errorCode(error) })
        return { trashed: 0, failed: requested }
      }
      try {
        if (result.fingerprints.length > 0) {
          await removeThumbsIfUnused(s.libPath, s.db, libraryId, result.fingerprints)
          const PREVIEW_BATCH = 32
          for (let i = 0; i < result.documentFingerprints.length; i += PREVIEW_BATCH) {
            await Promise.all(result.documentFingerprints.slice(i, i + PREVIEW_BATCH).map((fingerprint) =>
              removeDocumentPreviewIfUnused(s.libPath, s.db, libraryId, fingerprint).catch(() => undefined)
            ))
          }
        }
      } catch (error) {
        /* 缓存清理失败不回滚库状态:下次对账还能再清 */
        runtimeLog('assets-trash-cache-error', { libraryId, code: errorCode(error) })
      }
      if (result.trashedIds.length > 0) send('assets:changed', { libraryId, assetIds: result.trashedIds })
      return { trashed: result.trashed, failed: result.failed, trashedIds: result.trashedIds }
    } finally {
      releaseScope(s)
    }
  })

  ipcMain.handle('assets:preparePreview', async (_e, libraryId: number, id: number, options?: { force?: boolean }) => {
    const s = scopeFor(libraryId)
    if (!s) return { error: '素材库不存在' }
    try {
      const row = s.db
        .prepare('SELECT rel_path, fingerprint, format, duration, missing, page_count FROM assets WHERE library_id = ? AND id = ?')
        .get(libraryId, id) as {
          rel_path: string
          fingerprint: string
          format: string
          duration: number | null
          missing: number
          page_count: number | null
        } | undefined
      if (!row) return { error: '素材不存在' }
      if (row.missing) return { error: '素材文件已缺失' }
      const realPath = await realPathWithinRoot(s.libPath, absPathFor(s, row.rel_path))
      if (!realPath) return { error: '素材路径越界' }
      if (row.format === 'AI') {
        try {
          /* 页数只在首次打开时数一次并入库:重复渲染第 1 页把每次打开都拖成几百毫秒 */
          let pages = row.page_count ?? 0
          if (pages <= 0) {
            pages = await countPdfPages(realPath)
            s.db.prepare('UPDATE assets SET page_count = ? WHERE library_id = ? AND id = ?').run(pages, libraryId, id)
          }
          const url = `media://${libraryId}/${encodeURIComponent(row.rel_path)}?aiPage=1&page=1&v=${encodeURIComponent(row.fingerprint)}`
          return { kind: 'pdf' as const, url, pages }
        } catch {
          return { error: 'AI 文件不是 PDF 兼容格式，无法生成分页预览' }
        }
      }
      if (row.format === 'BLEND') {
        try {
          await ensureBlendPreview(s.libPath, realPath, row.fingerprint)
          const url = `media://${libraryId}/${encodeURIComponent(row.rel_path)}?blend=1&v=${encodeURIComponent(row.fingerprint)}`
          return { kind: 'three' as const, url }
        } catch (error) {
          return { error: error instanceof Error ? error.message : 'Blender 预览失败' }
        }
      }
      if (row.format === 'C4D') {
        const configured = configuredToolPath(getAppState(getDb(), 'preferences'), 'cinema4d')
        const tool = await probeTool('cinema4d', configured)
        return {
          kind: 'external' as const,
          tool: 'cinema4d',
          message: tool.available
            ? 'Cinema 4D 可用；该版本需从外部窗口打开或渲染'
            : `Cinema 4D 不可用：${tool.error ?? '未安装或未配置路径'}`
        }
      }
      if (row.format === 'SVG') {
        try {
          const font = parseSvgFont((await readFile(realPath)).toString('utf8'))
          const sheet = font ? buildSvgFontSheet(font, { rows: 8 }) : ''
          if (sheet) {
            return {
              kind: 'image' as const,
              url: `data:image/svg+xml;base64,${Buffer.from(sheet).toString('base64')}`
            }
          }
        } catch {
          /* 读取失败时保持原有原始 SVG iframe 预览 */
        }
        return { kind: 'native' as const }
      }
      if (row.format === 'PSD' || row.format === 'HEIC') {
        try {
          await ensureImagePreview(s.libPath, realPath, row.fingerprint, row.format)
          const url = `media://${libraryId}/${encodeURIComponent(row.rel_path)}?imagePreview=1&v=${encodeURIComponent(row.fingerprint)}`
          return { kind: 'image' as const, url }
        } catch (error) {
          return { error: error instanceof Error ? error.message : `${row.format} 预览失败` }
        }
      }
      /*
        HTML 是网页而不是纸张。走文档预览会把正文塞进白纸卡片并剥掉脚本,
        原作动效直接失效、四周还多出内边距。这里只回原文件直链,
        由渲染层的沙箱 iframe 按视口原样运行(脚本可执行,外部请求由 CSP 拦截);
        21st 播放器外壳走本地播放宿主,否则跨域消息必被丢弃。
      */
      if (row.format === 'HTML') {
        /*
          21st 在线播放器外壳只接受 localhost:3000 / 21st.dev 来源的 postMessage,
          media:// 的 origin 会被播放器丢弃,灯箱永远黑屏。这类页面改由本地播放宿主回放。
        */
        const playerUrl = await playerWrapperUrl(realPath).catch(() => null)
        const url = playerUrl ?? `media://${libraryId}/${encodeURIComponent(row.rel_path)}?v=${encodeURIComponent(row.fingerprint)}`
        return { kind: 'html' as const, url }
      }
      if (formatSpec(row.format)?.type === 'document') {
        const preview = await ensureDocumentPreview(s.libPath, realPath, row.fingerprint, row.format, {
          relPath: row.rel_path,
          mtimeMs: 0,
          sizeBytes: 0,
          libraryId
        }, { force: options?.force === true })
        if (!preview.failure) {
          const counts = {
            ...(preview.pageCount != null ? { page_count: preview.pageCount } : {}),
            ...(preview.sheetCount != null ? { sheet_count: preview.sheetCount } : {}),
            ...(preview.slideCount != null ? { slide_count: preview.slideCount } : {})
          }
          if (Object.keys(counts).length > 0) {
            s.db
              .prepare(
                `UPDATE assets SET
                   page_count = COALESCE(?, page_count),
                   sheet_count = COALESCE(?, sheet_count),
                   slide_count = COALESCE(?, slide_count)
                 WHERE library_id = ? AND id = ?`
              )
              .run(
                preview.pageCount ?? null,
                preview.sheetCount ?? null,
                preview.slideCount ?? null,
                libraryId,
                id
              )
            // 扫描期的结构探测是估算值(例如 DOCX 按分页符计数),与渲染解析结果可能不同;
            // 无条件推送一次,让卡片与灯箱按解析结果校准,即使这次 UPDATE 没有改动行。
            send('assets:changed', { libraryId, assetIds: [id] })
          }
        }
        return { kind: 'document' as const, preview }
      }
      if (!needsVideoTranscode(row.format)) return { kind: 'native' as const }

      const url = `media://${libraryId}/${encodeURIComponent(row.rel_path)}?transcoded=1&v=${encodeURIComponent(row.fingerprint)}`
      send('transcode:progress', { libraryId, assetId: id, status: 'running', progress: null })
      try {
        await ensureTranscodedVideo(s.libPath, realPath, row.fingerprint, {
          duration: row.duration,
          onProgress: (progress) => send('transcode:progress', { libraryId, assetId: id, status: 'running', progress })
        })
        send('transcode:progress', { libraryId, assetId: id, status: 'done', progress: 100 })
        return { kind: 'video' as const, url }
      } catch (error) {
        const message = error instanceof Error ? error.message : '视频转码失败'
        send('transcode:progress', { libraryId, assetId: id, status: 'error', error: message })
        return { error: message }
      }
    } finally {
      releaseScope(s)
    }
  })

  ipcMain.handle('assets:openExternal', async (_e, libraryId: number, id: number) => {
    const s = scopeFor(libraryId)
    if (!s) return { error: '素材库不存在' }
    try {
      const row = s.db
        .prepare('SELECT rel_path, format, missing FROM assets WHERE library_id = ? AND id = ?')
        .get(libraryId, id) as { rel_path: string; format: string; missing: number } | undefined
      if (!row || row.missing) return { error: '素材文件已缺失' }
      const realPath = await realPathWithinRoot(s.libPath, absPathFor(s, row.rel_path))
      if (!realPath) return { error: '素材路径越界' }
      if (row.format !== 'BLEND' && row.format !== 'C4D') {
        const fallback = await shell.openPath(realPath)
        return fallback ? { error: fallback } : { ok: true }
      }
      const key: ExternalToolKey = row.format === 'BLEND' ? 'blender' : 'cinema4d'
      const configured = configuredToolPath(getAppState(getDb(), 'preferences'), key)
      const tool = await probeTool(key, configured)
      if (!tool.available || !tool.path) {
        const fallback = await shell.openPath(realPath)
        return fallback ? { error: fallback } : { ok: true }
      }
      const child = spawn(tool.path, [realPath], { detached: true, stdio: 'ignore', windowsHide: false })
      child.unref()
      return { ok: true }
    } catch (error) {
      return { error: error instanceof Error ? error.message : '无法打开外部软件' }
    } finally {
      releaseScope(s)
    }
  })

  /* 增量取行(S1-7):assets:changed 携带 assetIds 时渲染层按 id 拉行合并,不全量重拉 */
  ipcMain.handle('assets:rows', (_e, libraryId: number, ids: number[]) => {
    const s = scopeFor(libraryId)
    if (!s) return { assets: [] }
    try {
      /* 与 assets:list 同一口径:缺失行只在回收站里存在,不让它经增量事件重新混进内存列表 */
      const deletedFolders = listDeletedFolders(s.db, libraryId)
      const rows = assetsByIds(s.db, libraryId, Array.isArray(ids) ? ids : [])
        .filter((r) => !r.missing || r.deleted_at != null)
        .map((r) => ({
          ...r,
          folders: folderChainFor(r.rel_path, deletedFolders),
          absPath: absPathFor(s, r.rel_path)
        }))
      return { assets: rows }
    } finally {
      releaseScope(s)
    }
  })

  /* CSS 等文本素材的读取:渲染层编辑器加载原始文本 */
  ipcMain.handle('assets:readText', async (_e, libraryId: number, id: number) => {
    const s = scopeFor(libraryId)
    if (!s) return { error: '素材库不存在' }
    try {
      const row = s.db
        .prepare('SELECT rel_path FROM assets WHERE library_id = ? AND id = ?')
        .get(libraryId, id) as { rel_path: string } | undefined
      if (!row) return { error: '素材不存在' }
      const result = await readTextAsset(s.libPath, row.rel_path)
      if (!result) return { error: '无法读取素材文件' }
      return { text: result.text, sizeBytes: result.sizeBytes }
    } finally {
      releaseScope(s)
    }
  })

  /* 保存文本素材:原子写回原文件并同步大小/指纹,随后重排该素材缩略图 */
  ipcMain.handle('assets:writeText', async (_e, libraryId: number, id: number, text: string) => {
    const s = scopeFor(libraryId)
    if (!s) return { error: '素材库不存在' }
    try {
      if (typeof text !== 'string') return { error: '写入内容无效' }
      const row = s.db
        .prepare('SELECT rel_path FROM assets WHERE library_id = ? AND id = ?')
        .get(libraryId, id) as { rel_path: string } | undefined
      if (!row) return { error: '素材不存在' }
      const written = await writeTextAsset(s.db, libraryId, s.libPath, row.rel_path, text)
      if (!written) return { error: '写入失败:文件不可写或路径越界' }
      queueThumbWarmup(libraryId)
      send('assets:changed', { libraryId, assetIds: [id] })
      return { ok: true, fingerprint: written.fingerprint, sizeBytes: written.sizeBytes }
    } finally {
      releaseScope(s)
    }
  })

  /* 读取 CSS 素材的配套 HTML 骨架:外观由它决定,不存在时返回 null 表示用推导骨架 */
  ipcMain.handle('assets:readShell', async (_e, libraryId: number, id: number) => {
    const s = scopeFor(libraryId)
    if (!s) return { error: '素材库不存在' }
    try {
      const row = s.db
        .prepare('SELECT rel_path FROM assets WHERE library_id = ? AND id = ?')
        .get(libraryId, id) as { rel_path: string } | undefined
      if (!row) return { text: null, exists: false }
      const result = await readShellAsset(s.libPath, row.rel_path)
      if (!result) return { text: null, exists: false }
      return { text: result.text, exists: true, sizeBytes: result.sizeBytes }
    } finally {
      releaseScope(s)
    }
  })

  /* 写入配套 HTML 骨架并重排封面:外观改了封面要跟着变 */
  ipcMain.handle('assets:writeShell', async (_e, libraryId: number, id: number, html: string) => {
    const s = scopeFor(libraryId)
    if (!s) return { error: '素材库不存在' }
    try {
      if (typeof html !== 'string') return { error: '写入内容无效' }
      const row = s.db
        .prepare('SELECT rel_path FROM assets WHERE library_id = ? AND id = ?')
        .get(libraryId, id) as { rel_path: string } | undefined
      if (!row) return { error: '素材不存在' }
      const ok = await writeShellAsset(s.libPath, row.rel_path, html)
      if (!ok) return { error: '写入失败:路径越界' }
      queueThumbWarmup(libraryId)
      send('assets:changed', { libraryId, assetIds: [id] })
      return { ok: true }
    } finally {
      releaseScope(s)
    }
  })

  /**
   * 重命名素材文件:改磁盘文件名并同步库记录。
   *
   * 磁盘是权威来源,所以先改名再更新 rel_path;缩略图按内容指纹命名,改名后仍有效,
   * 只需把清单里的可读路径一起改掉。CSS 素材的配套 HTML 骨架同名关联,一并跟着改,
   * 否则改名后外观会退回推导骨架。
   */
  ipcMain.handle('assets:rename', async (_e, libraryId: number, id: number, newName: string) => {
    const s = scopeFor(libraryId)
    if (!s) return { error: '素材库不存在' }
    try {
      if (typeof newName !== 'string' || !newName.trim()) return { error: '名称不能为空' }
      const row = s.db
        .prepare('SELECT rel_path, fingerprint, missing, format FROM assets WHERE id = ? AND library_id = ?')
        .get(id, libraryId) as { rel_path: string; fingerprint: string; missing: number; format: string } | undefined
      if (!row) return { error: '素材不存在' }
      if (row.missing) return { error: '缺失文件不能重命名' }
      const relPath = await withoutRootWatcher(libraryId, s.libPath, async () => {
        const renamed = await renameLibraryAsset(s.libPath, row.rel_path, newName)
        try {
          s.db.prepare('UPDATE assets SET rel_path = ? WHERE id = ? AND library_id = ?').run(renamed, id, libraryId)
        } catch (error) {
          /* 磁盘已改名但库没跟上时必须改回,否则扫描会把同一文件当成新素材并丢掉用户数据 */
          const oldName = row.rel_path.split('/').pop() ?? ''
          try {
            await renameLibraryAsset(s.libPath, renamed, oldName)
          } catch {
            throw new Error('重命名失败，且无法恢复原文件名，请检查素材文件')
          }
          throw error
        }
        return renamed
      })
      if (row.fingerprint) await retargetThumb(s.libPath, row.fingerprint, relPath)
      if (row.format === 'CSS') await renameShellAlongside(s.libPath, row.rel_path, relPath)
      send('assets:changed', { libraryId, assetIds: [id] })
      return { ok: true, relPath }
    } catch (error) {
      return { error: error instanceof Error ? error.message : '重命名失败' }
    } finally {
      releaseScope(s)
    }
  })

  ipcMain.handle('assets:importPaths', async (_e, libraryId: number, paths: string[], folder: string) => {
    const s = scopeFor(libraryId)
    if (!s) return { error: '素材库不存在' }
    try {
      if (!Array.isArray(paths) || paths.length === 0) return { error: '没有可导入的文件' }
      if (typeof folder !== 'string') return { error: '目标文件夹无效' }
      try {
        await assertLibraryFolder(s.libPath, folder)
      } catch (error) {
        return { error: error instanceof Error ? error.message : '目标文件夹不存在' }
      }
      const imported = await importDroppedFiles(s.libPath, folder, paths, (done) => {
        send('library:scan', { libraryId, done, phase: 'moving' })
      })
      if (imported.entries.length > 0) {
        await withoutRootWatcher(libraryId, s.libPath, async () => {
          /* 用户明确重新导入同一路径时,旧墓碑不能继续挡住入库 */
          clearPurgedPaths(s.db, libraryId, imported.entries.map((entry) => entry.relPath))
          upsertScanned(s.db, libraryId, imported.entries)
        })
      }
      send('library:scan', { libraryId, done: imported.imported, phase: 'done', added: imported.imported })
      if (imported.entries.length > 0) {
        // 导入会在目标文件夹下建目录:目录树缓存必须作废
        invalidateFolderList(libraryId)
        send('assets:changed', { libraryId })
        queueThumbWarmup(libraryId, imported.entries.map((entry) => entry.fingerprint))
      }
      return { imported: imported.imported, skipped: imported.skipped }
    } catch (error) {
      return { error: error instanceof Error ? error.message : '导入素材失败' }
    } finally {
      releaseScope(s)
    }
  })

  ipcMain.handle('assets:move', async (_e, libraryId: number, assetIds: number[], targetFolder: string) => {
    const s = scopeFor(libraryId)
    if (!s) return { error: '素材库不存在' }
    try {
      if (!Array.isArray(assetIds) || assetIds.length === 0) return { error: '没有选择素材' }
      if (!assetIds.every((id) => Number.isInteger(id))) return { error: '素材 ID 无效' }
      try {
        await assertLibraryFolder(s.libPath, targetFolder)
      } catch (error) {
        return { error: error instanceof Error ? error.message : '目标文件夹不存在' }
      }

      // S1-5:循环内逐条 SELECT 提到循环外,一次批量预查(N+1 → 1)
      const idList = [...new Set(assetIds)]
      const placeholders = idList.map(() => '?').join(', ')
      const rows = s.db
        .prepare(
          `SELECT id, rel_path, missing, fingerprint FROM assets
           WHERE library_id = ? AND id IN (${placeholders})`
        )
        .all(libraryId, ...idList) as { id: number; rel_path: string; missing: number; fingerprint: string }[]
      const byId = new Map(rows.map((r) => [r.id, r]))
      for (const assetId of idList) {
        const row = byId.get(assetId)
        if (!row) return { error: '素材不存在' }
        if (row.missing) return { error: '缺失文件不能移动' }
      }

      // 整批只暂停一次监听:逐个关闭/重挂既慢,又会让后一个流程提前恢复句柄。
      return await withoutRootWatcher(libraryId, s.libPath, async () => {
        const newRelPaths = new Map<number, string>()
        const movedItems: { id: number; rel_path: string; fingerprint: string }[] = []
        const commitMoved = async (items: { id: number; rel_path: string; fingerprint: string }[]): Promise<number> => {
          const moved = applyMovedAssets(s.db, libraryId, items, newRelPaths)
          for (const item of items) {
            await retargetThumb(s.libPath, item.fingerprint, newRelPaths.get(item.id) ?? item.rel_path).catch(() => {})
          }
          if (moved > 0) send('assets:changed', { libraryId, assetIds: items.map((item) => item.id) })
          return moved
        }
        for (const assetId of idList) {
          const item = byId.get(assetId)!
          try {
            const relPath = await moveLibraryAsset(s.libPath, item.rel_path, targetFolder)
            newRelPaths.set(assetId, relPath)
            movedItems.push(item)
          } catch (error) {
            // 磁盘已成功移动的前缀必须先落库,否则重扫会把它们当成新素材,丢掉标签和评分。
            const moved = await commitMoved(movedItems)
            await pruneEmptiedFolders(s, libraryId, movedItems.map((item) => item.rel_path))
            return { error: error instanceof Error ? error.message : '移动素材失败', moved }
          }
        }

        const moved = await commitMoved(movedItems)
        await pruneEmptiedFolders(s, libraryId, movedItems.map((item) => item.rel_path))
        return { moved }
      })
    } finally {
      releaseScope(s)
    }
  })

  /**
   * 跨库复制/剪切:源库 id 与目标库 id 分开传,避免「用当前库的 scope 处理另一库的 id」。
   * 两侧监听都要暂停,否则复制产生的文件会被当成外部新增再扫一遍。
   */
  ipcMain.handle('assets:transfer', async (
    _e,
    sourceLibraryId: number,
    targetLibraryId: number,
    assetIds: number[],
    targetFolder: string,
    mode: 'copy' | 'cut'
  ) => {
    if (!Array.isArray(assetIds) || assetIds.length === 0) return { error: '没有选择素材' }
    if (!assetIds.every((id) => Number.isInteger(id))) return { error: '素材 ID 无效' }
    if (typeof targetFolder !== 'string') return { error: '目标文件夹无效' }
    if (mode !== 'copy' && mode !== 'cut') return { error: '未知的传输方式' }
    const from = scopeFor(sourceLibraryId)
    const to = scopeFor(targetLibraryId)
    if (!from || !to) {
      if (from) releaseScope(from)
      if (to) releaseScope(to)
      return { error: '素材库不存在' }
    }
    try {
      /* 剪切会把源库里这些行删掉:先记下它们的目录,搬完再摘掉空掉的源目录 */
      const sourceRelPaths = mode === 'cut'
        ? assetsByIds(from.db, sourceLibraryId, assetIds).map((row) => row.rel_path)
        : []
      const run = async (): Promise<unknown> => {
        const result = await transferAssets(
          { libraryId: sourceLibraryId, root: from.libPath, db: from.db },
          { libraryId: targetLibraryId, root: to.libPath, db: to.db },
          assetIds,
          targetFolder,
          mode === 'cut',
          transferProgressReporter(sourceLibraryId)
        )
        if (result.transferred > 0) {
          invalidateFolderList(targetLibraryId)
          /* 同库剪切也会把源目录搬空:两侧都要摘空目录,否则侧栏留下 0 件的空壳 */
          if (mode === 'cut' && sourceRelPaths.length > 0) {
            await pruneEmptiedFolders(from, sourceLibraryId, sourceRelPaths)
          }
          send('assets:changed', { libraryId: targetLibraryId, assetIds: result.targetIds })
          if (mode === 'cut') {
            send('assets:changed', { libraryId: sourceLibraryId })
          }
          queueThumbWarmup(targetLibraryId, result.fingerprints)
        }
        return result
      }
      const gated = sourceLibraryId === targetLibraryId
        ? await withoutRootWatcher(sourceLibraryId, from.libPath, run)
        : await withoutRootWatcher(sourceLibraryId, from.libPath, () =>
            withoutRootWatcher(targetLibraryId, to.libPath, run)
          )
      return gated
    } catch (error) {
      runtimeLog('asset-transfer-ipc-error', { sourceLibraryId, targetLibraryId, code: errorCode(error) })
      return { error: error instanceof Error ? error.message : '传输素材失败' }
    } finally {
      releaseScope(from)
      releaseScope(to)
    }
  })

  /**
   * 复制选中素材到系统剪贴板。
   *
   * 首选写入文件对象,这样在资源管理器里可以直接 Ctrl+V 粘贴出文件;
   * 写文件对象不可用(非 Windows / PowerShell 失败)时退回路径文本,至少不空手而归。
   * Electron 自带的 clipboard 写不出 CF_HDROP,实现细节见 services/clipboardFiles.ts。
   */
  ipcMain.handle('assets:copy', async (_e, libraryId: number, assetIds: number[]) => {
    const s = scopeFor(libraryId)
    if (!s) return { error: '素材库不存在' }
    if (!Array.isArray(assetIds) || assetIds.length === 0) return { error: '没有选择素材' }
    const rows = assetIds
      .map((id) => s.db.prepare('SELECT rel_path FROM assets WHERE id = ? AND library_id = ?').get(id, libraryId) as
        | { rel_path: string }
        | undefined)
      .filter((row): row is { rel_path: string } => row != null)
    if (rows.length === 0) return { error: '素材不存在' }
    const abs = rows.map((row) => absPathFor(s, row.rel_path))

    const fileDrop = await copyFilesToClipboard(abs).catch(() => null)
    if (fileDrop && fileDrop.copied > 0) {
      return { copied: fileDrop.copied, mode: 'files' as const, skipped: fileDrop.skipped, paths: abs }
    }

    await clipboard.writeText(abs.join('\r\n'))
    return { copied: abs.length, mode: 'paths' as const, skipped: fileDrop?.skipped ?? [], paths: abs }
  })

  /** 导出选中素材:选择目标目录后复制文件(不移动、不改库记录),同名自动避让 */
  ipcMain.handle('assets:export', async (_e, libraryId: number, assetIds: number[]) => {
    const s = scopeFor(libraryId)
    if (!s) return { error: '素材库不存在' }
    try {
      if (!Array.isArray(assetIds) || assetIds.length === 0) return { error: '没有选择素材' }
      const w = win()
      if (!w) return { error: 'no window' }
      const pick = await dialog.showOpenDialog(w, { properties: ['openDirectory'], title: '选择导出目录' })
      if (pick.canceled || !pick.filePaths[0]) return { canceled: true }
      const rows = assetIds
        .map((id) => s.db.prepare('SELECT rel_path, missing FROM assets WHERE id = ? AND library_id = ?').get(id, libraryId) as
          | { rel_path: string; missing: number }
          | undefined)
        .filter((row): row is { rel_path: string; missing: number } => row != null && row.missing === 0)
      if (rows.length === 0) return { error: '素材不存在或已缺失' }
      let exported = 0
      for (const row of rows) {
        try {
          await exportLibraryAsset(s.libPath, row.rel_path, pick.filePaths[0])
          exported++
        } catch (error) {
          return { error: error instanceof Error ? error.message : '导出失败', exported }
        }
      }
      return { exported }
    } finally {
      releaseScope(s)
    }
  })

  ipcMain.handle('assets:addTag', async (_e, libraryId: number, id: number, name: string) => {
    const s = scopeFor(libraryId)
    if (!s) return { ok: false }
    try {
      return { ok: addTag(s.db, libraryId, id, name) }
    } finally {
      releaseScope(s)
    }
  })

  ipcMain.handle('assets:inferTags', async (_e, libraryId: number, id: number) => {
    const s = scopeFor(libraryId)
    if (!s) return { ok: false, error: '资源库不可用' }
    try {
      const row = assetById(s.db, libraryId, id)
      if (!row) return { ok: false, error: '素材不存在' }
      if (row.deleted_at) return { ok: false, error: '回收站素材不能反推标签' }
      if (row.missing) return { ok: false, error: '素材文件缺失' }
      if (row.type !== 'image') return { ok: false, error: '只能对图片素材反推标签' }
      const absPath = await realPathWithinRoot(s.libPath, absPathFor(s, row.rel_path))
      if (!absPath) return { ok: false, error: '素材路径越界' }
      const thumb = await ensureThumb(s.libPath, absPath, row.fingerprint, row.format, {
        relPath: row.rel_path,
        mtimeMs: row.mtime_ms,
        sizeBytes: row.size_bytes,
        libraryId
      })
      if (thumb.placeholder) return { ok: false, error: '无法读取该图片的缩略图' }
      const result = await inferImageTags(thumb.path)
      if (!result.ok) return result
      const existing = new Set(row.tags.map((tag) => tag.name.toLocaleLowerCase()))
      const newTags = result.tags.filter((tag) => !existing.has(tag.toLocaleLowerCase()))
      let added = 0
      for (const tag of newTags) {
        if (addTag(s.db, libraryId, id, tag)) added++
      }
      if (added > 0) send('assets:changed', { libraryId, assetIds: [id] })
      return { ok: true, tags: result.tags, added, model: result.model }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : '反推标签失败' }
    } finally {
      releaseScope(s)
    }
  })

  ipcMain.handle('assets:removeTag', async (_e, libraryId: number, id: number, name: string) => {
    const s = scopeFor(libraryId)
    if (!s) return { ok: false }
    try {
      return { ok: removeTag(s.db, libraryId, id, name) }
    } finally {
      releaseScope(s)
    }
  })

  ipcMain.handle('assets:clearTags', async (_e, libraryId: number, id: number) => {
    const s = scopeFor(libraryId)
    if (!s) return { ok: false }
    try {
      return { ok: clearTags(s.db, libraryId, id) }
    } finally {
      releaseScope(s)
    }
  })

  ipcMain.handle('assets:emptyTrash', async (_e, libraryId: number) => {
    const s = scopeFor(libraryId)
    if (!s) return { ok: false, purged: 0, failed: 0 }
    try {
      const rows = s.db
        .prepare('SELECT id, fingerprint, rel_path, type FROM assets WHERE library_id = ? AND deleted_at IS NOT NULL')
        .all(libraryId) as TrashRow[]
      return await withoutRootWatcher(libraryId, s.libPath, () => purgeTrashRows(s, libraryId, rows, '正在清空回收站'))
    } finally {
      releaseScope(s)
    }
  })

  /* 单条/批量彻底删除回收站记录:磁盘原文件、数据库行与缩略图一并清除 */
  ipcMain.handle('assets:purge', async (_e, libraryId: number, ids: number[]) => {
    const s = scopeFor(libraryId)
    if (!s) return { ok: false, purged: 0, failed: 0 }
    try {
      if (!Array.isArray(ids) || ids.length === 0) return { ok: true, purged: 0, failed: 0 }
      const clean = ids.filter((id) => Number.isInteger(id))
      if (clean.length === 0) return { ok: true, purged: 0, failed: 0 }
      // S3-5:分批 500,规避 SQLite 变量数上限(999/32766 视版本)
      const CHUNK = 500
      const rows: TrashRow[] = []
      for (let i = 0; i < clean.length; i += CHUNK) {
        const batch = clean.slice(i, i + CHUNK)
        const placeholders = batch.map(() => '?').join(',')
        rows.push(...(s.db
          .prepare(`SELECT id, fingerprint, rel_path, type FROM assets WHERE library_id = ? AND deleted_at IS NOT NULL AND id IN (${placeholders})`)
          .all(libraryId, ...batch) as TrashRow[]))
      }
      return await withoutRootWatcher(libraryId, s.libPath, () => purgeTrashRows(s, libraryId, rows, '正在彻底删除'))
    } finally {
      releaseScope(s)
    }
  })

  ipcMain.handle('eagle:import', async (_e, libraryId: number, folderPath: string) => {
    const lib = getLibrary(getDb(), libraryId)
    if (!lib) return { error: '当前没有激活的库' }
    if (!hasLibDb(lib.path) && !ensureLibraryStorage(getDb(), lib)) return { error: '素材库无法创建本地数据库' }
    const s = scopeFor(libraryId)
    if (!s || typeof folderPath !== 'string' || !folderPath.trim()) return { error: '请选择 Eagle 素材库目录' }
    let eagle: EagleScan
    try {
      eagle = await scanEagleLibrary(folderPath, (done) => send('library:scan', { libraryId, done, phase: 'scanning' }))
    } catch (error) {
      releaseScope(s)
      return { error: error instanceof Error ? error.message : '无法读取 Eagle 素材库' }
    }
    try {
      const rootKey = `${libraryId}:root`
      await watchManager.close(rootKey)

      try {
        const imported = await copyEagleLibraryAssets(folderPath, s.libPath, eagle, (done) => {
          send('library:scan', { libraryId, done, phase: 'moving' })
        })
        clearPurgedPaths(s.db, libraryId, imported.entries.map((entry) => entry.relPath))
        upsertScanned(s.db, libraryId, imported.entries)
        send('library:scan', { libraryId, done: imported.imported, phase: 'done', added: imported.imported })
        invalidateFolderList(libraryId)
        send('assets:changed', { libraryId })
        queueThumbWarmup(libraryId, imported.entries.map((entry) => entry.fingerprint))
        return { imported: imported.imported, multiFolderAssets: imported.multiFolderAssets }
      } catch (error) {
        return { error: error instanceof Error ? error.message : '无法导入 Eagle 素材' }
      } finally {
        attachRootWatcher(libraryId, s.libPath)
      }
    } finally {
      releaseScope(s)
    }
  })
}


export type { Scope }
