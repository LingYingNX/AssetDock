import { constants } from 'node:fs'
import { copyFile, link, lstat, readdir, rename, stat, unlink } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import type { Database } from 'better-sqlite3'
import { applyMovedAssets, assetsByIds, upsertScanned, type AssetRow } from './store'
import { assertLibraryFolder, ensureLibraryFolder, listLibraryFolders, moveLibraryAsset, removeEmptyFolderChain, removeFolderIfEmpty } from './folders'
import { uniqueTarget } from './fileImport'
import { isIgnoredDir } from './ignore'
import { realPathWithinRoot } from './libResolve'
import { scanPaths } from './scan'
import { adoptThumb, removeThumbsIfUnused, retargetThumb } from './thumbs'
import { adoptDocumentPreview, documentPreviewExists, removeDocumentPreviewIfUnused } from './documentPreview'
import { siblingShellRelPath } from './textAssets'
import { runtimeLog, errorCode } from './runtimeLog'

export interface TransferSide {
  libraryId: number
  root: string
  db: Database
}

export interface TransferResult {
  transferred: number
  skipped: number
  /** 剪切时源文件删除失败、源记录被保留的数量(目标已有副本) */
  keptSource: number
  targetIds: number[]
  fingerprints: string[]
}

/** 传输进度回调:done 是「已处理件数」(含跳过与失败),total 是本批总数 */
export type TransferProgress = (done: number, total: number) => void

async function moveOrCopy(source: string, target: string, sameVolume: boolean): Promise<'linked' | 'copied'> {
  if (sameVolume) {
    try {
      await link(source, target)
      return 'linked'
    } catch (error) {
      if (!['EXDEV', 'EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EMLINK'].includes(errorCode(error))) throw error
    }
  }
  await copyFile(source, target, constants.COPYFILE_EXCL)
  return 'copied'
}

async function shareVolume(source: string, target: string): Promise<boolean> {
  const [sourceStat, targetStat] = await Promise.all([stat(source), stat(target)])
  return sourceStat.dev === targetStat.dev
}

/** 目标库插入后把源记录的用户数据(评分/标签/备注/主色等)带过去 */
function copyMetadata(db: Database, libraryId: number, assetId: number, row: AssetRow): void {
  db.prepare(
    `UPDATE assets SET rating = ?, favorite = ?, review_flag = ?, note = ?, source_url = ?, palette = ?, material_info = ?,
       width = COALESCE(?, width), height = COALESCE(?, height), duration = COALESCE(?, duration),
       codec = COALESCE(?, codec), fps = COALESCE(?, fps), face_count = COALESCE(?, face_count),
       vertices = COALESCE(?, vertices)
     WHERE id = ? AND library_id = ?`
  ).run(
    row.rating,
    row.favorite,
    row.review_flag,
    row.note,
    row.source_url,
    row.palette,
    row.material_info,
    row.width,
    row.height,
    row.duration,
    row.codec,
    row.fps,
    row.face_count,
    row.vertices,
    assetId,
    libraryId
  )
  const addTag = db.prepare('INSERT OR IGNORE INTO asset_tags(asset_id, tag_id) SELECT ?, id FROM tags WHERE name = ?')
  const createTag = db.prepare('INSERT OR IGNORE INTO tags(name, color) VALUES (?, ?)')
  for (const tag of row.tags) {
    createTag.run(tag.name, tag.color)
    addTag.run(assetId, tag.name)
  }
}

/** CSS 素材的外观由同目录同名 .html 决定,移动时必须把它一起带过去,否则目标库只剩裸样式 */
async function moveShellAlongside(sourceRoot: string, targetRoot: string, sourceRel: string, targetRel: string): Promise<boolean> {
  if (extname(sourceRel).toLowerCase() !== '.css') return true
  const sourceAbs = await realPathWithinRoot(sourceRoot, join(sourceRoot, siblingShellRelPath(sourceRel)))
  if (!sourceAbs) return true
  const targetAbs = join(targetRoot, siblingShellRelPath(targetRel))
  try {
    await copyFile(sourceAbs, targetAbs, constants.COPYFILE_EXCL)
    return true
  } catch (error) {
    if (errorCode(error) === 'EEXIST') return false
    throw error
  }
}

