import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { AssetImportResponse, AssetListResponse, AssetListPage, AssetRowsResponse, DeletedFolderInfo, DedupRule, DedupScanResult, EventChannelMap, FolderListResponse, InferTagsResult } from '../shared/types'
import type { DocumentPreview } from '../shared/types'
import type { UpdateCheckResult } from '../shared/appUpdate'
import type {
  ModelListInput,
  ModelListResult,
  ModelSettingsInput,
  ModelSettingsSaveResult,
  ModelSettingsView,
  ModelTestInput,
  ModelTestResult
} from '../shared/modelSettings'
import type {
  LocalModelActionResult,
  LocalModelId,
  LocalModelsDefault,
  LocalModelsView,
  LocalModelsViewResult,
  LocalModelSource
} from '../shared/localModels'
import type {
  LocalInferenceActionResult,
  LocalInferenceCancelResult,
  LocalInferenceRuntimeView
} from '../shared/localInference'

const api = {
  minimize: (): void => {
    ipcRenderer.send('window:minimize')
  },
  maximize: (): void => {
    ipcRenderer.send('window:maximize')
  },
  close: (): void => {
    ipcRenderer.send('window:close')
  },
  showInFolder: (p: string): void => {
    ipcRenderer.send('shell:show-in-folder', p)
  },
  pickFolder: (): Promise<string | null> => ipcRenderer.invoke('dialog:pickFolder'),
  pickFile: (): Promise<string | null> => ipcRenderer.invoke('dialog:pickFile'),
  pickAssetFiles: (): Promise<string[]> => ipcRenderer.invoke('dialog:pickAssetFiles'),
  getFilePath: (file: File): string => webUtils.getPathForFile(file),

  tools: {
    status: (): Promise<{ blender: { available: boolean; path?: string; version?: string; error?: string }; cinema4d: { available: boolean; path?: string; version?: string; error?: string } }> =>
      ipcRenderer.invoke('tools:status')
  },

  library: {
    create: (folderPath: string, name?: string): Promise<{ id: number; name: string; path: string; warning?: string } | { error: string }> =>
      ipcRenderer.invoke('library:create', folderPath, name),
    open: (libraryId: number): Promise<{ ok: boolean }> => ipcRenderer.invoke('library:open', libraryId),
    list: (): Promise<{ id: number; name: string; path: string; exists: boolean }[]> => ipcRenderer.invoke('library:list'),
    takeMigrationFailures: (): Promise<{ names: string[] }> => ipcRenderer.invoke('library:takeMigrationFailures'),
    relocate: (libraryId: number, path: string): Promise<{ library: { id: number; name: string; path: string }; warning?: string } | { error: string }> =>
      ipcRenderer.invoke('library:relocate', libraryId, path),
    ensureFolder: (libraryId: number): Promise<{ library: { id: number; name: string; path: string }; warning?: string } | { error: string }> =>
      ipcRenderer.invoke('library:ensureFolder', libraryId),
    remove: (libraryId: number): Promise<{ ok: true } | { error: string }> => ipcRenderer.invoke('library:remove', libraryId),
    importEagle: (libraryId: number, folderPath: string): Promise<{ imported: number; multiFolderAssets: number } | { error: string }> =>
      ipcRenderer.invoke('eagle:import', libraryId, folderPath)
  },

  folders: {
    list: (libraryId: number): Promise<FolderListResponse | { error: string }> =>
      ipcRenderer.invoke('folders:list', libraryId),
    styles: (libraryId: number): Promise<{ styles: { path: string; icon: string; color: string }[] } | { error: string }> =>
      ipcRenderer.invoke('folders:styles', libraryId),
    setStyles: (
      libraryId: number,
      paths: string[],
      patch: { icon?: string | null; color?: string | null }
    ): Promise<{ ok: true } | { error: string }> => ipcRenderer.invoke('folders:setStyles', libraryId, paths, patch),    create: (libraryId: number, parentPath?: string): Promise<{ path: string } | { error: string }> =>
      ipcRenderer.invoke('folders:create', libraryId, parentPath),
    open: (libraryId: number, path: string): Promise<{ ok: true } | { error: string }> =>
      ipcRenderer.invoke('folders:open', libraryId, path),
    count: (libraryId: number, path: string | string[]): Promise<{ count: number } | { error: string }> =>
      ipcRenderer.invoke('folders:count', libraryId, path),
    trash: (libraryId: number, path: string | string[]): Promise<{ ok: true; affectedAssets: number; paths: string[]; permanentPaths: string[] } | { error: string }> =>
      ipcRenderer.invoke('folders:trash', libraryId, path),
    /** 回收站「已删除的文件夹」:软删除路径与删除时间 */
    deleted: (libraryId: number): Promise<{ folders: DeletedFolderInfo[] } | { error: string }> =>
      ipcRenderer.invoke('folders:deleted', libraryId),
    /** 恢复文件夹；ancestors 是为让其重新可见而一并摘掉的上级墓碑 */
    restore: (libraryId: number, path: string | string[]): Promise<{ ok: true; restored: number; ancestors: string[] } | { error: string }> =>
      ipcRenderer.invoke('folders:restore', libraryId, path),
    rename: (libraryId: number, path: string, name: string): Promise<{ path: string } | { error: string }> =>
      ipcRenderer.invoke('folders:rename', libraryId, path, name),
    move: (libraryId: number, source: string, target: string, placement: 'before' | 'after' | 'inside'): Promise<{ path: string } | { error: string }> =>
      ipcRenderer.invoke('folders:move', libraryId, source, target, placement),
    transfer: (
      sourceLibraryId: number,
      targetLibraryId: number,
      path: string,
      destFolder: string
    ): Promise<{ transferred: number; skipped: number; keptSource: number; removedFolders: number } | { error: string }> =>
      ipcRenderer.invoke('folders:transfer', sourceLibraryId, targetLibraryId, path, destFolder)
  },

  assets: {
    list: (libraryId: number, page?: AssetListPage): Promise<AssetListResponse | { error: string }> =>
      ipcRenderer.invoke('assets:list', libraryId, page),
    rows: (libraryId: number, ids: number[]): Promise<AssetRowsResponse> =>
      ipcRenderer.invoke('assets:rows', libraryId, ids),
    update: (libraryId: number, id: number, patch: Record<string, unknown>): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke('assets:update', libraryId, id, patch),
    trash: (libraryId: number, ids: number[]): Promise<{ trashed: number; failed: number; trashedIds?: number[] }> =>
      ipcRenderer.invoke('assets:trash', libraryId, ids),
    preparePreview: (libraryId: number, id: number, options?: { force?: boolean }): Promise<
      | { kind: 'native' }
      | { kind: 'video'; url: string }
      | { kind: 'three'; url: string }
      | { kind: 'image'; url: string }
      | { kind: 'pdf'; url: string; pages: number }
      | { kind: 'html'; url: string }
      | { kind: 'document'; preview: DocumentPreview }
      | { kind: 'external'; tool: 'cinema4d'; message: string }
      | { error: string }
    > => ipcRenderer.invoke('assets:preparePreview', libraryId, id, options),
    openExternal: (libraryId: number, id: number): Promise<{ ok: true } | { error: string }> =>
      ipcRenderer.invoke('assets:openExternal', libraryId, id),
    move: (libraryId: number, ids: number[], folder: string): Promise<{ moved: number } | { error: string; moved?: number }> =>
      ipcRenderer.invoke('assets:move', libraryId, ids, folder),
    transfer: (
      sourceLibraryId: number,
      targetLibraryId: number,
      ids: number[],
      folder: string,
      mode: 'copy' | 'cut'
    ): Promise<{ transferred: number; skipped: number; keptSource: number; targetIds: number[] } | { error: string }> =>
      ipcRenderer.invoke('assets:transfer', sourceLibraryId, targetLibraryId, ids, folder, mode),
    addTag: (libraryId: number, id: number, name: string): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke('assets:addTag', libraryId, id, name),
    removeTag: (libraryId: number, id: number, name: string): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke('assets:removeTag', libraryId, id, name),
    clearTags: (libraryId: number, id: number): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke('assets:clearTags', libraryId, id),
    inferTags: (libraryId: number, id: number): Promise<InferTagsResult> =>
      ipcRenderer.invoke('assets:inferTags', libraryId, id),
    emptyTrash: (libraryId: number): Promise<{ ok: boolean; purged: number; failed: number }> => ipcRenderer.invoke('assets:emptyTrash', libraryId),
    purge: (libraryId: number, ids: number[]): Promise<{ ok: boolean; purged: number; failed: number }> => ipcRenderer.invoke('assets:purge', libraryId, ids),
    readText: (libraryId: number, id: number): Promise<{ text: string; sizeBytes: number } | { error: string }> => ipcRenderer.invoke('assets:readText', libraryId, id),
    writeText: (libraryId: number, id: number, text: string): Promise<{ ok: true; fingerprint: string; sizeBytes: number } | { error: string }> => ipcRenderer.invoke('assets:writeText', libraryId, id, text),
    readShell: (libraryId: number, id: number): Promise<{ text: string | null; exists: boolean; sizeBytes?: number } | { error: string }> => ipcRenderer.invoke('assets:readShell', libraryId, id),
    writeShell: (libraryId: number, id: number, html: string): Promise<{ ok: true } | { error: string }> => ipcRenderer.invoke('assets:writeShell', libraryId, id, html),
    rename: (libraryId: number, id: number, newName: string): Promise<{ ok: true; relPath: string } | { error: string }> => ipcRenderer.invoke('assets:rename', libraryId, id, newName),
    importPaths: (libraryId: number, paths: string[], folder: string): Promise<AssetImportResponse | { error: string }> =>
      ipcRenderer.invoke('assets:importPaths', libraryId, paths, folder),
    copy: (libraryId: number, ids: number[]): Promise<{ copied: number; mode: 'files' | 'paths'; skipped: string[]; paths: string[] } | { error: string }> =>
      ipcRenderer.invoke('assets:copy', libraryId, ids),
    export: (libraryId: number, ids: number[]): Promise<{ exported: number } | { canceled: true } | { error: string; exported?: number }> =>
      ipcRenderer.invoke('assets:export', libraryId, ids)
  },

  dedup: {
    scan: (libraryId: number, rule: DedupRule, folder?: string | null): Promise<DedupScanResult> => ipcRenderer.invoke('dedup:scan', libraryId, rule, folder)
  },

  tabs: {
    get: (): Promise<{ libraryId: number; position: number }[]> => ipcRenderer.invoke('tabs:get'),
    save: (ids: number[]): Promise<{ ok: boolean }> => ipcRenderer.invoke('tabs:save', ids)
  },

  state: {
    get: (key: string): Promise<string | null> => ipcRenderer.invoke('state:get', key),
    set: (key: string, value: string): Promise<{ ok: boolean }> => ipcRenderer.invoke('state:set', key, value)
  },

  modelSettings: {
    get: (): Promise<ModelSettingsView> => ipcRenderer.invoke('modelSettings:get'),
    save: (input: ModelSettingsInput): Promise<ModelSettingsSaveResult> => ipcRenderer.invoke('modelSettings:save', input),
    clearKey: (): Promise<ModelSettingsSaveResult> => ipcRenderer.invoke('modelSettings:clearKey'),
    setTagWeight: (value: number): Promise<ModelSettingsView> => ipcRenderer.invoke('modelSettings:setTagWeight', value),
    listModels: (input: ModelListInput): Promise<ModelListResult> => ipcRenderer.invoke('modelSettings:listModels', input),
    test: (input: ModelTestInput): Promise<ModelTestResult> => ipcRenderer.invoke('modelSettings:test', input)
  },

  localModels: {
    get: (): Promise<LocalModelsView> => ipcRenderer.invoke('localModels:get'),
    download: (id: LocalModelId): Promise<LocalModelActionResult> => ipcRenderer.invoke('localModels:download', id),
    cancel: (id: LocalModelId): Promise<LocalModelActionResult> => ipcRenderer.invoke('localModels:cancel', id),
    setDefault: (value: LocalModelsDefault): Promise<LocalModelsViewResult> =>
      ipcRenderer.invoke('localModels:setDefault', value),
    setSource: (value: LocalModelSource): Promise<LocalModelsViewResult> =>
      ipcRenderer.invoke('localModels:setSource', value),
    pickDir: (): Promise<LocalModelsViewResult> => ipcRenderer.invoke('localModels:pickDir'),
    openDir: (): Promise<LocalModelActionResult> => ipcRenderer.invoke('localModels:openDir')
  },

  localInference: {
    get: (): Promise<LocalInferenceRuntimeView> => ipcRenderer.invoke('localInference:get'),
    install: (): Promise<LocalInferenceActionResult> => ipcRenderer.invoke('localInference:install'),
    cancel: (): Promise<LocalInferenceCancelResult> => ipcRenderer.invoke('localInference:cancel'),
    openDir: (): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('localInference:openDir')
  },

  app: {
    getAutoLaunch: (): Promise<{ enabled: boolean; supported: boolean }> => ipcRenderer.invoke('app:getAutoLaunch'),
    setAutoLaunch: (enabled: boolean): Promise<{ ok: boolean; supported: boolean; enabled?: boolean }> =>
      ipcRenderer.invoke('app:setAutoLaunch', enabled),
    /** 当前安装版本(来自打包后的 package.json) */
    version: (): Promise<string> => ipcRenderer.invoke('app:version'),
    /** 拉取更新清单并与当前版本比较;失败时 error 非空、manifest 为 null */
    checkUpdate: (): Promise<UpdateCheckResult> => ipcRenderer.invoke('app:checkUpdate'),
    /** 流式下载更新包,进度通过 update:progress 事件推送;sizeBytes 用于下载后校验 */
    downloadUpdate: (url: string, sizeBytes?: number | null): Promise<{ ok: boolean; path?: string; error?: string }> =>
      ipcRenderer.invoke('app:downloadUpdate', url, sizeBytes ?? null),
    /** 打开已下载的安装包(主进程校验路径在 userData/updates 内) */
    openDownloadedUpdate: (filePath: string): Promise<{ ok: true } | { error: string }> =>
      ipcRenderer.invoke('app:openDownloadedUpdate', filePath)
  },

  /** 白名单事件订阅(payload 类型来自 shared EventChannelMap,S2-10) */
  on: <K extends keyof EventChannelMap>(channel: K, cb: (payload: EventChannelMap[K]) => void): (() => void) => {
    const h = (_e: unknown, payload: EventChannelMap[K]): void => cb(payload)
    ipcRenderer.on(channel, h)
    return () => {
      ipcRenderer.removeListener(channel, h)
    }
  }
}

contextBridge.exposeInMainWorld('windowApi', api)

export type WindowApi = typeof api
