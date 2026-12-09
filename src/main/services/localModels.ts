import { app } from 'electron'
import { constants } from 'node:fs'
import { access, cp, mkdir, rename, rm, stat, statfs } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { getDb } from './db'
import { getAppState, setAppState } from './store'
import { downloadModelFiles } from './modelDownload'
import {
  isLocalModelId,
  isLocalModelSource,
  localModelSourceHost,
  LOCAL_MODEL_DEFINITIONS,
  type LocalModelActionResult,
  type LocalModelDefinition,
  type LocalModelId,
  type LocalModelInfo,
  type LocalModelProgressPayload,
  type LocalModelsDefault,
  type LocalModelsView,
  type LocalModelsViewResult,
  type LocalModelStatus,
  type LocalModelSource
} from '../../shared/localModels'

const LOCAL_MODELS_KEY = 'localModels'
const SPACE_RESERVE_BYTES = 128 * 1024 * 1024

interface LocalModelsConfig {
  dir: string
  defaultModel: LocalModelsDefault
  source: LocalModelSource
}

interface ModelScan {
  downloadedBytes: number
  status: 'missing' | 'partial' | 'installed'
}

interface ActiveDownload {
  id: LocalModelId
  controller: AbortController
  downloadedBytes: number
  speedBytesPerSecond: number
  currentFile?: string
  lastEmitAt: number
  lastBytes: number
  lastTime: number
  onProgress: (progress: LocalModelProgressPayload) => void
}

let active: ActiveDownload | null = null
/** 启动中标志:active 要等扫描/空间检查完成后才赋值,双击时靠它同步挡住第二次调用。 */
let downloadStarting = false
const lastErrors = new Map<LocalModelId, string>()

function defaultModelsDir(): string {
  const testDir = !app.isPackaged ? process.env.MEDIAHUB_TEST_MODELS_DIR : undefined
  if (testDir) return resolve(testDir)
  const base = app.isPackaged ? dirname(app.getPath('exe')) : app.getAppPath()
  return join(base, 'models')
}

function readConfig(): LocalModelsConfig {
  const raw = getAppState(getDb(), LOCAL_MODELS_KEY)
  const fallback: LocalModelsConfig = {
    dir: defaultModelsDir(),
    defaultModel: 'cloud',
    source: 'huggingface'
  }
  if (!raw) return fallback
  try {
    const value = JSON.parse(raw) as {
      dir?: unknown
      defaultModel?: unknown
      source?: unknown
    }
    const dir = typeof value.dir === 'string' && value.dir.trim() && isAbsolute(value.dir)
      ? value.dir
      : fallback.dir
    const defaultModel = value.defaultModel === 'cloud'
      ? 'cloud'
      : isLocalModelId(value.defaultModel)
        ? value.defaultModel
        : fallback.defaultModel
    return {
      dir,
      defaultModel,
      source: isLocalModelSource(value.source) ? value.source : fallback.source
    }
  } catch {
    return fallback
  }
}

function writeConfig(config: LocalModelsConfig): void {
  setAppState(getDb(), LOCAL_MODELS_KEY, JSON.stringify(config))
}

let legacyMigration: Promise<void> | null = null

/**
 * 旧版本把模型放在 userData/models;首次升级时搬到安装目录,避免默认模型失效。
 * 失败或正在下载时保留旧目录,不删源文件。
 */
export function migrateLegacyModelsDir(): Promise<void> {
  legacyMigration ??= runLegacyModelsMigration()
  return legacyMigration
}

async function runLegacyModelsMigration(): Promise<void> {
  if (active) return
  const legacy = join(app.getPath('userData'), 'models')
  const next = defaultModelsDir()
  if (resolve(legacy) === resolve(next)) return
  const config = readConfig()
  if (resolve(config.dir) !== resolve(legacy)) return
  const legacyInfo = await stat(legacy).catch(() => null)
  if (!legacyInfo?.isDirectory()) return
  const nextInfo = await stat(next).catch(() => null)
  if (nextInfo) {
    writeConfig({ ...config, dir: next })
    return
  }
  const staging = `${next}.migrating`
  try {
    await mkdir(dirname(next), { recursive: true })
    await rm(staging, { recursive: true, force: true })
    await cp(legacy, staging, { recursive: true })
    await rename(staging, next)
    writeConfig({ ...config, dir: next })
    await rm(legacy, { recursive: true, force: true }).catch(() => {})
  } catch {
    await rm(staging, { recursive: true, force: true }).catch(() => {})
  }
}