/**
 * 跨库复制/剪切素材。
 *
 * - 同库剪切:走 rename,保留 id、标签、评分;
 * - 其它组合:复制文件 → 目标库扫描入库 → 迁移用户数据;剪切再删源文件与源记录。
 *
 * 目标重名自动避让为 `名称 (2).ext`。源文件缺失/已删除的条目计入 skipped。
 * 剪切时源文件删不掉就保留源记录(宁可多一份,也不丢用户数据),计入 keptSource。
 */
export async function transferAssets(
  source: TransferSide,
  target: TransferSide,
  ids: number[],
  targetFolder: string,
  move: boolean,
  onProgress?: TransferProgress
): Promise<TransferResult> {
  const transferStarted = Date.now()
  const transferStats = { fastMoves: 0, copied: 0, reused: 0 }
  runtimeLog('transfer-start', { sourceLibraryId: source.libraryId, targetLibraryId: target.libraryId, items: new Set(ids).size, move })
  const failTransfer = (error: unknown): void => runtimeLog('transfer-error', {
    sourceLibraryId: source.libraryId,
    targetLibraryId: target.libraryId,
    elapsedMs: Date.now() - transferStarted,
    code: errorCode(error)
  })
  /* 库根互相嵌套时,复制进对方目录会被对方监听当成新素材再扫一遍,源库也会多出一份 */
  const sameVolume = await shareVolume(source.root, target.root)
  if (source.libraryId !== target.libraryId) {
    const nested = (outer: string, inner: string): boolean => {
      const rel = relative(resolve(outer), resolve(inner))
      return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
    }
    if (nested(source.root, target.root) || nested(target.root, source.root)) {
      const error = new Error('两个资源库目录互相嵌套，无法跨库传输素材')
      failTransfer(error)
      throw error
    }
  }
  const rows = assetsByIds(source.db, source.libraryId, ids).filter((row) => !row.deleted_at && !row.missing)
  const skipped = Math.max(0, new Set(ids).size - rows.length)
  /* 分母 = 请求去重后的条目数;跳过与失败的也算已处理,进度条才追得到 100% */
  const total = skipped + rows.length
  let processed = skipped
  const tick = (): void => { processed++ }
  let lastProgressAt = 0
  const reportProgress = (force = false): void => {
    const now = Date.now()
    if (!force && now - lastProgressAt < 1000 && processed !== total) return
    lastProgressAt = now
    onProgress?.(processed, total)
    runtimeLog('transfer-progress', { sourceLibraryId: source.libraryId, targetLibraryId: target.libraryId, done: processed, total, elapsedMs: now - transferStarted })
  }
  const tickAndReport = (): void => { processed = Math.min(total, processed + 1); reportProgress() }
  reportProgress(true)
  if (rows.length === 0) {
    runtimeLog('transfer-finish', { sourceLibraryId: source.libraryId, targetLibraryId: target.libraryId, transferred: 0, skipped, keptSource: 0, elapsedMs: Date.now() - transferStarted })
    return { transferred: 0, skipped, keptSource: 0, targetIds: [], fingerprints: [] }
  }
  try {
    await assertLibraryFolder(target.root, targetFolder)
  } catch (error) {
    failTransfer(error)
    throw error
  }

  if (move && source.libraryId === target.libraryId) {
    const newPaths = new Map<number, string>()
    const items = rows.map((row) => ({ id: row.id, rel_path: row.rel_path, fingerprint: row.fingerprint }))
    const movedItems: typeof items = []
    try {
      for (const item of items) {
        newPaths.set(item.id, await moveLibraryAsset(target.root, item.rel_path, targetFolder))
        movedItems.push(item)
        tick()
        reportProgress()
      }
    } catch (error) {
      /* 磁盘已经移动的前缀必须先落库，否则扫描会把它们当成新素材并丢掉标签/评分。 */
      if (movedItems.length > 0) {
        try {
          applyMovedAssets(target.db, target.libraryId, movedItems, newPaths)
          for (const item of movedItems) {
            await retargetThumb(target.root, item.fingerprint, newPaths.get(item.id) ?? item.rel_path).catch(() => undefined)
          }
          reportProgress(true)
        } catch (commitError) {
          failTransfer(commitError)
        }
      }
      failTransfer(error)
      throw error
    }
    applyMovedAssets(target.db, target.libraryId, items, newPaths)
    for (const item of items) {
      await retargetThumb(target.root, item.fingerprint, newPaths.get(item.id) ?? item.rel_path).catch(() => undefined)
    }
    reportProgress(true)
    runtimeLog('transfer-finish', { sourceLibraryId: source.libraryId, targetLibraryId: target.libraryId, transferred: items.length, skipped, keptSource: 0, elapsedMs: Date.now() - transferStarted, ...transferStats })
    return {
      transferred: items.length,
      skipped,
      keptSource: 0,
      targetIds: items.map((item) => item.id),
      fingerprints: items.map((item) => item.fingerprint)
    }
  }

  /* 目标库里已有记录(哪怕文件暂时缺失)的路径也算占用,避免覆盖旧行的标签/评分 */
  const targetPaths = new Set<string>(
    (target.db.prepare('SELECT rel_path FROM assets WHERE library_id = ?').all(target.libraryId) as { rel_path: string }[])
      .map((row) => row.rel_path.toLowerCase())
  )
  const claimed = new Set<string>()
  const copies: { row: AssetRow; sourceAbs: string; abs: string; rel: string; fastMode: 'linked' | 'copied'; reuseMetadata: boolean; shellReady: boolean }[] = []
  let failed = 0
  for (const row of rows) {
    let sourceAbs: string | null
    try {
      sourceAbs = await realPathWithinRoot(source.root, join(source.root, row.rel_path))
    } catch (error) {
      failed++
      runtimeLog('transfer-source-path-error', { sourceLibraryId: source.libraryId, targetLibraryId: target.libraryId, code: errorCode(error) })
      tickAndReport()
      continue
    }
    if (!sourceAbs) {
      failed++
      tickAndReport()
      continue
    }
    let sourceStat: Awaited<ReturnType<typeof stat>>
    try {
      sourceStat = await stat(sourceAbs)
    } catch (error) {
      failed++
      runtimeLog('transfer-source-stat-error', { sourceLibraryId: source.libraryId, targetLibraryId: target.libraryId, code: errorCode(error) })
      tickAndReport()
      continue
    }
    const reuseMetadata = sourceStat.size === row.size_bytes && sourceStat.mtimeMs === row.mtime_ms
    const targetRelPath = join(targetFolder, basename(sourceAbs)).replace(/\\/g, '/').toLowerCase()
    let destinationExists: boolean
    try {
      await lstat(join(target.root, targetFolder, basename(sourceAbs)))
      destinationExists = true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        failed++
        runtimeLog('transfer-target-stat-error', { sourceLibraryId: source.libraryId, targetLibraryId: target.libraryId, code: errorCode(error) })
        tickAndReport()
        continue
      }
      destinationExists = false
    }
    const destination = targetPaths.has(targetRelPath) || destinationExists
      ? await uniqueTarget(target.root, targetFolder, basename(sourceAbs), claimed)
      : {
          abs: join(target.root, targetFolder, basename(sourceAbs)),
          rel: join(targetFolder, basename(sourceAbs)).replace(/\\/g, '/')
        }
    try {
      if (targetPaths.has(destination.rel.toLowerCase())) {
        throw Object.assign(new Error('target path already exists'), { code: 'EEXIST' })
      }
      const fastMode = await moveOrCopy(sourceAbs, destination.abs, sameVolume && move)
      if (fastMode === 'copied') transferStats.copied++
      else transferStats.fastMoves++
      copies.push({ row, sourceAbs, ...destination, fastMode, reuseMetadata: fastMode === 'linked' && reuseMetadata, shellReady: true })
      claimed.add(destination.abs.toLowerCase())
    } catch (error) {
      if (errorCode(error) === 'EEXIST') {
        const unique = await uniqueTarget(target.root, targetFolder, basename(sourceAbs), claimed)
        try {
          const fastMode = await moveOrCopy(sourceAbs, unique.abs, sameVolume && move)
          if (fastMode === 'copied') transferStats.copied++
          else transferStats.fastMoves++
          copies.push({ row, sourceAbs, ...unique, fastMode, reuseMetadata: fastMode === 'linked' && reuseMetadata, shellReady: true })
          claimed.add(unique.abs.toLowerCase())
        } catch {
          failed++
          tickAndReport()
        }
      } else {
        failed++
        tickAndReport()
      }
    }
    tickAndReport()
  }

  const fastCopies = copies.filter((copy) => copy.reuseMetadata)
  const scannedCopies = copies.filter((copy) => !copy.reuseMetadata)
  runtimeLog('transfer-phase', { sourceLibraryId: source.libraryId, targetLibraryId: target.libraryId, phase: 'scan', items: scannedCopies.length, elapsedMs: Date.now() - transferStarted })
  let entries: Awaited<ReturnType<typeof scanPaths>>
  try {
    entries = scannedCopies.length > 0
      ? await scanPaths(target.root, scannedCopies.map((item) => item.rel), () => reportProgress())
      : []
  } catch (error) {
    await rollbackCopies(copies, target.db, target.libraryId)
    failTransfer(error)
    throw error
  }
  const fastEntries = fastCopies.map(({ row, rel }) => ({
    relPath: rel,
    name: row.name,
    type: row.type,
    format: row.format,
    sizeBytes: row.size_bytes,
    mtimeMs: row.mtime_ms,
    fingerprint: row.fingerprint,
    width: row.width ?? undefined,
    height: row.height ?? undefined,
    duration: row.duration ?? undefined,
    codec: row.codec ?? undefined,
    fps: row.fps ?? undefined,
    faceCount: row.face_count ?? undefined,
    vertices: row.vertices ?? undefined,
    pageCount: row.page_count ?? undefined,
    sheetCount: row.sheet_count ?? undefined,
    slideCount: row.slide_count ?? undefined,
    textEncoding: row.text_encoding ?? undefined
  }))
  const allEntries = [...entries, ...fastEntries]
  const entryByRel = new Map(allEntries.map((entry) => [entry.relPath, entry]))
  const targetIds: number[] = []
  const fingerprints: string[] = []
  const committed: typeof copies = []
  runtimeLog('transfer-phase', { sourceLibraryId: source.libraryId, targetLibraryId: target.libraryId, phase: 'index', items: copies.length, elapsedMs: Date.now() - transferStarted })
  for (const copy of copies) {
    const entry = entryByRel.get(copy.rel)
    if (!entry) {
      await unlink(copy.abs).catch(() => undefined)
      failed++
    tickAndReport()
      continue
    }
    let result: ReturnType<typeof upsertScanned>[number]
    let inserted = false
    try {
      result = target.db.transaction(() => {
        const [upsertResult] = upsertScanned(target.db, target.libraryId, [entry])
        inserted = upsertResult.action === 'added'
        copyMetadata(target.db, target.libraryId, upsertResult.assetId, copy.row)
        return upsertResult
      })()
    } catch (error) {
      if (inserted) await unlink(copy.abs).catch(() => undefined)
      failTransfer(error)
      throw error
    }
    let shellReady: boolean
    try {
      shellReady = await moveShellAlongside(source.root, target.root, copy.row.rel_path, copy.rel)
    } catch (error) {
      target.db.prepare('DELETE FROM assets WHERE id = ? AND library_id = ?').run(result.assetId, target.libraryId)
      await unlink(copy.abs).catch(() => undefined)
      failTransfer(error)
      throw error
    }
    copy.shellReady = shellReady
    /* 缩略图与文档解析缓存都按库分开存,顺手把源库那份搬到新指纹名下,
       否则目标库要重渲染/重解析一遍,搬完还得等几秒才出图 */
    await adoptThumb(source.root, target.root, copy.row.fingerprint, entry.fingerprint, copy.rel).catch(() => false)
    if (copy.row.format !== 'HTML' || await documentPreviewExists(source.root, copy.row.fingerprint)) {
      await adoptDocumentPreview(source.root, target.root, copy.row.fingerprint, entry.fingerprint).catch(() => false)
    }
    targetIds.push(result.assetId)
    fingerprints.push(entry.fingerprint)
    committed.push(copy)
    if (!move) tickAndReport()
  }

  let keptSource = 0
  if (move) {
    const removed: { fingerprint: string }[] = []
    for (const copy of committed) {
      /* 目标已有同名 shell 时主文件仍留在源库,记录也必须保留,否则文件成孤儿、下次扫描又冒出来 */
      if (copy.fastMode === 'linked' && !copy.shellReady) {
        keptSource++
        continue
      }
      try {
        if (copy.fastMode === 'copied' || copy.fastMode === 'linked') await unlink(copy.sourceAbs)
      } catch {
        keptSource++
        tickAndReport()
        continue
      }
      try {
        source.db.prepare('DELETE FROM assets WHERE id = ? AND library_id = ?').run(copy.row.id, source.libraryId)
      } catch (error) {
        if (copy.fastMode === 'linked') await link(copy.abs, copy.sourceAbs).catch(() => undefined)
        else if (copy.fastMode === 'copied') await copyFile(copy.abs, copy.sourceAbs, constants.COPYFILE_EXCL).catch(() => undefined)
        keptSource++
        failTransfer(error)
        continue
      }
      removed.push({ fingerprint: copy.row.fingerprint })
      tickAndReport()
    }
    const fingerprints = removed.map((row) => row.fingerprint)
    await removeThumbsIfUnused(source.root, source.db, source.libraryId, fingerprints).catch(() => 0)
    for (const fingerprint of fingerprints) {
      await removeDocumentPreviewIfUnused(source.root, source.db, source.libraryId, fingerprint).catch(() => undefined)
    }
    reportProgress(true)
  }

  runtimeLog('transfer-finish', {
    sourceLibraryId: source.libraryId,
    targetLibraryId: target.libraryId,
    transferred: committed.length,
    skipped: skipped + failed,
    keptSource,
    elapsedMs: Date.now() - transferStarted,
    ...transferStats
  })

  return { transferred: committed.length, skipped: skipped + failed, keptSource, targetIds, fingerprints }
}

