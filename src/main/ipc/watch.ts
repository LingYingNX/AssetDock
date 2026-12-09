import { existsSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { scanLibrary } from '../services/scan'
import type { ScanEntry, ScanUpsertResult } from '../services/store'
import { probeVideo } from '../services/videoMeta'
import { refreshPalettes } from '../services/palette'
import {
  deleteLiveAssetsByIds, liveAssetsWithUserMetadata, setAssetMissing, getAppState, getLibrary, getOpenTabs, updateAsset, upsertScanned
} from '../services/store'
import { classifyReconcileMiss } from '../services/reconcile'
import { adoptLibraryRows, hasLibDb, migrateLibrary } from '../services/libraryDb'
import { collectOrphanThumbs, pruneMissingThumbs } from '../services/thumbs'
import { collectOrphanDocumentPreviews } from '../services/documentPreview'
import { collectOrphanAiPreviews } from '../services/aiPreview'
import { collectOrphanImagePreviews } from '../services/imagePreview'
import { collectOrphanTranscodes } from '../services/transcode'
import { watchLibrary, type FSWatcher } from '../services/watch'
import { migrateLegacySources } from '../services/legacySourceMigration'
import { send } from '../events'
import { getDb } from '../services/db'
import { absPathFor, libRootOf, releaseScope, scopeFor } from './context'
import { queuePaletteRefresh, queueThumbWarmup } from './thumbs'
import { invalidateFolderList } from './folderListCache'
import { errorCode, runtimeLog } from '../services/runtimeLog'

/* ---------- WatchManager:watcher 生命周期显式收敛(S1-1) ---------- */

class WatchManager {
  private watchers = new Map<string, FSWatcher>()
  private releases = new Map<string, () => void>()

  get(key: string): FSWatcher | undefined {
    return this.watchers.get(key)
  }

  set(key: string, w: FSWatcher, release?: () => void): void {
    this.watchers.set(key, w)
    if (release) this.releases.set(key, release)
    else this.releases.delete(key)
  }

  async close(key: string): Promise<void> {
    const w = this.watchers.get(key)
    const release = this.releases.get(key)
    this.watchers.delete(key)
    this.releases.delete(key)
    if (w) await w.close().catch(() => undefined)
    release?.()
  }
}

export const watchManager = new WatchManager()

/**
 * Windows 上 chokidar 对子目录持有句柄,目录 rename 会被拒绝为 EPERM。
 * 文件操作期间必须暂停整库监听,完成后再按磁盘现状重挂。并发操作按库串行,
 * 否则后一个窗口会先重挂监听,把前一个窗口的 rename 继续挡住。
 */
const watcherGates = new Map<string, Promise<void>>()
export async function withoutRootWatcher<T>(libraryId: number, root: string, run: () => Promise<T>): Promise<T> {
  const key = `${libraryId}:root`
  const previous = watcherGates.get(key) ?? Promise.resolve()
  let release = (): void => {}
  const gate = new Promise<void>((resolve) => { release = resolve })
  const tail = previous.then(() => gate)
  watcherGates.set(key, tail)
  await previous
  try {
    const wasWatching = !!watchManager.get(key)
    if (wasWatching) await watchManager.close(key)
    try {
      return await run()
    } finally {
      if (wasWatching) attachRootWatcher(libraryId, root)
    }
  } finally {
    release()
    if (watcherGates.get(key) === tail) watcherGates.delete(key)
  }
}

/** 启动/迁移失败清单,渲染层经 library:takeMigrationFailures 取走;S3-8 环形缓冲 100 条防无界增长 */
const MIGRATION_FAILURES_MAX = 100
export const migrationFailures: string[] = []
function recordMigrationFailure(name: string, error?: unknown): void {
  runtimeLog('library-migration-failed', { name, code: errorCode(error) })
  if (!migrationFailures.includes(name)) migrationFailures.push(name)
  if (migrationFailures.length > MIGRATION_FAILURES_MAX) migrationFailures.splice(0, migrationFailures.length - MIGRATION_FAILURES_MAX)
}

function rootCallbacks(libraryId: number, db: () => import('better-sqlite3').Database): {
  onAdded: (id: number | null) => void
  onChanged: (assetId: number | null) => void
  onMissing: (rel: string) => void
} {
  // S1-7:watcher 事件尽量携带资产 id 走增量;查不到 id(刚删除/未知)退全量
  const delta = (assetId: number | null | undefined): void => {
    if (typeof assetId === 'number' && assetId > 0) {
      send('assets:changed', { libraryId, assetIds: [assetId] })
    } else {
      // 全量事件含目录增删改名:目录树缓存必须一起失效,否则侧边栏显示旧树
      invalidateFolderList(libraryId)
      send('assets:changed', { libraryId })
    }
  }
  return {
    onAdded: (id) => {
      const row = typeof id === 'number'
        ? db().prepare('SELECT fingerprint FROM assets WHERE library_id = ? AND id = ?').get(libraryId, id) as
            | { fingerprint: string }
            | undefined
        : undefined
      if (row?.fingerprint) queueThumbWarmup(libraryId, [row.fingerprint])
      else queueThumbWarmup(libraryId)
      delta(id)
    },
    onChanged: (id) => delta(id),
    onMissing: (rel) => {
      const row = db().prepare('SELECT id FROM assets WHERE library_id = ? AND rel_path = ?').get(libraryId, rel) as
        | { id: number }
        | undefined
      if (row) {
        send('assets:changed', { libraryId, assetIds: [row.id] })
      } else {
        send('assets:changed', { libraryId })
      }
    }
  }
}

export function attachRootWatcher(libraryId: number, root: string): void {
  const key = `${libraryId}:root`
  if (watchManager.get(key)) return
  const s = scopeFor(libraryId)
  if (!s) return
  // watcher 在存活期间长期持有库 db 回调,引用计数保证句柄不被 LRU 驱逐;
  // close 时由 WatchManager 释放,移除/重定位后不再留下无法回收的句柄。
  try {
    const w = watchLibrary(
      s.db,
      libraryId,
      root,
      rootCallbacks(libraryId, () => s.db)
    )
    // close 时释放本次 scopeFor 的引用,否则移除/重定位后句柄永远无法被 LRU 收回
    watchManager.set(key, w, () => releaseScope(s))
  } catch (error) {
    releaseScope(s)
    throw error
  }
}

export async function scanLibraryContents(libraryId: number): Promise<void> {
  const s = scopeFor(libraryId)
  if (!s) return
  try {
    const results: ScanUpsertResult[] = []
    const entries = await scanLibrary(
      s.libPath,
      (done) => send('library:scan', { libraryId, done, phase: 'scanning' }),
      (rel, error) => {
        console.error('[scan] read failed', rel, error)
      },
      (batch) => {
        const batchResults = upsertScanned(s.db, libraryId, batch)
        results.push(...batchResults)
        const changed = batchResults
          .filter((result) => result.action !== 'unchanged')
          .map((result) => result.assetId)
        if (changed.length > 0) send('assets:changed', { libraryId, assetIds: changed })
      }
    )
    const scanErrors = (entries as ScanEntry[] & { __errors?: number }).__errors ?? 0
    const added = results.filter((result) => result.action === 'added').length
    send('library:scan', { libraryId, done: entries.length, phase: 'done', added, ...(scanErrors > 0 ? { errors: scanErrors } : {}) })
    queuePaletteRefresh(s, libraryId, entries, results)
  } finally {
    releaseScope(s)
  }
  queueThumbWarmup(libraryId)
}

function autoSyncEnabled(): boolean {
  try {
    const preferences = JSON.parse(getAppState(getDb(), 'preferences') ?? '{}') as { autoSync?: unknown }
    return preferences.autoSync !== false
  } catch {
    return true
  }
}

/** 已排队对账的库:watcher 已覆盖运行期变更,每个库每次启动只需要补一次关闭期间的差异 */
const reconciledLibraries = new Set<number>()
/** 让首屏 folders/assets 请求先落地:对账要全库 stat,抢在前面会让侧边栏空白好几秒 */
const RECONCILE_DELAY_MS = 15000
/** 首屏列表和缩略图优先:chokidar 首轮遍历/缓存对账会占满磁盘,等交互稳定后再挂 */
const WATCHER_ATTACH_DELAY_MS = 10000
const THUMB_WARMUP_DELAY_MS = 15000

/** 启动对账：静默重扫资源库根目录，幂等更新新增与缺失素材。 */
async function reconcileRoot(libraryId: number, root: string): Promise<void> {
  const current = getLibrary(getDb(), libraryId)
  /* 延迟对账期间库可能被移除/重定位;路径不符时不能把旧根的素材写进新库 */
  if (!current || current.path !== root) return
  /* 根目录本身不可用(移动盘未挂载、网络盘离线)时不能把整库当成外部删除 */
  if (!existsSync(root)) return
  const s = scopeFor(libraryId)
  if (!s) return
  try {
    // 对账只需要发现新增/变化/缺失;未变文件只 stat,不再逐个读 64KB 算指纹、跑 sharp 探测。
    // 否则每次启动都是全库重扫,在机械盘上会把首屏数据请求拖到几十秒。
    const knownRows = s.db
      .prepare('SELECT id, rel_path, size_bytes, mtime_ms, fingerprint, missing FROM assets WHERE library_id = ? AND deleted_at IS NULL')
      .all(libraryId) as { id: number; rel_path: string; size_bytes: number; mtime_ms: number; fingerprint: string; missing: number }[]
    const known = new Map(knownRows.map((row) => [
      row.rel_path,
      { sizeBytes: row.size_bytes, mtimeMs: row.mtime_ms, fingerprint: row.fingerprint }
    ]))
    const entries = await scanLibrary(root, undefined, undefined, undefined, known)
    let changed = 0
    const changedIds: number[] = []
    if (entries.length > 0) {
      const results = upsertScanned(s.db, libraryId, entries)
      queuePaletteRefresh(s, libraryId, entries, results)
      for (const result of results) {
        if (result.action === 'unchanged') continue
        changed++
        changedIds.push(result.assetId)
      }
    }
    const onDisk = new Set(entries.map((entry) => entry.relPath))
    const notOnDisk = knownRows.filter((row) => !onDisk.has(row.rel_path))
    const trulyMissing: typeof knownRows = []
    /* 扫描失败但 stat 仍能摸到的文件不算缺失;只有 ENOENT 才按外部删除处理。 */
    for (let i = 0; i < notOnDisk.length; i += 32) {
      const batch = notOnDisk.slice(i, i + 32)
      const checks = await Promise.all(batch.map(async (row) => {
        const error = await stat(absPathFor(s, row.rel_path))
          .then(() => null, (reason: NodeJS.ErrnoException) => reason)
        return { row, action: classifyReconcileMiss(error) }
      }))
      for (const { row, action } of checks) {
        if (action === 'keep') continue
        if (action === 'delete') {
          trulyMissing.push(row)
        } else if (!row.missing && setAssetMissing(s.db, libraryId, row.rel_path, true)) {
          changed++
          changedIds.push(row.id)
        }
      }
    }
    /* 外部删除清理只删没有用户元数据的行;有标签/评分/备注的保留为缺失,避免误删后无法恢复。 */
    const withUserMetadata = liveAssetsWithUserMetadata(s.db, libraryId, trulyMissing.map((row) => row.id))
    const deletable = trulyMissing.filter((row) => !withUserMetadata.has(row.id))
    for (const row of trulyMissing) {
      if (withUserMetadata.has(row.id) && !row.missing && setAssetMissing(s.db, libraryId, row.rel_path, true)) {
        changed++
        changedIds.push(row.id)
      }
    }
    const deletedFingerprints: string[] = []
    if (deletable.length > 0) {
      deleteLiveAssetsByIds(s.db, libraryId, deletable.map((row) => row.id))
      for (const row of deletable) {
        changed++
        changedIds.push(row.id)
        deletedFingerprints.push(row.fingerprint)
      }
      runtimeLog('assets-reconcile-deleted', { libraryId, deleted: deletable.length })
    }
    if (changed > 0) {
      queueThumbWarmup(libraryId)
      invalidateFolderList(libraryId)
      // 带上 id 走增量合并:全量重拉 4 万行会让用户在看素材时白卡一秒。
      // 变化面很大时(首次扫描/整库搬迁)一次拉几千行不如整表重发,仍退回全量。
      if (changedIds.length > 500) send('assets:changed', { libraryId })
      else send('assets:changed', { libraryId, assetIds: changedIds })
    }
    if (deletedFingerprints.length > 0) {
      const live = new Set(
        (s.db.prepare('SELECT fingerprint FROM assets WHERE library_id = ? AND deleted_at IS NULL')
          .all(libraryId) as { fingerprint: string }[]).map((row) => row.fingerprint)
      )
      await Promise.all([
        collectOrphanThumbs(s.libPath, live),
        collectOrphanDocumentPreviews(s.libPath, live),
        collectOrphanAiPreviews(s.libPath, live),
        collectOrphanImagePreviews(s.libPath, live),
        collectOrphanTranscodes(s.libPath, live)
      ]).catch(() => undefined)
    }
    // 对账会补上监听空档期的目录变化:缓存一律作废,下次读树重新遍历
    invalidateFolderList(libraryId)
  } catch {
    /* 对账失败不阻塞启动 */
  } finally {
    releaseScope(s)
  }
}

export function reconcileWhenOpened(libraryId: number): void {
  if (!autoSyncEnabled() || reconciledLibraries.has(libraryId)) return
  const root = libRootOf(libraryId)
  if (!root) return
  reconciledLibraries.add(libraryId)
  // 原先每次切换标签页都全库 stat,27k 素材会把文件夹树拖到秒级才出现;
  // 每个库每次启动只补一次关闭期间的差异,并且等首屏读盘完成后再跑。
  const timer = setTimeout(() => {
    if (!autoSyncEnabled()) return
    void reconcileRoot(libraryId, root)
  }, RECONCILE_DELAY_MS)
  timer.unref?.()
}

/** 旧记录补齐:视频缺 codec/fps 的行重探一次(并发池限流,防止大库一次性 spawn 大量 ffprobe) */
async function enrichMissingMeta(libraryId: number): Promise<void> {
  const s = scopeFor(libraryId)
  if (!s) return
  try {
    const rows = s.db
      .prepare(
        `SELECT id, rel_path FROM assets
         WHERE library_id = ? AND missing = 0 AND deleted_at IS NULL AND type = 'video' AND codec IS NULL`
      )
      .all(libraryId) as { id: number; rel_path: string }[]
    if (rows.length === 0) return
    // 有界并发:每批 PROBE_CONCURRENCY 个,全批完成再取下一批(探针是子进程,过并发只会挤爆 IO)
    const PROBE_CONCURRENCY = 4
    for (let i = 0; i < rows.length; i += PROBE_CONCURRENCY) {
      await Promise.all(rows.slice(i, i + PROBE_CONCURRENCY).map(async (r) => {
        const m = await probeVideo(absPathFor(s, r.rel_path))
        updateAsset(s.db, libraryId, r.id, { codec: m.codec ?? null, fps: m.fps ?? null, width: m.width, height: m.height, duration: m.duration })
      }))
    }
    send('assets:changed', { libraryId })
  } finally {
    releaseScope(s)
  }
}

/** 主色补齐:历史图片 palette 为空的行按原文件补抽一次(串行后台,不阻塞启动) */
async function enrichMissingPalette(libraryId: number): Promise<void> {
  const s = scopeFor(libraryId)
  if (!s) return
  try {
    const changedIds: number[] = []
    await refreshPalettes(s.db, libraryId, s.libPath, {
      onProgress: (_done, assetId) => {
        changedIds.push(assetId)
        if (changedIds.length >= 50) send('assets:changed', { libraryId, assetIds: changedIds.splice(0) })
      }
    })
    if (changedIds.length > 0) send('assets:changed', { libraryId, assetIds: changedIds })
  } finally {
    releaseScope(s)
  }
}

/**
 * 库首次被打开时的存储准备:旧库迁移 + 携带副本的 library_id 重挂。
 * 保持同步,让紧随其后的 folders/assets IPC 在同一主进程事件循环里看到已迁移的库。
 */
const preparedLibraries = new Set<number>()

export function prepareLibrary(libraryId: number): boolean {
  const lib = getLibrary(getDb(), libraryId)
  if (!lib || !existsSync(lib.path)) return false
  if (preparedLibraries.has(libraryId)) return hasLibDb(lib.path)
  try {
    migrateLibrary(getDb(), lib)
    if (!hasLibDb(lib.path)) return false
    adoptLibraryRows(lib)
    preparedLibraries.add(libraryId)
    return true
  } catch (error) {
    recordMigrationFailure(lib.name, error)
    return false
  }
}

const STARTUP_AT = Date.now()
const maintenanceStarted = new Set<number>()
const maintenanceTimers = new Map<number, NodeJS.Timeout>()

/** 库被移除/重定位后清掉 id 级缓存,避免复用同一 id 时命中旧库的迁移与维护状态。 */
export function resetLibraryRuntimeState(libraryId: number): void {
  preparedLibraries.delete(libraryId)
  reconciledLibraries.delete(libraryId)
  maintenanceStarted.delete(libraryId)
  const timer = maintenanceTimers.get(libraryId)
  if (timer) {
    clearTimeout(timer)
    maintenanceTimers.delete(libraryId)
  }
}

function runLibraryMaintenance(libraryId: number): void {
  const lib = getLibrary(getDb(), libraryId)
  if (!lib || !existsSync(lib.path)) return
  runtimeLog('library-maintenance-start', { libraryId })
  attachRootWatcher(libraryId, lib.path)
  // 缩略图对账:剔除清单里的失效条目、清理不再被引用的残留文件(含旧尺寸)
  void (async () => {
    const s = scopeFor(libraryId)
    if (!s) return
    try {
      await pruneMissingThumbs(s.libPath).catch(() => undefined)
      const live = new Set(
        (s.db.prepare('SELECT fingerprint FROM assets WHERE library_id = ? AND deleted_at IS NULL').all(libraryId) as { fingerprint: string }[])
          .map((row) => row.fingerprint)
      )
      await collectOrphanThumbs(s.libPath, live).catch(() => undefined)
      await collectOrphanDocumentPreviews(s.libPath, live).catch(() => undefined)
      await collectOrphanAiPreviews(s.libPath, live).catch(() => undefined)
      await collectOrphanImagePreviews(s.libPath, live).catch(() => undefined)
      await collectOrphanTranscodes(s.libPath, live).catch(() => undefined)
      await migrateLegacySources(s.db, libraryId, s.libPath)
    } catch (error) {
      recordMigrationFailure(lib.name, error)
    } finally {
      releaseScope(s)
    }
  })()
  void enrichMissingMeta(libraryId)
  const warmup = setTimeout(() => queueThumbWarmup(libraryId), THUMB_WARMUP_DELAY_MS)
  warmup.unref?.()
  void enrichMissingPalette(libraryId)
}

/**
 * 只给真正打开的库挂 watcher/预热。应用启动后的前 5 秒统一让给首屏读盘;
 * 其它库等用户第一次切过去时再走同一条入口,期间的磁盘变化由 reconcile 补齐。
 */
export function startLibraryMaintenance(libraryId: number, delayMs = 0): void {
  if (maintenanceStarted.has(libraryId) || maintenanceTimers.has(libraryId)) return
  const lib = getLibrary(getDb(), libraryId)
  if (!lib || !existsSync(lib.path)) return
  const wait = Math.max(0, delayMs, WATCHER_ATTACH_DELAY_MS - (Date.now() - STARTUP_AT))
  const run = (): void => {
    maintenanceTimers.delete(libraryId)
    if (maintenanceStarted.has(libraryId)) return
    maintenanceStarted.add(libraryId)
    runLibraryMaintenance(libraryId)
  }
  if (wait <= 0) {
    run()
    return
  }
  const timer = setTimeout(run, wait)
  timer.unref?.()
  maintenanceTimers.set(libraryId, timer)
}

/**
 * 启动入口只做两件事:迁移所有库(便携库契约),给当前激活库排后台维护。
 * 窗口已先创建,这里的迁移不再挡住首帧。
 */
export async function attachWatchersFor(libraries: { id: number; path: string; name: string }[]): Promise<void> {
  const global = getDb()
  const failed: string[] = []
  for (const l of libraries) {
    // 根目录已被用户删除:不要在这里迁移(迁移会 mkdir 重建目录,等于把丢失的库"救活"成空库)。
    // 交给渲染层启动闸门去重新定位/重建/移除。
    if (!existsSync(l.path)) continue
    try {
      migrateLibrary(global, l)
    } catch (error) {
      runtimeLog('library-migrate-failed', { libraryId: l.id, code: errorCode(error) })
      failed.push(l.name) // 回退全局库继续使用
    }
    // 一次只迁移一个库,给首屏 IPC 留出回包机会;窗口已经显示,不能一条长任务压住事件循环。
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  migrationFailures.push(...failed.slice(0, Math.max(0, MIGRATION_FAILURES_MAX - migrationFailures.length)))

  const activeId = Number(getAppState(global, 'activeTabLibrary'))
  const open = getOpenTabs(global)
  const active = libraries.find((l) => l.id === activeId)
    ?? libraries.find((l) => l.id === open[0]?.libraryId)
  if (active) startLibraryMaintenance(active.id)
}