function normalizeDefinition(raw: unknown): LocalModelDefinition | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as {
    id?: unknown
    name?: unknown
    description?: unknown
    repo?: unknown
    revision?: unknown
    files?: unknown
  }
  if (!isLocalModelId(value.id) || typeof value.repo !== 'string' || !value.repo.trim()) return null
  if (!Array.isArray(value.files)) return null
  const files = value.files.flatMap((file) => {
    if (!file || typeof file !== 'object') return []
    const item = file as { path?: unknown; size?: unknown }
    if (typeof item.path !== 'string' || !item.path.trim()) return []
    if (!Number.isFinite(item.size) || Number(item.size) <= 0) return []
    return [{ path: item.path, size: Number(item.size) }]
  })
  if (files.length === 0) return null
  return {
    id: value.id,
    name: typeof value.name === 'string' && value.name.trim() ? value.name : value.id,
    description: typeof value.description === 'string' ? value.description : '',
    repo: value.repo,
    revision: typeof value.revision === 'string' && value.revision.trim() ? value.revision : 'main',
    files,
    sizeBytes: files.reduce((sum, file) => sum + file.size, 0)
  }
}

function localDefinitions(): LocalModelDefinition[] {
  const override = process.env.MEDIAHUB_TEST_LOCAL_MODELS
  if (!app.isPackaged && override) {
    try {
      const parsed = JSON.parse(readFileSync(override, 'utf8')) as unknown
      if (Array.isArray(parsed)) {
        const definitions = parsed.map(normalizeDefinition).filter((item): item is LocalModelDefinition => Boolean(item))
        if (definitions.length > 0) return definitions
      }
    } catch {
      /* 测试清单损坏时回落到正式清单 */
    }
  }
  return LOCAL_MODEL_DEFINITIONS
}

function definitionFor(id: LocalModelId): LocalModelDefinition | null {
  return localDefinitions().find((model) => model.id === id) ?? null
}