async function rollbackCopies(
  copies: readonly { abs: string; sourceAbs: string; rel: string; row: AssetRow; fastMode: 'linked' | 'copied' }[],
  db: Database,
  libraryId: number
): Promise<void> {
  for (const copy of copies) {
    await unlink(copy.abs).catch(() => undefined)
    db.prepare('DELETE FROM assets WHERE library_id = ? AND rel_path = ?').run(libraryId, copy.rel)
  }
}

export interface FolderTransferResult extends TransferResult {
  /** 搬空后被摘掉的源目录数量;源文件没删干净时对应目录会保留 */
  removedFolders: number
}

/** 目录下所有文件(相对该目录、正斜杠);库内部目录(.mediahub 等)不算 */
async function listFilesUnder(root: string, relDir: string, prefix = ''): Promise<string[]> {
  const entries = await readdir(join(root, relDir, prefix), { withFileTypes: true }).catch(() => [])
  const files: string[] = []
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      if (!isIgnoredDir(rel)) files.push(...await listFilesUnder(root, relDir, rel))
      continue
    }
    files.push(rel)
  }
  return files
}

function reportFolderPhase(
  phase: string,
  done: number,
  total: number,
  sourceLibraryId: number,
  targetLibraryId: number,
  transferStarted: number,
  onProgress?: TransferProgress
): void {
  runtimeLog('folder-transfer-phase', { sourceLibraryId, targetLibraryId, phase, done, total, elapsedMs: Date.now() - transferStarted })
  if (total > 0) onProgress?.(done, total)
}