function safeModelFile(root: string, id: LocalModelId, relativePath: string): string {
  if (!relativePath || isAbsolute(relativePath)) throw new Error(`模型文件路径无效：${relativePath}`)
  const target = join(root, id, relativePath)
  const rel = relative(root, target)
  if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`)) {
    throw new Error(`模型文件路径越界：${relativePath}`)
  }
  return target
}

async function fileSize(path: string): Promise<number | null> {
  try {
    return (await stat(path)).size
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

async function scanModel(def: LocalModelDefinition, root: string): Promise<ModelScan> {
  let downloadedBytes = 0
  let allFinal = true
  for (const file of def.files) {
    const finalPath = safeModelFile(root, def.id, file.path)
    const finalSize = await fileSize(finalPath)
    if (finalSize === file.size) {
      downloadedBytes += file.size
      continue
    }
    allFinal = false
    const partSize = await fileSize(`${finalPath}.part`)
    if (partSize != null) downloadedBytes += Math.min(partSize, file.size)
  }
  return {
    downloadedBytes,
    status: allFinal ? 'installed' : downloadedBytes > 0 ? 'partial' : 'missing'
  }
}

async function freeBytes(dir: string): Promise<number> {
  try {
    await mkdir(dir, { recursive: true })
    const info = await statfs(dir)
    return Number(info.bavail) * Number(info.bsize)
  } catch {
    return 0
  }
}

function modelUrl(def: LocalModelDefinition, source: LocalModelSource, path: string): string {
  const host =
    !app.isPackaged && process.env.MEDIAHUB_TEST_HF_BASE
      ? process.env.MEDIAHUB_TEST_HF_BASE
      : localModelSourceHost(source)
  const encodedPath = path.split('/').map((part) => encodeURIComponent(part)).join('/')
  return `${host.replace(/\/+$/, '')}/${def.repo}/resolve/${def.revision}/${encodedPath}?download=true`
}

function emit(
  id: LocalModelId,
  totalBytes: number,
  downloadedBytes: number,
  status: LocalModelStatus,
  speedBytesPerSecond: number,
  file: string | undefined,
  error: string | undefined,
  onProgress: (progress: LocalModelProgressPayload) => void
): void {
  onProgress({
    id,
    status,
    downloadedBytes,
    totalBytes,
    speedBytesPerSecond,
    file,
    error
  })
}

function infoFor(def: LocalModelDefinition, scan: ModelScan, activeInfo?: ActiveDownload): LocalModelInfo {
  const error = lastErrors.get(def.id)
  const status: LocalModelStatus = activeInfo
    ? 'downloading'
    : scan.status === 'installed'
      ? 'installed'
      : error
        ? 'error'
        : scan.status
  return {
    id: def.id,
    name: def.name,
    description: def.description,
    repo: def.repo,
    sizeBytes: def.sizeBytes,
    status,
    downloadedBytes: activeInfo?.downloadedBytes ?? scan.downloadedBytes,
    speedBytesPerSecond: activeInfo?.speedBytesPerSecond ?? 0,
    error: status === 'error' ? error : undefined
  }
}

export async function getLocalModelsView(): Promise<LocalModelsView> {
  await migrateLegacyModelsDir()
  const config = readConfig()
  const definitions = localDefinitions()
  const scans = await Promise.all(definitions.map((def) => scanModel(def, config.dir)))
  const models = definitions.map((def, index) => infoFor(
    def,
    scans[index],
    active?.id === def.id ? active : undefined
  ))
  return {
    defaultModel: config.defaultModel,
    source: config.source,
    models
  }
}

export function getDefaultLocalModel(): LocalModelsDefault {
  return readConfig().defaultModel
}

export function getLocalModelsDir(): string {
  return readConfig().dir
}

export async function localModelDir(id: LocalModelId): Promise<string | null> {
  const def = definitionFor(id)
  if (!def) return null
  const config = readConfig()
  const scan = await scanModel(def, config.dir)
  return scan.status === 'installed' ? join(config.dir, id) : null
}

export async function ensureLocalModelsDir(): Promise<string> {
  await migrateLegacyModelsDir()
  const config = readConfig()
  await mkdir(config.dir, { recursive: true })
  return config.dir
}

export async function startLocalModelDownload(
  id: LocalModelId,
  onProgress: (progress: LocalModelProgressPayload) => void
): Promise<LocalModelActionResult> {
  /* 同步占位:scanModel/freeBytes 都是 await,只靠下面赋值的 active 挡不住双击的第二次调用。 */
  if (downloadStarting || active) return { ok: false, error: '请等待当前模型下载完成' }
  downloadStarting = true
  try {
    await migrateLegacyModelsDir()
    if (!isLocalModelId(id)) return { ok: false, error: '未知的本地模型' }
    const def = definitionFor(id)
    if (!def) return { ok: false, error: '模型定义不存在' }
    const config = readConfig()
    const scan = await scanModel(def, config.dir)
    if (scan.status === 'installed') return { ok: false, error: '模型已安装' }

    const free = await freeBytes(config.dir)
    const remaining = def.sizeBytes - scan.downloadedBytes
    if (free > 0 && free < remaining + SPACE_RESERVE_BYTES) {
      return { ok: false, error: '磁盘空间不足，请更换模型存储目录' }
    }

    const controller = new AbortController()
    const now = Date.now()
    active = {
      id,
      controller,
      downloadedBytes: scan.downloadedBytes,
      speedBytesPerSecond: 0,
      lastEmitAt: 0,
      lastBytes: scan.downloadedBytes,
      lastTime: now,
      onProgress
    }
    lastErrors.delete(id)
    emit(id, def.sizeBytes, scan.downloadedBytes, 'downloading', 0, undefined, undefined, onProgress)

    void (async () => {
      try {
        await downloadModelFiles({
          destDir: join(config.dir, id),
          files: def.files,
          urlForFile: (path) => modelUrl(def, config.source, path),
          signal: controller.signal,
          headers: {
            'User-Agent': `AssetDock/${app.getVersion()} model-downloader`
          },
          onProgress: (progress) => {
            if (!active || active.id !== id) return
            active.downloadedBytes = progress.downloadedBytes
            active.currentFile = progress.currentFile
            if (!progress.currentFile) return
            const time = Date.now()
            const deltaSeconds = (time - active.lastTime) / 1000
            if (deltaSeconds < 0.25) return
            const instant = Math.max(0, (progress.downloadedBytes - active.lastBytes) / deltaSeconds)
            active.speedBytesPerSecond = active.speedBytesPerSecond > 0
              ? active.speedBytesPerSecond * 0.65 + instant * 0.35
              : instant
            active.lastTime = time
            active.lastBytes = progress.downloadedBytes
            active.lastEmitAt = time
            emit(
              id,
              def.sizeBytes,
              progress.downloadedBytes,
              'downloading',
              active.speedBytesPerSecond,
              progress.currentFile,
              undefined,
              onProgress
            )
          }
        })
        if (!active || active.id !== id) return
        active = null
        lastErrors.delete(id)
        emit(id, def.sizeBytes, def.sizeBytes, 'installed', 0, undefined, undefined, onProgress)
      } catch (error) {
        const timedOut = error instanceof Error && error.name === 'TimeoutError'
        const aborted = controller.signal.aborted && !timedOut
        const downloadedBytes = active?.downloadedBytes ?? scan.downloadedBytes
        active = null
        if (aborted) {
          emit(id, def.sizeBytes, downloadedBytes, 'partial', 0, undefined, undefined, onProgress)
          return
        }
        const message = error instanceof Error ? error.message : '下载失败'
        lastErrors.set(id, message)
        emit(id, def.sizeBytes, downloadedBytes, 'error', 0, undefined, message, onProgress)
      }
    })()

    return { ok: true }
  } finally {
    downloadStarting = false
  }
}

export function cancelLocalModelDownload(id: LocalModelId): LocalModelActionResult {
  if (!active || active.id !== id) return { ok: false, error: '该模型未在下载' }
  active.controller.abort()
  return { ok: true }
}

export async function setLocalDefault(value: unknown): Promise<LocalModelsViewResult> {
  await migrateLegacyModelsDir()
  if (value !== 'cloud' && !isLocalModelId(value)) return { ok: false, error: '默认模型无效' }
  if (isLocalModelId(value)) {
    const def = definitionFor(value)
    if (!def) return { ok: false, error: '模型定义不存在' }
    const scan = await scanModel(def, readConfig().dir)
    if (scan.status !== 'installed') return { ok: false, error: '请先下载完成该模型' }
  }
  const config = readConfig()
  writeConfig({ ...config, defaultModel: value })
  return { ok: true, view: await getLocalModelsView() }
}

export async function setLocalSource(value: unknown): Promise<LocalModelsViewResult> {
  await migrateLegacyModelsDir()
  if (!isLocalModelSource(value)) return { ok: false, error: '下载源无效' }
  if (active) return { ok: false, error: '下载中不能切换下载源' }
  const config = readConfig()
  writeConfig({ ...config, source: value })
  return { ok: true, view: await getLocalModelsView() }
}

export async function setLocalModelsDir(path: unknown): Promise<LocalModelsViewResult> {
  await migrateLegacyModelsDir()
  if (typeof path !== 'string' || !path.trim()) return { ok: false, error: '存储目录无效' }
  if (active) return { ok: false, error: '下载中不能更改存储目录' }
  const dir = resolve(path)
  try {
    await mkdir(dir, { recursive: true })
    if (!(await stat(dir)).isDirectory()) return { ok: false, error: '所选路径不是文件夹' }
    await access(dir, constants.W_OK)
  } catch {
    return { ok: false, error: '所选目录不可写' }
  }
  const config = readConfig()
  writeConfig({ ...config, dir })
  return { ok: true, view: await getLocalModelsView() }
}