/**
 * 文件夹跨库移动:整棵子树搬到目标库,内部结构原样保留(不拍平)。
 *
 * 落点只取文件夹自己的名字(不重建它在源库里的父级路径):`前端UI组件/媒体与画廊`
 * 在目标库里就是 `媒体与画廊`,选了 `destFolder` 就是 `destFolder/媒体与画廊`。
 * `transferAssets` 的目标粒度是「一个文件夹」,所以这里按文件夹分批调用它。
 * 目标库已有同名文件夹时自然合并,同名文件由 `uniqueTarget` 避让成 `名称 (2).ext`。
 *
 * 收尾分三步:先补齐没入库的伴生文件(索引 jsonl、字体、shell…),再摘「真的空了」的源目录。
 * 只搬入库素材的话,源目录会因为剩下这些文件而留成 0 件的空壳,侧栏上白挂一个空文件夹。
 * 目标已存在同名文件时保留源文件 —— 宁可不删,也不覆盖目标里已有的东西。
 */
export async function transferFolderTree(
  source: TransferSide,
  target: TransferSide,
  relPath: string,
  destFolder: string,
  onProgress?: TransferProgress
): Promise<FolderTransferResult> {
  const transferStarted = Date.now()
  runtimeLog('folder-transfer-start', { sourceLibraryId: source.libraryId, targetLibraryId: target.libraryId, relPath, destFolder })
  if (source.libraryId !== target.libraryId) {
    const nested = (outer: string, inner: string): boolean => {
      const relativePath = relative(resolve(outer), resolve(inner))
      return relativePath === '' || (!relativePath.startsWith('..') && !isAbsolute(relativePath))
    }
    if (nested(source.root, target.root) || nested(target.root, source.root)) {
      const error = new Error('两个资源库目录互相嵌套，无法跨库传输素材')
      runtimeLog('folder-transfer-error', { sourceLibraryId: source.libraryId, targetLibraryId: target.libraryId, code: errorCode(error) })
      throw error
    }
  }
  const physical = await listLibraryFolders(source.root)
  if (!physical.includes(relPath)) throw new Error('只能移动资源库中的本地文件夹')
  if (destFolder) await assertLibraryFolder(target.root, destFolder)
  const leaf = relPath.split('/').pop() ?? relPath
  const base = destFolder ? `${destFolder}/${leaf}` : leaf
  const place = (folder: string): string => `${base}${folder.slice(relPath.length)}`
  const subtree = physical
    .filter((item) => item === relPath || item.startsWith(`${relPath}/`))
    .sort((a, b) => a.split('/').length - b.split('/').length)
  const sameVolume = await shareVolume(source.root, target.root)
  /* 分母 = 真会搬走的素材;缺失/回收站里的行侧栏本来就不计数,混进来只会让进度条比选中数大 */
  const rows = source.db
    .prepare(
      `SELECT id, rel_path FROM assets WHERE library_id = ? AND instr(rel_path, ?) = 1
       AND missing = 0 AND deleted_at IS NULL`
    )
    .all(source.libraryId, `${relPath}/`) as { id: number; rel_path: string }[]
  const indexedSourcePaths = new Set(rows.map((row) => row.rel_path.toLowerCase()))
  const indexedTargetPaths = new Set((target.db.prepare('SELECT rel_path FROM assets WHERE library_id = ?').all(target.libraryId) as { rel_path: string }[]).map((row) => row.rel_path.toLowerCase()))
  const unindexedFiles = (await listFilesUnder(source.root, relPath))
    .filter((file) => !indexedSourcePaths.has(`${relPath}/${file}`.toLowerCase()))
  const idsByFolder = new Map<string, number[]>()
  for (const row of rows) {
    const cut = row.rel_path.lastIndexOf('/')
    const folder = cut < 0 ? '' : row.rel_path.slice(0, cut)
    const list = idsByFolder.get(folder)
    if (list) list.push(row.id)
    else idsByFolder.set(folder, [row.id])
  }

  let transferred = 0
  let skipped = 0
  let keptSource = 0
  const targetIds: number[] = []
  const fingerprints: string[] = []
  /* 分母先按清单算死:预热/传输都要按同一把尺子报,进度条才不会来回跳 */
  let done = 0
  const total = [...idsByFolder.values()].reduce((sum, list) => sum + list.length, 0) + unindexedFiles.length
  onProgress?.(0, total)
  for (const folder of subtree) {
    const ids = idsByFolder.get(folder)
    if (!ids || ids.length === 0) continue
    await ensureLibraryFolder(target.root, place(folder))
    const result = await transferAssets(source, target, ids, place(folder), true, (n) => onProgress?.(done + n, total))
    done += ids.length
    transferred += result.transferred
    skipped += result.skipped
    keptSource += result.keptSource
    targetIds.push(...result.targetIds)
    fingerprints.push(...result.fingerprints)
  }

  reportFolderPhase('unindexed', done, total, source.libraryId, target.libraryId, transferStarted, onProgress)
  for (const file of unindexedFiles) {
    const targetRel = `${base}/${file}`
    const sourceAbs = await realPathWithinRoot(source.root, join(source.root, relPath, file))
    if (!sourceAbs) continue
    const destination = join(target.root, targetRel)
    let sourceStat: Awaited<ReturnType<typeof stat>>
    try {
      sourceStat = await stat(sourceAbs)
    } catch (error) {
      runtimeLog('folder-transfer-source-stat-error', { sourceLibraryId: source.libraryId, targetLibraryId: target.libraryId, code: errorCode(error) })
      skipped++
      done++
      onProgress?.(done, total)
      continue
    }
    try {
      await lstat(destination)
      runtimeLog('folder-transfer-target-conflict', { sourceLibraryId: source.libraryId, targetLibraryId: target.libraryId })
      skipped++
      done++
      onProgress?.(done, total)
      continue
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        skipped++
        done++
        onProgress?.(done, total)
        runtimeLog('folder-transfer-target-stat-error', { sourceLibraryId: source.libraryId, targetLibraryId: target.libraryId, code: errorCode(error) })
        continue
      }
    }
    await ensureLibraryFolder(target.root, dirname(targetRel).replace(/\\/g, '/')).catch(() => undefined)
    try {
      await moveOrCopy(sourceAbs, destination, sameVolume)
      await unlink(sourceAbs)
      done++
      onProgress?.(done, total)
    } catch (error) {
      skipped++
      done++
      onProgress?.(done, total)
      if (errorCode(error) !== 'EEXIST') runtimeLog('folder-transfer-unindexed-error', { sourceLibraryId: source.libraryId, targetLibraryId: target.libraryId, code: errorCode(error), elapsedMs: Date.now() - transferStarted })
    }
  }

  let removedFolders = 0
  for (const folder of [...subtree].sort((a, b) => b.split('/').length - a.split('/').length)) {
    if (await removeFolderIfEmpty(source.root, folder)) removedFolders++
  }
  /* 文件夹自己搬走了,源库里的父级可能就空了:一路往上摘,库根不动 */
  removedFolders += await removeEmptyFolderChain(source.root, relPath.split('/').slice(0, -1).join('/'))
  runtimeLog('folder-transfer-finish', { sourceLibraryId: source.libraryId, targetLibraryId: target.libraryId, transferred, skipped, keptSource, removedFolders, elapsedMs: Date.now() - transferStarted })
  return { transferred, skipped, keptSource, targetIds, fingerprints, removedFolders }
}
