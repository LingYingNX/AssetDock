import { create } from 'zustand'
import type { Asset, LibraryTab, NavKey } from '../data/types'
import type { DeletedFolderInfo } from '../../../shared/types'
import { TAGS } from '../data/dataset'
import { DEFAULT_FILTERS, queryAssets, queryLightboxAssets, type Filters } from '../data/query'
import { optimisticFolderMove, rebaseFolderPath } from '../data/folder-drag'
import { parsePalette } from '../data/safe-parse'
import {
  DEFAULT_HDR,
  DEFAULT_HDR_SETTINGS,
  parseHdrPreset,
  parseHdrSettings,
  type HdrId
} from '../data/hdr-presets'
import type { ModelShade } from '../components/Viewer3D'
import { CSS_SHELL_VERSION, DOCUMENT_RENDERER_VERSION, MODEL_THUMB_RENDERER, SVG_THUMB_RENDERER, THUMB_CACHE_VERSION } from '../../../shared/thumbnailConfig'
import type { FolderStyle } from '../data/folderStyles'
import { SIDEBAR_DEFAULT, clampSidebarWidth } from '../data/sidebar-width'
import { COLW_DEFAULT, clampColw } from '../data/colw'
import { parseTagGroups, type TagGroupDefinition } from '../data/filter-menu'

export type ViewMode = 'waterfall' | 'grid' | 'list'

export interface CtxMenuState {
  x: number
  y: number
  assetId: string
}

export interface FolderCtxMenuState {
  x: number
  y: number
  path: string
  libraryId: number
}


export const mmss = (sec: number): string => {
  const total = Math.max(0, Math.round(sec))
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

function rebaseFolderNav(nav: NavKey, source: string, target: string): NavKey {
  if (!nav.startsWith('folder:')) return nav
  const path = nav.slice('folder:'.length)
  if (path === source) return `folder:${target}`
  return path.startsWith(`${source}/`) ? `folder:${target}${path.slice(source.length)}` : nav
}

/** 文件夹路径变了,按路径索引的自定义图标/颜色也要跟着搬,否则改名即丢样式 */
function rebaseStyleMap(map: Record<string, FolderStyle>, source: string, target: string): Record<string, FolderStyle> {
  const next: Record<string, FolderStyle> = {}
  for (const [path, style] of Object.entries(map)) next[rebaseFolderPath(path, source, target)] = style
  return next
}

/** 目录改名/移动后,多选集合里的旧路径也要跟着搬,否则高亮与右键操作指向不存在的目录 */
function rebaseFolderSelection(
  selection: NonNullable<UIState['folderSelection']> | null,
  libraryId: number,
  source: string,
  target: string
): NonNullable<UIState['folderSelection']> | null {
  if (!selection || selection.libraryId !== libraryId) return selection
  return {
    ...selection,
    paths: selection.paths.map((item) => rebaseFolderPath(item, source, target)),
    anchor: selection.anchor ? rebaseFolderPath(selection.anchor, source, target) : null
  }
}

/* ---------- 界面偏好持久化(视图/列宽/信息面板/色带/导航) ---------- */

const UI_PREFS_KEY = 'uiPrefs'

/** 卡片上显示的元信息与动图播放方式:随 uiPrefs 持久化 */
export interface DisplayPrefs {
  res: boolean
  size: boolean
  fmt: boolean
  hiddenFormats: string[]
  name: boolean
  gif: 'auto' | 'hover'
}

const DISPLAY_DEFAULT: DisplayPrefs = { res: true, size: false, fmt: true, hiddenFormats: [], name: true, gif: 'hover' }

function parseDisplay(value: unknown): DisplayPrefs {
  const v = (value ?? {}) as Partial<Record<keyof DisplayPrefs, unknown>>
  return {
    res: v.res !== false,
    size: v.size === true,
    fmt: v.fmt !== false,
    hiddenFormats: Array.isArray(v.hiddenFormats) ? v.hiddenFormats.filter((f): f is string => typeof f === 'string') : [],
    name: v.name !== false,
    gif: v.gif === 'auto' ? 'auto' : 'hover'
  }
}
interface UiPrefs {
  view: ViewMode
  colw: number
  inspHidden: boolean
  cbarOpen: boolean
  /** 上次停留的侧栏导航项(全部素材/文件夹等) */
  nav: NavKey
  /** 用户拖拽后的侧栏宽度 */
  sideWidth: number
  /** 当前库已折叠的文件夹路径:文件夹树很深,折叠状态需跨重启保留 */
  collapsedFolders: string[]
  /** 每个库各自的导航位置与折叠目录:库间路径互不相通,共用一份会把状态串到别的库 */
  viewsByLibrary: Record<string, LibraryView>
  /** 格式下拉里已折叠的分类(图片/视频/三维/代码/文档);跨重启保留 */
  collapsedFormatGroups: string[]
  /** 三维预览模式与 HDR 环境:跨重启保留 */
  modelShade: ModelShade
  modelHdr: HdrId
  modelHdrRotation: number
  modelHdrStrength: number
  modelHdrOpacity: number
  modelHdrBlur: number
  /** 每个库的标签总分类;键为库 id,随 uiPrefs 持久化 */
  tagGroups: Record<string, TagGroupDefinition[]>
  /** 灯箱底部胶片带是否展开:收起后仍留一条可点开的窄条 */
  stripOpen: boolean
  display: DisplayPrefs
  /** 最近删除的文件夹栈:落盘后重启仍可 Ctrl+Z 撤销最近一次删除 */
  folderUndoStack: FolderUndoEntry[]
}

interface LibraryView {
  nav: NavKey
  collapsedFolders: string[]
}

const NAV_SIMPLE: readonly NavKey[] = ['all', 'recent', 'untagged', 'fav', 'trash']

/** 校验导航键格式;非法值退回 'all'(目标是否存在由 reloadActiveLibrary 另行校验) */
function parseNav(value: unknown): NavKey {
  if (typeof value !== 'string') return 'all'
  if ((NAV_SIMPLE as readonly string[]).includes(value)) return value as NavKey
  if (value.startsWith('folder:') && value.length > 'folder:'.length) return value as NavKey
  /* 标签导航已无界面入口(侧栏标签组删除),旧版本留下的 tag: 值一律退回「全部素材」,
     否则重启后会进入一个没有任何界面指示的标签过滤视图 */
  return 'all'
}

/** 校验折叠文件夹列表:只收非空字符串,坏值整体退回空(全部展开) */
function parseCollapsedFolders(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((v): v is string => typeof v === 'string' && v !== '')
}

/**
 * 校验撤销栈:条目必须带合法库 id 与非空路径数组,label/count 缺失时补默认。
 * 任一条目坏掉就整段退空——撤销一条指向不存在文件夹的记录只会弹出失败提示，
 * 不如让 Ctrl+Z 明确地“没有可撤销的删除”。
 */
function parseFolderUndoStack(value: unknown): FolderUndoEntry[] {
  if (!Array.isArray(value)) return []
  const entries: FolderUndoEntry[] = []
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') return []
    const item = raw as Partial<Record<keyof FolderUndoEntry, unknown>>
    const libraryId = Number(item.libraryId)
    const paths = Array.isArray(item.paths)
      ? item.paths.filter((p): p is string => typeof p === 'string' && p !== '')
      : []
    if (!Number.isInteger(libraryId) || paths.length === 0) return []
    entries.push({
      libraryId,
      paths,
      label: typeof item.label === 'string' && item.label ? item.label : (paths[0].split('/').pop() ?? paths[0]),
      count: Number.isFinite(Number(item.count)) ? Math.max(0, Math.trunc(Number(item.count))) : 0
    })
  }
  return entries.slice(-20)
}

/**
 * 首次打开某个库时的默认折叠:所有含子目录的文件夹都收起,
 * 只展开当前导航目录的祖先链,保证恢复的选中行仍然可见。
 */
function defaultCollapsedFolders(paths: string[], activeFolder: string | null): string[] {
  const parents = new Set<string>()
  for (const path of paths) {
    let cut = path.lastIndexOf('/')
    while (cut > 0) {
      const parent = path.slice(0, cut)
      parents.add(parent)
      cut = parent.lastIndexOf('/')
    }
  }
  if (activeFolder) {
    let ancestor = activeFolder
    for (;;) {
      const cut = ancestor.lastIndexOf('/')
      if (cut <= 0) break
      ancestor = ancestor.slice(0, cut)
      parents.delete(ancestor)
    }
  }
  return [...parents]
}

/** 把当前界面偏好写入主进程(失败静默:偏好丢失不应影响使用) */
function persistUiPrefs(): void {
  try {
    const s = useUI.getState()
    const libraryId = activeLibraryIdOf(s)
    const views: Record<string, LibraryView> = {}
    for (const [id, view] of libraryViews) views[String(id)] = view
    if (libraryId != null) {
      const live = { nav: s.nav, collapsedFolders: [...s.collapsedFolders] }
      libraryViews.set(libraryId, live)
      views[String(libraryId)] = live
    }
    const prefs: UiPrefs = {
      view: s.view,
      colw: s.colw,
      inspHidden: s.inspHidden,
      cbarOpen: s.cbarOpen,
      nav: s.nav,
      sideWidth: s.sideWidth,
      collapsedFolders: [...s.collapsedFolders],
      viewsByLibrary: views,
      collapsedFormatGroups: [...s.collapsedFormatGroups],
      modelShade: s.modelShade,
      modelHdr: s.modelHdr,
      modelHdrRotation: s.modelHdrRotation,
      modelHdrStrength: s.modelHdrStrength,
      modelHdrOpacity: s.modelHdrOpacity,
      modelHdrBlur: s.modelHdrBlur,
      tagGroups: s.tagGroups,
      stripOpen: s.stripOpen,
      display: s.display,
      folderUndoStack: s.folderUndoStack
    }
    void window.windowApi.state.set(UI_PREFS_KEY, JSON.stringify(prefs)).catch(() => {})
  } catch { /* ignore */ }
}

/** S2-9:setColw 高频调用,落库走防抖 */
let colwPersistTimer: ReturnType<typeof setTimeout> | null = null
let sideWidthPersistTimer: ReturnType<typeof setTimeout> | null = null
let hdrPersistTimer: ReturnType<typeof setTimeout> | null = null

function scheduleHdrPersist(): void {
  if (hdrPersistTimer) clearTimeout(hdrPersistTimer)
  hdrPersistTimer = setTimeout(persistUiPrefs, 120)
}

/** 单键读取:异常或缺失都收敛成 null(等价于"没存过",沿用原有回退语义) */
type StateRead = { value: string | null; failed: boolean }

/** 读取 IPC 状态键:缺失与读失败分别处理,避免失败时覆盖有效首帧镜像 */
async function readState(key: string): Promise<StateRead> {
  try {
    return { value: await window.windowApi.state.get(key), failed: false }
  } catch {
    return { value: null, failed: true }
  }
}

/**
 * 读取并应用上次的界面偏好;逐项校验,损坏的字段退回默认值。
 *
 * 界面偏好(uiPrefs)与主题/音视频偏好(preferences)分两段独立解析:任一段缺失或
 * 损坏都不影响另一段。旧实现里 uiPrefs 为空会整段 return,连主题一起跳过。
 */
export async function restoreUiPrefs(): Promise<void> {
  const [uiRead, prefsRead] = await Promise.all([readState(UI_PREFS_KEY), readState('preferences')])
  const uiRaw = uiRead.value
  const prefsRaw = prefsRead.value

  // preferences 是权威记录:无论镜像写了什么,启动都以它校正外观并把镜像修回来。
  // 老用户(库里存着夜间、镜像还没写过)升级后第一次启动可能先显示浅色,校正后不再闪。
  if (!prefsRead.failed) {
    try {
      const { applyTheme, parseTheme, writeMirroredTheme } = await import('../data/theme')
      const theme = parseTheme(prefsRaw)
      applyTheme(theme)
      writeMirroredTheme(theme)
    } catch {
      /* 主题应用失败:保留首帧镜像给出的外观。 */
    }
  }

  if (!uiRead.failed && uiRaw) {
    try {
      const parsed = JSON.parse(uiRaw) as Partial<UiPrefs>
      const view: ViewMode =
        parsed.view === 'grid' || parsed.view === 'list' || parsed.view === 'waterfall' ? parsed.view : 'waterfall'
      const colw = Number(parsed.colw)
      const hdr = parseHdrSettings(parsed as Record<string, unknown>)
      if (parsed.viewsByLibrary && typeof parsed.viewsByLibrary === 'object') {
        for (const [key, raw] of Object.entries(parsed.viewsByLibrary)) {
          const id = Number(key)
          if (!Number.isInteger(id) || !raw || typeof raw !== 'object') continue
          const stored = raw as Partial<LibraryView>
          libraryViews.set(id, {
            nav: parseNav(stored.nav),
            collapsedFolders: parseCollapsedFolders(stored.collapsedFolders)
          })
        }
      }
      useUI.setState({
        view,
        colw: clampColw(colw),
        inspHidden: parsed.inspHidden === true,
        cbarOpen: parsed.cbarOpen === true,
        nav: parseNav(parsed.nav),
        sideWidth: parsed.sideWidth == null ? SIDEBAR_DEFAULT : clampSidebarWidth(Number(parsed.sideWidth)),
        collapsedFolders: parseCollapsedFolders(parsed.collapsedFolders),
        collapsedFormatGroups: parseCollapsedFolders(parsed.collapsedFormatGroups),
        modelShade: parsed.modelShade === 'render' ? 'render' : 'solid',
        modelHdr: parseHdrPreset(parsed.modelHdr),
        modelHdrRotation: hdr.rotation,
        modelHdrStrength: hdr.strength,
        modelHdrOpacity: hdr.opacity,
        modelHdrBlur: hdr.blur,
        tagGroups: parseTagGroups(parsed.tagGroups),
        display: parseDisplay(parsed.display),
        stripOpen: parsed.stripOpen !== false,
        folderUndoStack: parseFolderUndoStack(parsed.folderUndoStack)
      })
    } catch {
      /* 界面偏好损坏:保持默认 */
    }
  }

}

/** rel_path → 层级目录链（sub、sub/inner）；软删除过滤由主进程随行下发 */
export function foldersFromRelPath(relPath: string): string[] {
  const parts = relPath.split('/').filter(Boolean).slice(0, -1)
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'))
}

/** 多选删除时去掉重复项与已被父目录覆盖的子目录，避免同一素材被处理两次。 */
function normalizeFolderTargets(paths: readonly string[]): string[] {
  const unique = [...new Set(paths.filter((path) => typeof path === 'string' && path !== ''))]
    .sort((a, b) => a.length - b.length)
  const targets: string[] = []
  for (const path of unique) {
    if (targets.some((parent) => path === parent || path.startsWith(`${parent}/`))) continue
    targets.push(path)
  }
  return targets
}

function isUnderAnyFolder(path: string | null | undefined, folders: readonly string[]): boolean {
  return !!path && folders.some((folder) => path === folder || path.startsWith(`${folder}/`))
}

/** 主进程资产行 → Asset */
function rowToAsset(r: Record<string, unknown>): Asset {
  const tags = (r.tags as { name: string; color: string }[]) ?? []
  const relPath = String(r.rel_path ?? '')
  const folders = Array.isArray(r.folders) ? (r.folders as string[]) : foldersFromRelPath(relPath)
  const fingerprint = encodeURIComponent(String(r.fingerprint ?? ''))
  // 网格卡片走 640px 缩略图缓存(?thumb=1);回收站素材入库时已清理缩略图,不再请求它
  const originalUrl = `media://${r.library_id as number}/${encodeURIComponent(relPath)}?v=${fingerprint}`
  const sourceUrl = r.deleted_at ? originalUrl : thumbUrl(originalUrl)
  return {
    id: `a${r.id as number}`,
    dbId: r.id as number,
    libraryId: r.library_id as number,
    relPath,
    fingerprint: r.fingerprint as string,
    missing: (r.missing as number) === 1,
    type: r.type as Asset['type'],
    format: r.format as Asset['format'],
    name: r.name as string,
    width: (r.width as number) ?? undefined,
    height: (r.height as number) ?? undefined,
    faceCount: (r.face_count as number) ?? undefined,
    vertices: (r.vertices as number) ?? undefined,
    materialInfo: (r.material_info as string) ?? undefined,
    duration: r.duration != null ? mmss(r.duration as number) : undefined,
    codec: (r.codec as string) ?? undefined,
    fps: (r.fps as number) ?? undefined,
    pageCount: (r.page_count as number) ?? undefined,
    sheetCount: (r.sheet_count as number) ?? undefined,
    slideCount: (r.slide_count as number) ?? undefined,
    textEncoding: (r.text_encoding as string) ?? undefined,
    sizeBytes: r.size_bytes as number,
    importedAt: (r.imported_at as string).replace(' ', 'T'),
    rating: (r.rating as 0 | 1 | 2 | 3 | 4 | 5) ?? 0,
    favorite: (r.favorite as number) === 1,
    reviewFlag: (r.review_flag as number) === 1,
    tags,
    /* 目录链:完整相对目录前缀(sub、sub/inner),树构建与导航共用 */
    folders,
    note: (r.note as string) ?? '',
    sourceUrl: (r.source_url as string) ?? undefined,
    palette: parsePalette(r.palette),
    previewUrl: sourceUrl,
    originalUrl,
    absPath: r.absPath as string,
    deletedAt: (r.deleted_at as string) ?? undefined
  }
}

function thumbUrl(originalUrl: string): string {
  /*
    缓存键必须跟着「渲染规则」一起变。文档缩略图的外观由 DOCUMENT_RENDERER_VERSION 决定,
    CSS 封面由 CSS_SHELL_VERSION 决定,SVG 与三维封面各有独立渲染版本;只带 THUMB_CACHE_VERSION
    时改了渲染规则 URL 仍然相同,Chromium 会一直回旧图——表现就是「改了没效果」。
    任一版本升级都要换 URL。
  */
  return `${originalUrl}&thumb=1&tv=${THUMB_CACHE_VERSION}-${DOCUMENT_RENDERER_VERSION}-${CSS_SHELL_VERSION}-${SVG_THUMB_RENDERER}-${MODEL_THUMB_RENDERER}`
}

function TAG_COLOR(name: string): string {
  return TAGS[name] ?? '#64748B'
}

/**
 * 选中集在 store 里有两个表示，且必须在同一次 `set` 里一起更新：
 * - `selectedIds` 保序，供区间运算、右键菜单与批量操作使用；
 * - `selectedSet` 供卡片做 O(1) 成员判定 —— 卡片订阅的是「我在不在集合里」这一个布尔值，
 *   所以选中 2000 项时，滚动不会让每张卡对选中数组做一次线性扫描。
 */
function withSelection(ids: string[]): { selectedIds: string[]; selectedSet: ReadonlySet<string> } {
  return { selectedIds: ids, selectedSet: new Set(ids) }
}

export interface FolderUndoEntry {
  libraryId: number
  paths: string[]
  label: string
  count: number
}

interface UIState {
  /* 已绑定库列表(「+」菜单与引导卡共用) */
  libraries: { id: number; name: string; path: string; exists?: boolean }[]
  setLibraries: (list: { id: number; name: string; path: string }[]) => void
  createLibraryFlow: (name?: string, folderPath?: string) => Promise<boolean>
  /** 外部文件拖入:复制进目标文件夹、提示结果并刷新当前库 */
  importDroppedPaths: (paths: string[], folder: string) => Promise<void>
  importAssetFilesFlow: () => void
  importEagleFlow: () => void
  openLibrary: (libraryId: number, name: string) => void

  /* 标题栏库标签页 */
  tabs: LibraryTab[]
  activeTabId: string
  openTab: (id: string) => void
  moveTab: (id: string, toIndex: number) => void
  closeTab: (id: string) => void
  createLibraryTab: (libraryId: number, name: string) => void
  persistTabs: () => void

  /* 数据源 */
  mode: 'empty' | 'library' | 'error'
  scanProgress: string | null
  /** 缩略图全量生成进度;libraryId 用于只显示当前素材库的进度 */
  thumbProgress: { libraryId: number; done: number; total: number } | null
  setThumbProgress: (p: { libraryId: number; done: number; total: number } | null) => void
  /** 跨库移动进度(源库归属);用户主动发起,所以不看当前标签页,操作结束由发起方清空 */
  transferProgress: { libraryId: number; done: number; total: number } | null
  setTransferProgress: (p: { libraryId: number; done: number; total: number } | null) => void
  purgeProgress: { libraryId: number; done: number; total: number; label: string } | null
  setPurgeProgress: (p: { libraryId: number; done: number; total: number; label: string } | null) => void
  /** 应用内确认框；不使用系统 window.confirm，外观跟随当前主题 */
  confirmRequest: { title: string; message: string; confirmLabel: string; tone: 'danger' | 'normal' } | null
  askConfirm: (request: { title: string; message: string; confirmLabel?: string; tone?: 'danger' | 'normal' }) => Promise<boolean>
  resolveConfirm: (ok: boolean) => void
  /** 一次性操作提示(复制/重命名等);自动消失,null 表示无提示 */
  toast: { text: string; kind: 'ok' | 'warn'; keys?: string[] } | null
  showToast: (text: string, kind?: 'ok' | 'warn', keys?: string[]) => void
  setAssets: (list: Asset[]) => void
  /** S1-7:assets:changed 携带 assetIds 时按 id 增量合并;缺省数组退全量 reload */
  applyAssetDelta: (libraryId: number, assetIds?: number[]) => void
  reloadActiveLibrary: (reuseCache?: boolean) => void
  folderPaths: string[]
  physicalFolderPaths: string[]
  folderEditPath: string | null
  /** 文件夹自定义图标/颜色,按路径索引;未设置的路径取默认值 */
  folderStyles: Record<string, FolderStyle>
  applyFolderStyle: (paths: string[], patch: { icon?: string | null; color?: string | null }) => void
  /** 已折叠的文件夹路径;跨重启保留,深树不必每次重新收起 */
  collapsedFolders: string[]
  toggleFolderCollapsed: (path: string) => void
  /** 格式下拉里已折叠的分类,跨重启保留 */
  collapsedFormatGroups: string[]
  toggleFormatGroup: (type: string) => void
  refreshFolders: () => void
  createFolder: (parentPath?: string) => void
  renameFolder: (path: string, name: string) => void
  cancelFolderRename: () => void
  beginFolderRename: (path: string) => void
  moveFolder: (source: string, target: string, placement: 'before' | 'after' | 'inside') => void
  moveFolderToLibrary: (sourceLibraryId: number, path: string, targetLibraryId: number, destFolder?: string) => void
  trashFolder: (path: string | string[]) => void
  /** 最近删除的文件夹栈；Ctrl+Z 从栈顶恢复（随 uiPrefs 持久化，重启后仍可撤销） */
  folderUndoStack: FolderUndoEntry[]
  undoFolderDelete: () => boolean
  /** 回收站「已删除的文件夹」:软删除的目录与删除时间;null 表示尚未加载 */
  deletedFolders: { libraryId: number; folders: DeletedFolderInfo[] } | null
  /** 重新读取当前库的已删除文件夹列表 */
  refreshDeletedFolders: () => void
  /** 从回收站恢复一个已删除文件夹（与 Ctrl+Z 共用恢复链路） */
  restoreDeletedFolder: (path: string) => void
  /** 侧栏文件夹多选(带库 id:切库不会把旧库的选中带过来) */
  folderSelection: { libraryId: number; paths: string[]; anchor: string | null } | null
  clickFolder: (
    libraryId: number,
    path: string,
    options?: { shift?: boolean; toggle?: boolean; order?: string[] }
  ) => void
  clearFolderSelection: () => void
  moveAssetsToFolder: (assetIds: string[], folder: string) => void

  /* 导航与搜索 */
  nav: NavKey
  setNav: (n: NavKey) => void
  search: string
  setSearch: (s: string) => void
  /** 每个库的标签总分类,key 为库 id */
  tagGroups: Record<string, TagGroupDefinition[]>
  setTagGroups: (libraryId: number, groups: TagGroupDefinition[]) => void

  /* 筛选 */
  filters: Filters
  setFilter: (k: Exclude<keyof Filters, 'tags' | 'formats'>, v: string) => void
  setFormats: (formats: string[]) => void
  setTags: (tags: string[]) => void
  stripColor: string | null
  setStripColor: (hex: string | null) => void
  cbarOpen: boolean
  toggleCbar: () => void

  /* 视图 */
  view: ViewMode
  setView: (v: ViewMode) => void
  colw: number
  setColw: (n: number) => void
  /** 卡片信息与动图播放方式 */
  display: DisplayPrefs
  setDisplay: (patch: Partial<DisplayPrefs>) => void
  sideWidth: number
  setSideWidth: (n: number) => void
  inspHidden: boolean
  toggleInspector: () => void
  /** 三维预览:实体/渲染模式与 HDR 环境 */
  modelShade: ModelShade
  setModelShade: (mode: ModelShade) => void
  modelHdr: HdrId
  setModelHdr: (id: HdrId) => void
  modelHdrRotation: number
  setModelHdrRotation: (value: number) => void
  modelHdrStrength: number
  setModelHdrStrength: (value: number) => void
  modelHdrOpacity: number
  setModelHdrOpacity: (value: number) => void
  modelHdrBlur: number
  setModelHdrBlur: (value: number) => void

  /* 素材数据(可变字段走 store,编辑经 IPC 落库) */
  assets: Asset[]
  setRating: (id: string, v: number) => void
  toggleFavorite: (id: string) => void
  toggleReviewFlag: (id: string) => void
  /** 复制当前库的选中素材；返回是否发起了复制请求 */
  copySelected: () => boolean
  /** 应用内剪贴板:跨库复制/剪切时记住来源库与素材 id */
  assetClipboard: { libraryId: number; ids: number[]; mode: 'copy' | 'cut' } | null
  /** 剪切当前库的选中素材；返回是否记录成功 */
  cutSelected: () => boolean
  /** 把剪贴板素材粘贴到当前库/当前文件夹；返回是否发起了请求 */
  pasteClipboard: () => boolean
  renameAsset: (id: string, name: string) => void
  addTag: (id: string, name: string) => void
  removeTag: (id: string, name: string) => void
  clearTags: (id: string) => void
  setNote: (id: string, note: string) => void
  setSourceUrl: (id: string, url: string) => void
  trashAsset: (id: string) => void
  /** 批量移入回收站:删除入口统一走这里,避免只处理 activeId */
  trashAssets: (ids: string[]) => void
  restoreAsset: (id: string) => void
  emptyTrash: () => void
  purgeAsset: (id: string) => void
  purgeAssets: (ids: string[]) => void

  /* 选中与焦点 */
  selectedIds: string[]
  /** `selectedIds` 的成员索引，与它同一次 `set` 更新；卡片按它做 O(1) 命中判定 */
  selectedSet: ReadonlySet<string>
  selectionAnchorId: string | null
  activeId: string | null
  focusedCardId: string | null
  clickCard: (id: string, options?: { shift?: boolean; toggle?: boolean; order?: string[] }) => void
  /** 单选替换：右键与 Space 复用，不参与 Shift 区间的顺序表 */
  selectOnly: (id: string) => void
  selectAllVisible: () => void
  setSelectedIds: (ids: string[]) => void
  setFocusedCard: (id: string | null) => void
  clearSelection: () => void

  /* 检查器文件名编辑 */
  renaming: boolean
  setRenaming: (v: boolean) => void
  /** 从右键菜单开始重命名:同时把 activeId 对齐到目标素材 */
  startRenaming: (id: string) => void

  /* 菜单 */
  openMenu: string | null
  setOpenMenu: (id: string | null) => void
  ctxMenu: CtxMenuState | null
  setCtxMenu: (s: CtxMenuState | null) => void
  folderCtxMenu: FolderCtxMenuState | null
  openFolderContextMenu: (path: string, x: number, y: number) => void
  setFolderCtxMenu: (s: FolderCtxMenuState | null) => void

  /* 灯箱 */
  lightboxId: string | null
  /**
   * 灯箱全屏:仅在该窗口内铺满,不改系统窗口状态。
   * 与 lightboxId 一样属瞬时视图态,不持久化——重启后带着全屏打开会让人失去方位感。
   */
  lightboxFullscreen: boolean
  setLightboxFullscreen: (v: boolean) => void
  /**
   * 胶片带展开态:收起时只留底部一条可点开的窄条,把整个舞台还给作品。
   * 与全屏一样是视图偏好而非临时态,所以随 uiPrefs 持久化。
   */
  stripOpen: boolean
  toggleStrip: () => void
  /** CSS 编辑器有未保存改动:关闭与切换素材前必须先确认,避免丢改动 */
  cssDirty: boolean
  setCssDirty: (v: boolean) => void
  openLightbox: (id: string) => void
  closeLightbox: () => void
  stepLightbox: (dir: 1 | -1) => void
}

let tabSeq = 0
let reloadSeq = 0
/** 增量请求自己的序号:不能与全量共用,否则一条增量会把正在飞的全量结果顶掉 */
let deltaSeq = 0
/** 当前应用内确认框的 resolver；同时只允许一个，新的请求会把旧的按取消处理 */
let confirmResolve: ((ok: boolean) => void) | null = null
/** 每个打开过的库最近一次完整 assets:切回时先画缓存,不必再等几十 MB IPC */
const assetCache = new Map<number, Asset[]>()
/** 缓存上限:大库一份就是几十 MB,开过的库不能无限累积 */
const ASSET_CACHE_MAX = 4
/** 非活动库收到变更:缓存可能过期,下次激活时后台刷新 */
const dirtyLibraries = new Set<number>()
/** 当前 assets 属于哪个库;切库瞬间仍是上一个库,靠它防止把旧数组错记到新库名下 */
let loadedLibraryId: number | null = null
/** 目录树同样按库缓存:主进程已缓存读盘结果,这里省掉一次 IPC 往返,也避免切库瞬间显示上一个库的树 */
const folderCache = new Map<number, string[]>()
/** 文件夹样式按库缓存:切库时先画缓存,再等 IPC 校准 */
const folderStyleCache = new Map<number, Record<string, FolderStyle>>()
/** 每个库各自的侧栏视图:切库后回到该库上次停留的目录与折叠状态 */
const libraryViews = new Map<number, LibraryView>()
/** 当前 nav/collapsedFolders 属于哪个库;null 表示启动初期还没绑定 */
let viewLibraryId: number | null = null

function activeLibraryIdOf(s: Pick<UIState, 'tabs' | 'activeTabId'>): number | null {
  return s.tabs.find((t) => t.id === s.activeTabId)?.libraryId ?? null
}

/**
 * 把 nav/collapsedFolders 绑定到当前库;切库时先把旧库的实时状态存进对照表。
 * 新开的库先给空导航,等 folders:list 回来后再按目录结构生成默认折叠。
 */
function bindLibraryView(libraryId: number | null): void {
  if (viewLibraryId === libraryId) return
  const s = useUI.getState()
  if (viewLibraryId != null) {
    libraryViews.set(viewLibraryId, { nav: s.nav, collapsedFolders: [...s.collapsedFolders] })
  }
  const previous = viewLibraryId
  viewLibraryId = libraryId
  if (libraryId == null) return
  const stored = libraryViews.get(libraryId)
  if (stored) {
    useUI.setState({ nav: stored.nav, collapsedFolders: [...stored.collapsedFolders] })
    return
  }
  /* 这个库没有折叠记录:交给 folders:list 按目录结构生成默认折叠。
     启动首屏保留偏好里恢复的 nav,切库则必须清掉上一个库的导航位置。 */
  useUI.setState(previous == null ? { collapsedFolders: [] } : { nav: 'all', collapsedFolders: [] })
}

/** 离开一个库前保存它的最新集合(含增量、乐观编辑),切回时才有正确首帧 */
function rememberLoadedAssets(): void {
  const s = useUI.getState()
  if (loadedLibraryId == null || s.mode !== 'library') return
  // 重新插入刷新顺序:刚离开的库是最新用过的,不能被当成最旧淘汰
  assetCache.delete(loadedLibraryId)
  assetCache.set(loadedLibraryId, s.assets)
  trimAssetCache()
}

/** Map 按插入序淘汰最久未用的库 */
function trimAssetCache(): void {
  while (assetCache.size > ASSET_CACHE_MAX) {
    const oldest = assetCache.keys().next().value
    if (oldest == null) return
    assetCache.delete(oldest)
  }
}

/**
 * 恢复文件夹成功后的内存同步：Ctrl+Z 与回收站的「恢复」共用。
 * 目录树读失败时退回全量刷新——把只恢复了一半的状态留在界面上比多等一次更危险。
 */
function applyRestoredFolders(libraryId: number, restoredPaths: readonly string[], paths: string[] | null): void {
  const activeLibraryId = useUI.getState().tabs.find((x) => x.id === useUI.getState().activeTabId)?.libraryId ?? null
  if (paths == null) {
    if (activeLibraryId === libraryId) useUI.getState().reloadActiveLibrary()
    return
  }
  if (activeLibraryId !== libraryId) {
    folderCache.set(libraryId, paths)
    return
  }
  const restoreAsset = (asset: Asset): Asset =>
    asset.libraryId === libraryId && isUnderAnyFolder(asset.relPath, restoredPaths)
      ? { ...asset, folders: foldersFromRelPath(asset.relPath ?? '').filter((item) => paths.includes(item)) }
      : asset
  useUI.setState((s) => ({
    folderPaths: paths,
    physicalFolderPaths: paths,
    assets: s.assets.map(restoreAsset)
  }))
  folderCache.set(libraryId, paths)
  const cached = assetCache.get(libraryId)
  if (cached) assetCache.set(libraryId, cached.map(restoreAsset))
}

/** 彻底删除成功后直接从内存摘掉;大库不再为一次清理全量重拉所有分页 */
function forgetAssets(libraryId: number, ids: ReadonlySet<string>): void {
  if (ids.size === 0) return
  /* 缓存永远按库更新;清空/彻底删除可能在用户切库后才返回 */
  const cached = assetCache.get(libraryId)
  if (cached) assetCache.set(libraryId, cached.filter((a) => !ids.has(a.id)))
  const state = useUI.getState()
  const activeLibraryId = state.tabs.find((x) => x.id === state.activeTabId)?.libraryId
  if (activeLibraryId !== libraryId || !state.assets.some((a) => ids.has(a.id))) return
  useUI.setState((s) => ({
    assets: s.assets.filter((a) => !ids.has(a.id)),
    ...withSelection(s.selectedIds.filter((id) => !ids.has(id))),
    activeId: s.activeId && ids.has(s.activeId) ? null : s.activeId,
    focusedCardId: s.focusedCardId && ids.has(s.focusedCardId) ? null : s.focusedCardId,
    selectionAnchorId: s.selectionAnchorId && ids.has(s.selectionAnchorId) ? null : s.selectionAnchorId,
    renaming: s.renaming && (!s.activeId || !ids.has(s.activeId)),
    lightboxId: s.lightboxId && ids.has(s.lightboxId) ? null : s.lightboxId,
    cssDirty: s.lightboxId && ids.has(s.lightboxId) ? false : s.cssDirty,
    ctxMenu: null
  }))
}

export const useUI = create<UIState>((set, get) => {
  /** 编辑动作:本地立即生效 + 库模式落库(失败提示) */
  const edit = (id: string, patch: Record<string, unknown>, local: (a: Asset) => Asset): void => {
    set((s) => ({ assets: s.assets.map((a) => (a.id === id ? local(a) : a)) }))
    const a = get().assets.find((x) => x.id === id)
    if (a?.dbId != null && a.libraryId != null) {
      window.windowApi.assets.update(a.libraryId, a.dbId, patch).catch(() => get().showToast('保存失败:数据库写入错误,请重试', 'warn'))
    }
  }

  /** 视图条件变化后,选中/焦点/灯箱只能指向仍然可见的素材。 */
  const applyViewChange = (
    next: Partial<{ nav: NavKey; search: string; filters: Filters; stripColor: string | null }>,
    persist: boolean
  ): boolean => {
    const s = get()
    const view = {
      nav: next.nav ?? s.nav,
      search: next.search ?? s.search,
      filters: next.filters ?? s.filters,
      stripColor: next.stripColor === undefined ? s.stripColor : next.stripColor
    }
    const visible = queryAssets(s.assets, view)
    const visibleIds = new Set(visible.map((a) => a.id))
    const closingLightbox = s.lightboxId != null && !visibleIds.has(s.lightboxId)
    if (closingLightbox && s.cssDirty && !window.confirm('CSS 有未保存的修改,关闭将丢弃这些改动。')) return false

    const selectedIds = s.selectedIds.filter((id) => visibleIds.has(id))
    const focusedCardId = s.focusedCardId && visibleIds.has(s.focusedCardId)
      ? s.focusedCardId
      : (selectedIds[selectedIds.length - 1] ?? null)
    const activeId = s.activeId && visibleIds.has(s.activeId) ? s.activeId : focusedCardId
    const selectionAnchorId = s.selectionAnchorId && visibleIds.has(s.selectionAnchorId) ? s.selectionAnchorId : null
    set({
      ...view,
      ...withSelection(selectedIds),
      selectionAnchorId,
      activeId,
      focusedCardId,
      renaming: s.renaming && activeId != null,
      folderCtxMenu: null,
      lightboxId: closingLightbox ? null : s.lightboxId,
      cssDirty: closingLightbox ? false : s.cssDirty,
      lightboxFullscreen: closingLightbox ? false : s.lightboxFullscreen
    })
    if (persist) persistUiPrefs()
    return true
  }

  /** 切库:上一个库的选中、检查器与灯箱都不得带进新库。 */
  /* 偏好设置/去重是独立模态,切库只该收掉下拉菜单;在偏好里关库时一起清 openMenu 会让面板瞬间消失 */
  const MODAL_MENUS = new Set(['preferences', 'dedup'])
  const clearedAssetView = (): Partial<UIState> => ({
    ...withSelection([]),
    selectionAnchorId: null,
    activeId: null,
    focusedCardId: null,
    renaming: false,
    lightboxId: null,
    cssDirty: false,
    lightboxFullscreen: false,
    ctxMenu: null,
    folderCtxMenu: null,
    ...(MODAL_MENUS.has(get().openMenu ?? '') ? {} : { openMenu: null }),
    thumbProgress: null
  })

  const canLeaveLightbox = (): boolean =>
    !get().cssDirty || window.confirm('CSS 有未保存的修改,关闭将丢弃这些改动。')

  return {
    libraries: [],
    setLibraries: (libraries) => set({ libraries }),
    createLibraryFlow: async (name, folderPath) => {
      const folder = folderPath ?? await window.windowApi.pickFolder()
      if (!folder) return false
      const libs = get().libraries
      const bound = libs.find((l) => l.path.toLowerCase() === folder.toLowerCase())
      if (bound) {
        get().openLibrary(bound.id, bound.name)
        return true
      }
      const r = await window.windowApi.library.create(folder, name)
      if ('error' in r) {
        get().showToast(r.error, 'warn')
        return false
      }
      get().setLibraries([...libs, r])
      if (r.warning) get().showToast(r.warning, 'warn')
      get().openLibrary(r.id, r.name)
      return true
    },
    importDroppedPaths: async (paths, folder) => {
      const tab = get().tabs.find((x) => x.id === get().activeTabId)
      const libraryId = tab?.libraryId
      if (libraryId == null) {
        get().showToast('请先打开一个资源库', 'warn')
        return
      }
      try {
        const result = await window.windowApi.assets.importPaths(libraryId, paths, folder)
        if ('error' in result) {
          get().showToast(result.error, 'warn')
          return
        }
        const skipped = result.skipped > 0 ? `，跳过 ${result.skipped} 个不支持或库内文件` : ''
        get().showToast(`已导入 ${result.imported} 个素材${skipped}`, result.skipped > 0 ? 'warn' : 'ok')
        get().reloadActiveLibrary()
      } catch {
        get().showToast('导入素材失败，请重试', 'warn')
      }
    },
    importAssetFilesFlow: () => {
      const tab = get().tabs.find((x) => x.id === get().activeTabId)
      const libraryId = tab?.libraryId
      if (libraryId == null) {
        get().showToast('请先打开一个资源库', 'warn')
        return
      }
      get().setOpenMenu(null)
      void (async () => {
        try {
          const paths = await window.windowApi.pickAssetFiles()
          if (paths.length === 0) return
          const nav = get().nav
          const folder = nav.startsWith('folder:') ? nav.slice('folder:'.length) : ''
          await get().importDroppedPaths(paths, folder)
        } catch {
          get().showToast('导入素材失败，请重试', 'warn')
        }
      })()
    },
    importEagleFlow: () => {
      const t = get().tabs.find((x) => x.id === get().activeTabId)
      const libraryId = t?.libraryId
      if (libraryId == null) {
        get().showToast('请先打开一个资源库', 'warn')
        return
      }
      get().setOpenMenu(null)
      void (async () => {
        try {
          const folder = await window.windowApi.pickFolder()
          if (!folder) return
          set({ scanProgress: '正在导入 Eagle 素材' })
          const result = await window.windowApi.library.importEagle(libraryId, folder)
          if ('error' in result) {
            set({ scanProgress: null })
            get().showToast(result.error, 'warn')
            return
          }
          get().reloadActiveLibrary()
        } catch (error) {
          set({ scanProgress: null })
          get().showToast(`导入 Eagle 素材失败: ${error instanceof Error ? error.message : '未知错误'}`, 'warn')
        }
      })()
    },
    openLibrary: (libraryId, name) => {
      set({ scanProgress: null })
      const open = get().tabs.find((t) => t.libraryId === libraryId)
      if (open) {
        if (open.id === get().activeTabId) {
          void window.windowApi.library.open(libraryId).catch(() => undefined)
          get().reloadActiveLibrary()
        } else {
          get().openTab(open.id)
        }
      } else {
        get().createLibraryTab(libraryId, name)
      }
    },

    tabs: [],
    activeTabId: '',
    openTab: (id) => {
      const switching = id !== get().activeTabId
      if (switching && !canLeaveLightbox()) return
      if (switching) rememberLoadedAssets()
      set({ activeTabId: id, ...(switching ? clearedAssetView() : {}) })
      get().persistTabs()
      const t = get().tabs.find((x) => x.id === id)
      if (t?.libraryId != null) {
        get().reloadActiveLibrary(true)
      }
      else if (!t?.libraryId) set({ assets: [], folderPaths: [], physicalFolderPaths: [], folderEditPath: null, mode: 'empty' })
    },
    moveTab: (id, toIndex) => {
      const { tabs } = get()
      const from = tabs.findIndex((t) => t.id === id)
      if (from < 0) return
      const to = Math.max(0, Math.min(tabs.length - 1, toIndex))
      if (from === to) return
      const next = [...tabs]
      const [tab] = next.splice(from, 1)
      next.splice(to, 0, tab)
      set({ tabs: next })
      get().persistTabs()
    },
    closeTab: (id) => {
      const { tabs, activeTabId } = get()
      const idx = tabs.findIndex((t) => t.id === id)
      const rest = tabs.filter((t) => t.id !== id)
      const nextActive = id === activeTabId ? (rest[Math.max(0, idx - 1)]?.id ?? '') : activeTabId
      const switching = id === activeTabId
      if (switching && !canLeaveLightbox()) return
      if (switching) rememberLoadedAssets()
      const closing = tabs.find((t) => t.id === id)
      if (closing?.libraryId != null && !rest.some((t) => t.libraryId === closing.libraryId)) {
        assetCache.delete(closing.libraryId)
        folderCache.delete(closing.libraryId)
        dirtyLibraries.delete(closing.libraryId)
      }
      set({ tabs: rest, activeTabId: nextActive, ...(switching ? clearedAssetView() : {}) })
      get().persistTabs()
      if (!nextActive) {
        set({ assets: [], folderPaths: [], physicalFolderPaths: [], folderEditPath: null, mode: 'empty' })
        return
      }
      const t = rest.find((x) => x.id === nextActive)
      if (t?.libraryId != null) {
        void window.windowApi.library.open(t.libraryId).catch(() => undefined)
        get().reloadActiveLibrary(true)
      } else {
        set({ assets: [], folderPaths: [], physicalFolderPaths: [], folderEditPath: null, mode: 'empty' })
      }
    },
    createLibraryTab: (libraryId, name) => {
      if (!canLeaveLightbox()) return
      rememberLoadedAssets()
      tabSeq++
      const tab: LibraryTab = { id: `dblib-${libraryId}-${tabSeq}`, name, libraryId }
      set((s) => ({ tabs: [...s.tabs, tab], activeTabId: tab.id, ...clearedAssetView() }))
      get().persistTabs()
      void window.windowApi.library.open(libraryId).catch(() => undefined)
      get().reloadActiveLibrary(true)
    },
    persistTabs: () => {
      const ids = get().tabs.filter((t) => t.libraryId != null).map((t) => t.libraryId as number)
      void window.windowApi.tabs.save(ids).catch(() => undefined)
      void window.windowApi.state.set('activeTabLibrary', String(get().tabs.find((t) => t.id === get().activeTabId)?.libraryId ?? '')).catch(() => undefined)
    },

    mode: 'empty',
    scanProgress: null,
    thumbProgress: null,
    setThumbProgress: (p) => set({ thumbProgress: p }),
    transferProgress: null,
    setTransferProgress: (p) => set({ transferProgress: p }),
    purgeProgress: null,
    setPurgeProgress: (p) => set({ purgeProgress: p }),
    confirmRequest: null,
    askConfirm: (request) => new Promise<boolean>((resolve) => {
      confirmResolve?.(false)
      confirmResolve = resolve
      set({
        confirmRequest: {
          title: request.title,
          message: request.message,
          confirmLabel: request.confirmLabel ?? '确定',
          tone: request.tone ?? 'normal'
        }
      })
    }),
    resolveConfirm: (ok) => {
      const resolve = confirmResolve
      confirmResolve = null
      set({ confirmRequest: null })
      resolve?.(ok)
    },
    toast: null,
    /** 一次性提示:定时清空,并让后一条覆盖前一条 */
    showToast: (text, kind = 'ok', keys) => {
      set({ toast: { text, kind, ...(keys && keys.length > 0 ? { keys } : {}) } })
      const current = get().toast
      window.setTimeout(() => {
        if (get().toast === current) set({ toast: null })
      }, 2600)
    },
    setAssets: (list) => set({ assets: list }),
    applyAssetDelta: (libraryId, assetIds) => {
      // S1-7 增量合并:只对当前活动库生效;其他库的事件直接丢弃(该库激活时会全量重拉)
      const t = get().tabs.find((x) => x.id === get().activeTabId)
      if (t?.libraryId !== libraryId) {
        dirtyLibraries.add(libraryId)
        return
      }
      if (!Array.isArray(assetIds) || assetIds.length === 0) {
        get().reloadActiveLibrary()
        return
      }
      /* 先标脏:这次增量若被切库顶替,缓存就不完整,下次激活必须重拉 */
      dirtyLibraries.add(libraryId)
      const request = ++deltaSeq
      void window.windowApi.assets.rows(libraryId, assetIds).then((r) => {
        if (request !== deltaSeq) return
        /* 请求飞行期间切了库:结果不属于当前界面,缓存留脏标记等下次激活重拉 */
        if (get().tabs.find((x) => x.id === get().activeTabId)?.libraryId !== libraryId) return
        const incoming = r.assets as unknown as Record<string, unknown>[]
        if (!Array.isArray(incoming)) return
        dirtyLibraries.delete(libraryId)
        set((s) => {
          const rows = incoming.map(rowToAsset)
          const byId = new Map(rows.map((a) => [a.dbId as number, a]))
          const idSet = new Set(byId.keys())
          const requested = new Set(assetIds)
          const keep: Asset[] = []
          for (const a of s.assets) {
            if (a.dbId != null && idSet.has(a.dbId)) {
              keep.push(byId.get(a.dbId) as Asset)
            } else if (a.dbId != null && requested.has(a.dbId)) {
              // 事件点名但查询缺席 = 行已硬删,原地剔除
            } else {
              keep.push(a)
            }
          }
          // 新素材插入表头(全量查询按 imported_at DESC, id DESC 排序;增量行都是刚写入的)
          const existing = new Set(keep.map((a) => a.dbId))
          for (const a of rows) {
            if (!existing.has(a.dbId as number)) {
              keep.unshift(a)
            }
          }
          // 增量事件只追加新路径;保留数据库返回的手动顺序,禁止按字母重排已有节点。
          const knownFolders = new Set(s.physicalFolderPaths)
          const additions: string[] = []
          for (const a of rows) for (const f of a.folders) {
            if (!knownFolders.has(f)) {
              knownFolders.add(f)
              additions.push(f)
            }
          }
          const physicalFolderPaths = [...s.physicalFolderPaths, ...additions]
          if (additions.length > 0) folderCache.set(libraryId, physicalFolderPaths)
          return {
            assets: keep,
            folderPaths: physicalFolderPaths,
            physicalFolderPaths
          }
        })
      }).catch(() => {
        // 增量通道异常退全量,保证一致性优先于省流量
        get().reloadActiveLibrary()
      })
    },
    reloadActiveLibrary: (reuseCache = false) => {
      const t = get().tabs.find((x) => x.id === get().activeTabId)
      if (t?.libraryId == null) {
        set({ assets: [], folderPaths: [], physicalFolderPaths: [], folderEditPath: null, mode: 'empty' })
        return
      }
      const libraryId = t.libraryId
      bindLibraryView(libraryId)
      const cached = assetCache.get(libraryId)
      const cachedFolders = folderCache.get(libraryId)
      const alreadyLoaded = get().mode === 'library' && loadedLibraryId === libraryId
      const progressive = !cached && !alreadyLoaded
      /* 切库瞬间先把树换成目标库的:主进程虽已缓存,一次 IPC 往返也足够让上一个库的目录闪在屏幕上 */
      set(cachedFolders
        ? { folderPaths: cachedFolders, physicalFolderPaths: cachedFolders, folderStyles: folderStyleCache.get(libraryId) ?? {} }
        : { folderPaths: [], physicalFolderPaths: [], folderEditPath: null, folderStyles: {} })
      /* 第一次打开这个库没有缓存:宁可短暂空网格,也不让上一个库的卡片留在新标签页下被误操作 */
      if (reuseCache && !cached) {
        loadedLibraryId = null
        set({ assets: [], mode: 'library' })
      }
      /* 同一个库的主动刷新不画缓存:内存里那一份比上次离开时更新(乐观编辑、增量合并) */
      if (cached && !(get().mode === 'library' && loadedLibraryId === libraryId)) {
        loadedLibraryId = libraryId
        // 命中缓存也刷新 LRU 顺序,连续来回切时别把正在用的库淘汰掉
        assetCache.delete(libraryId)
        assetCache.set(libraryId, cached)
        set({ assets: cached, mode: 'library' })
      }
      const request = ++reloadSeq
      /* 已被更新的请求顶替、或用户已切到别的库:这次结果(成功或失败)都不再属于当前界面 */
      const superseded = (): boolean =>
        request !== reloadSeq || get().tabs.find((x) => x.id === get().activeTabId)?.libraryId !== libraryId
      let firstPageShown = false
      let loadedPages = 0
      let renderedPages = 0
      const fail = (): void => {
        if (superseded()) return
        /* 已有缓存、已加载或已画出第一页:一次刷新失败不清空可用内容 */
        if (cached || alreadyLoaded || firstPageShown) {
          /* 标脏:下次切回来要重试,否则缓存会一直挡住重拉 */
          dirtyLibraries.add(libraryId)
          get().showToast(
            firstPageShown && !cached && !alreadyLoaded ? '素材列表加载失败，已显示部分内容' : '素材列表刷新失败，继续显示当前列表',
            'warn'
          )
          return
        }
        set({ assets: [], folderPaths: [], physicalFolderPaths: [], folderEditPath: null, mode: 'error' })
        get().showToast('素材库加载失败，请重试', 'warn')
      }
      /* library:open 会先完成库内数据库迁移/重挂;IPC 同源同序,后续 folders/assets 天然排在它后面。 */
      const openRequest = window.windowApi.library?.open?.(libraryId)
      if (openRequest) void openRequest.catch(() => undefined)
      const loadAll = async (): Promise<void> => {
        const pages: Asset[] = []
        let before: { importedAt: string; id: number } | undefined
        for (;;) {
          const r = before
            ? await window.windowApi.assets.list(libraryId, { before })
            : await window.windowApi.assets.list(libraryId)
          if (!('assets' in r) || !Array.isArray(r.assets)) {
            throw new Error('素材列表读取失败')
          }
          pages.push(...(r.assets as unknown as Record<string, unknown>[]).map(rowToAsset))
          loadedPages++
          if (superseded()) return
          /* 冷启动/首次切库:第一页先上屏,后面的页在后台继续追加 */
          if (progressive && !firstPageShown) {
            firstPageShown = true
            renderedPages = loadedPages
            set({ assets: [...pages], mode: 'library' })
          } else if (progressive && loadedPages - renderedPages >= 4) {
            /* 分页很快,按 4 页一批刷新,避免为了显示进度把渲染循环拖慢 */
            renderedPages = loadedPages
            set({ assets: [...pages] })
          }
          if (!r.next) break
          before = r.next
          await new Promise<void>((resolve) => setTimeout(resolve, 0))
        }
        if (superseded()) return
        assetCache.set(libraryId, pages)
        dirtyLibraries.delete(libraryId)
        loadedLibraryId = libraryId
        set({ assets: pages, mode: 'library' })
      }
      const refreshFolders = (): void => {
        /* 目录树让位给首屏素材:assets 第一页先发,侧栏慢一点补上;
           全库目录遍历不再挡住卡片出现。 */
        void window.windowApi.folders.list(libraryId).then((folders) => {
          if (superseded()) return
          const folderPaths = 'paths' in folders ? folders.paths : []
          if ('paths' in folders) folderCache.set(libraryId, folderPaths)
          set((s) => {
            const activeFolder = s.nav.startsWith('folder:') ? s.nav.slice('folder:'.length) : null
            const navValid = activeFolder != null && folderPaths.includes(activeFolder)
            const nav: NavKey = activeFolder != null && !navValid ? 'all' : s.nav
            let collapsedFolders = s.collapsedFolders
            /* 这个库第一次打开:没有可比对的折叠记录,按目录结构收起有子级的文件夹 */
            if ('paths' in folders && !libraryViews.has(libraryId)) {
              collapsedFolders = defaultCollapsedFolders(folderPaths, navValid ? activeFolder : null)
              libraryViews.set(libraryId, { nav, collapsedFolders })
            }
            return {
              folderPaths,
              physicalFolderPaths: folderPaths,
              folderEditPath: s.folderEditPath && folderPaths.includes(s.folderEditPath) ? s.folderEditPath : null,
              nav,
              collapsedFolders,
              /* 目录已不在盘上时导航回退到「全部素材」,残留的文件夹选中会让两行同时高亮 */
              folderSelection: nav !== s.nav && s.folderSelection?.libraryId === libraryId ? null : s.folderSelection
            }
          })
          /* 首次打开生成的默认折叠要落盘,否则重启后同一个库又会全展开 */
          persistUiPrefs()
        }).catch(() => {
          if (superseded()) return
          /* 目录树读失败就不展示上一棵树(可能属于别的库),素材本身照常可用 */
          set({ folderPaths: [], physicalFolderPaths: [], folderEditPath: null })
          get().showToast('素材库文件夹加载失败，请重试', 'warn')
        })
        /* preload 未更新时该方法可能缺席:HMR 只重载渲染层,不能因为一个样式接口就让整个切库链路抛错 */
        const stylesApi = window.windowApi.folders.styles
        const stylesPromise = stylesApi
          ? stylesApi(libraryId)
          : Promise.resolve({ styles: [] as { path: string; icon: string; color: string }[] })
        void stylesPromise.then((r) => {
          if (superseded() || !('styles' in r)) return
          const map: Record<string, FolderStyle> = {}
          for (const style of r.styles) map[style.path] = { icon: style.icon, color: style.color }
          folderStyleCache.set(libraryId, map)
          set({ folderStyles: map })
        }).catch(() => undefined)
      }
      /* 切回未变更的库:缓存就是最新,不再拉几十 MB,但目录/样式仍刷新 */
      if (reuseCache && cached && !dirtyLibraries.has(libraryId)) {
        refreshFolders()
        return
      }
      const loading = loadAll()
      refreshFolders()
      /* 启动时偶发 SQLite WAL/IO 错误:稍等重试一次,不把一次抖动直接变成右下角失败提示 */
      void loading.catch(async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 300))
        if (superseded()) return
        loadAll().catch(fail)
      })
    },
    folderPaths: [],
    physicalFolderPaths: [],
    folderEditPath: null,
    folderStyles: {},
    folderSelection: null,
    folderUndoStack: [],
    deletedFolders: null,
    collapsedFolders: [],
    toggleFolderCollapsed: (path) => {
      set((s) => ({
        collapsedFolders: s.collapsedFolders.includes(path)
          ? s.collapsedFolders.filter((p) => p !== path)
          : [...s.collapsedFolders, path]
      }))
      persistUiPrefs()
    },
    collapsedFormatGroups: [],
    toggleFormatGroup: (type) => {
      set((s) => ({
        collapsedFormatGroups: s.collapsedFormatGroups.includes(type)
          ? s.collapsedFormatGroups.filter((t) => t !== type)
          : [...s.collapsedFormatGroups, type]
      }))
      persistUiPrefs()
    },
    applyFolderStyle: (paths, patch) => {
      const t = get().tabs.find((x) => x.id === get().activeTabId)
      const libraryId = t?.libraryId
      if (libraryId == null || paths.length === 0) return
      set((s) => {
        const next = { ...s.folderStyles }
        for (const path of paths) {
          const current = next[path] ?? { icon: '', color: '' }
          const icon = patch.icon === undefined ? current.icon : patch.icon ?? ''
          const color = patch.color === undefined ? current.color : patch.color ?? ''
          if (!icon && !color) delete next[path]
          else next[path] = { icon, color }
        }
        folderStyleCache.set(libraryId, next)
        return { folderStyles: next }
      })
      void window.windowApi.folders.setStyles(libraryId, paths, patch).then((r) => {
        if ('error' in r) get().showToast(r.error, 'warn')
      }).catch(() => get().showToast('文件夹样式保存失败', 'warn'))
    },    refreshFolders: () => {
      const t = get().tabs.find((x) => x.id === get().activeTabId)
      const libraryId = t?.libraryId
      if (libraryId == null) return
      void window.windowApi.folders.list(libraryId).then((r) => {
        /* 失败不改目录树:留下与磁盘不符的中间态比维持原样更危险 */
        if (!('paths' in r)) {
          get().showToast('目录列表刷新失败，目录树保持原样', 'warn')
          return
        }
        folderCache.set(libraryId, r.paths)
        set((s) => {
          const activeFolder = s.nav.startsWith('folder:') ? s.nav.slice('folder:'.length) : null
          const nav: NavKey = activeFolder != null && !r.paths.includes(activeFolder) ? 'all' : s.nav
          return {
            folderPaths: r.paths,
            physicalFolderPaths: r.paths,
            folderEditPath: s.folderEditPath && r.paths.includes(s.folderEditPath) ? s.folderEditPath : null,
            nav,
            folderSelection: nav !== s.nav && s.folderSelection?.libraryId === libraryId ? null : s.folderSelection
          }
        })
        persistUiPrefs()
      }).catch(() => {
        get().showToast('目录列表刷新失败，目录树保持原样', 'warn')
      })
    },
    createFolder: (parentPath = '') => {
      const t = get().tabs.find((x) => x.id === get().activeTabId)
      if (t?.libraryId == null) return
      const libraryId = t.libraryId
      set({ folderCtxMenu: null })
      void window.windowApi.folders.create(libraryId, parentPath).then((r) => {
        if ('error' in r) {
          get().showToast(r.error, 'warn')
          return
        }
        set((s) => ({
          folderEditPath: r.path,
          nav: `folder:${r.path}` as NavKey,
          folderSelection: { libraryId, paths: [r.path], anchor: r.path },
          collapsedFolders: parentPath ? s.collapsedFolders.filter((path) => path !== parentPath) : s.collapsedFolders
        }))
        get().refreshFolders()
      }).catch(() => {
        get().showToast('新建子文件夹失败,请重试', 'warn')
      })
    },
    renameFolder: (path, name) => {
      const t = get().tabs.find((x) => x.id === get().activeTabId)
      set({ folderEditPath: null })
      if (t?.libraryId == null) return
      const libraryId = t.libraryId
      void window.windowApi.folders.rename(libraryId, path, name).then((r) => {
        if ('error' in r) {
          get().showToast(r.error, 'warn')
          get().refreshFolders()
          return
        }
        set((s) => {
          const folderStyles = rebaseStyleMap(s.folderStyles, path, r.path)
          folderStyleCache.set(libraryId, folderStyles)
          return {
            nav: rebaseFolderNav(s.nav, path, r.path),
            folderSelection: rebaseFolderSelection(s.folderSelection, libraryId, path, r.path),
            collapsedFolders: s.collapsedFolders.map((item) => rebaseFolderPath(item, path, r.path)),
            folderStyles
          }
        })
        get().refreshFolders()
      })
    },
    cancelFolderRename: () => set({ folderEditPath: null }),
    beginFolderRename: (path) => {
      const libraryId = activeLibraryIdOf(get())
      set({
        folderEditPath: path,
        nav: `folder:${path}` as NavKey,
        folderSelection: libraryId != null ? { libraryId, paths: [path], anchor: path } : get().folderSelection,
        folderCtxMenu: null
      })
    },
    moveFolder: (source, target, placement) => {
      const t = get().tabs.find((x) => x.id === get().activeTabId)
      if (t?.libraryId == null) return
      const libraryId = t.libraryId
      const optimistic = optimisticFolderMove(get().folderPaths, source, target, placement)
      if (optimistic.conflict) {
        get().showToast('目标位置已有同名文件夹', 'warn')
        return
      }
      const optimisticStyles = rebaseStyleMap(get().folderStyles, source, optimistic.path)
      folderStyleCache.set(libraryId, optimisticStyles)
      set((s) => ({
        folderPaths: optimistic.paths,
        physicalFolderPaths: optimistic.paths,
        nav: rebaseFolderNav(s.nav, source, optimistic.path),
        folderSelection: rebaseFolderSelection(s.folderSelection, libraryId, source, optimistic.path),
        folderEditPath: s.folderEditPath ? rebaseFolderPath(s.folderEditPath, source, optimistic.path) : s.folderEditPath,
        collapsedFolders: s.collapsedFolders.map((item) => rebaseFolderPath(item, source, optimistic.path)),
        folderStyles: optimisticStyles,
        assets: s.assets.map((asset) => {
          if (asset.libraryId !== libraryId || !asset.relPath) return asset
          const relPath = rebaseFolderPath(asset.relPath, source, optimistic.path)
          if (relPath === asset.relPath) return asset
          const fingerprint = encodeURIComponent(String(asset.fingerprint ?? ''))
          const originalUrl = `media://${asset.libraryId}/${encodeURIComponent(relPath)}?v=${fingerprint}`
          const previewUrl = thumbUrl(originalUrl)
          return {
            ...asset,
            relPath,
            folders: asset.folders.map((folder) => rebaseFolderPath(folder, source, optimistic.path)),
            previewUrl,
            originalUrl
          }
        })
      }))
      void window.windowApi.folders.move(libraryId, source, target, placement).then((r) => {
        if (!('path' in r) || typeof r.path !== 'string') {
          get().showToast('error' in r ? r.error : '移动文件夹失败,请重试', 'warn')
          get().reloadActiveLibrary()
          return
        }
        set((s) => {
          const folderStyles = rebaseStyleMap(s.folderStyles, optimistic.path, r.path)
          folderStyleCache.set(libraryId, folderStyles)
          return {
            nav: rebaseFolderNav(s.nav, optimistic.path, r.path),
            folderSelection: rebaseFolderSelection(s.folderSelection, libraryId, optimistic.path, r.path),
            collapsedFolders: s.collapsedFolders.map((item) => rebaseFolderPath(item, optimistic.path, r.path)),
            folderStyles
          }
        })
        get().reloadActiveLibrary()
      }).catch(() => {
        get().showToast('移动文件夹失败,请重试', 'warn')
        get().reloadActiveLibrary()
      })
    },
    /**
     * 文件夹跨库移动:结构映射、同名避让、源目录清理全在主进程做,这里只负责提示与刷新。
     *
     * 不做乐观更新 —— 跨库落点(目标库同名目录合并、同名文件 `名称 (2).ext` 避让)
     * 由主进程决定,先猜一个再回滚只会让界面闪两次。`assets:changed` 会把两侧都刷新。
     */
    moveFolderToLibrary: (sourceLibraryId, path, targetLibraryId, destFolder = '') => {
      const targetName = get().libraries.find((lib) => lib.id === targetLibraryId)?.name ?? '目标资产库'
      void window.windowApi.folders.transfer(sourceLibraryId, targetLibraryId, path, destFolder).then((result) => {
        get().setTransferProgress(null)
        if ('error' in result) {
          get().showToast(result.error, 'warn')
          /* 同库剪切可能已移动了前半批文件,失败后必须回读磁盘/库的真实状态 */
          get().reloadActiveLibrary()
          return
        }
        const skipped = result.skipped > 0 ? `，跳过 ${result.skipped} 个不可用素材` : ''
        const kept = result.keptSource > 0 ? `，${result.keptSource} 个源文件未能删除，目录已保留` : ''
        get().showToast(
          `已移动到「${targetName}」：${result.transferred} 个素材${skipped}${kept}`,
          result.skipped > 0 || result.keptSource > 0 ? 'warn' : 'ok'
        )
        get().reloadActiveLibrary()
      }).catch(() => {
        get().setTransferProgress(null)
        get().showToast('移动到资产库失败,请重试', 'warn')
      })
    },
    /**
     * 侧栏点选文件夹的选中语义(与卡片一致):
     * - 无修饰键:替换为单选(导航由调用方 setNav 负责)
     * - Shift:从锚点按可见顺序重算区间并整体替换,锚点不动,便于继续缩选区
     * - Ctrl/Cmd:单项 toggle,其余保持不变
     */
    clickFolder: (libraryId, path, options) =>
      set((s) => {
        const previous =
          s.folderSelection?.libraryId === libraryId
            ? s.folderSelection
            : { libraryId, paths: [] as string[], anchor: null }
        if (options?.shift) {
          const order = options.order ?? []
          const anchor = previous.anchor ?? path
          const start = order.indexOf(anchor)
          const end = order.indexOf(path)
          const range =
            start >= 0 && end >= 0 ? order.slice(Math.min(start, end), Math.max(start, end) + 1) : [path]
          return { folderSelection: { libraryId, paths: range, anchor } }
        }
        if (options?.toggle) {
          const paths = previous.paths.includes(path)
            ? previous.paths.filter((item) => item !== path)
            : [...previous.paths, path]
          return { folderSelection: { libraryId, paths, anchor: path } }
        }
        return { folderSelection: { libraryId, paths: [path], anchor: path } }
      }),
    clearFolderSelection: () => {
      if (get().folderSelection) set({ folderSelection: null })
    },
    trashFolder: (input) => {
      const requested = normalizeFolderTargets(Array.isArray(input) ? input : [input])
      if (requested.length === 0) return
      const t = get().tabs.find((x) => x.id === get().activeTabId)
      const libraryId = t?.libraryId
      if (libraryId == null) return
      set({ folderCtxMenu: null })
      const single = requested.length === 1
      const label = single ? requested[0].split('/').pop() ?? requested[0] : `${requested.length} 个文件夹`
      const clearFolderState = (s: ReturnType<typeof useUI.getState>): Partial<ReturnType<typeof useUI.getState>> => {
        const activeFolder = s.nav.startsWith('folder:') ? s.nav.slice('folder:'.length) : null
        const leavingFolder = isUnderAnyFolder(activeFolder, requested)
        let folderSelection = s.folderSelection
        if (folderSelection?.libraryId === libraryId) {
          const paths = folderSelection.paths.filter((item) => !isUnderAnyFolder(item, requested))
          folderSelection = leavingFolder || paths.length === 0
            ? null
            : {
                ...folderSelection,
                paths,
                anchor: folderSelection.anchor && paths.includes(folderSelection.anchor) ? folderSelection.anchor : paths[0]
              }
        }
        return {
          /* 素材没有消失，只是从目录树回到未分类；选中与灯箱都保留。 */
          nav: leavingFolder ? 'untagged' : s.nav,
          folderSelection,
          folderEditPath: isUnderAnyFolder(s.folderEditPath, requested) ? null : s.folderEditPath,
          collapsedFolders: s.collapsedFolders.filter((item) => !isUnderAnyFolder(item, requested))
        }
      }
      void (async () => {
        const counted = await window.windowApi.folders.count(libraryId, requested).catch(() => null)
        if (!counted || 'error' in counted) {
          get().showToast(counted && 'error' in counted ? counted.error : '无法读取文件夹内容', 'warn')
          return
        }
        if (counted.count > 0) {
          const ok = await get().askConfirm({
            title: single ? `删除文件夹「${label}」？` : `删除 ${requested.length} 个文件夹？`,
            message: `其中的 ${counted.count} 个素材会回到「未分类」。删除后可按 Ctrl+Z 撤回，素材和文件夹都会回到原位。`,
            confirmLabel: '删除',
            tone: 'danger'
          })
          if (!ok) return
        }
        const r = await window.windowApi.folders.trash(libraryId, requested).catch(() => null)
        if (!r || 'error' in r) {
          get().showToast(r && 'error' in r ? r.error : '删除文件夹失败,请重试', 'warn')
          return
        }
        const deletedPaths = r.paths.length + r.permanentPaths.length > 0
          ? [...r.paths, ...r.permanentPaths]
          : requested
        set((s) => {
          const folderPaths = s.folderPaths.filter((item) => !isUnderAnyFolder(item, deletedPaths))
          const physicalFolderPaths = s.physicalFolderPaths.filter((item) => !isUnderAnyFolder(item, deletedPaths))
          return {
            ...clearFolderState(s),
            assets: s.assets.map((asset) =>
              asset.libraryId === libraryId && isUnderAnyFolder(asset.relPath, deletedPaths)
                ? { ...asset, folders: [] }
                : asset
            ),
            folderPaths,
            physicalFolderPaths,
            folderUndoStack: r.paths.length > 0
              ? [...s.folderUndoStack, { libraryId, paths: r.paths, label, count: r.affectedAssets }].slice(-20)
              : s.folderUndoStack
          }
        })
        const cached = assetCache.get(libraryId)
        if (cached) {
          assetCache.set(libraryId, cached.map((asset) =>
            asset.libraryId === libraryId && isUnderAnyFolder(asset.relPath, deletedPaths)
              ? { ...asset, folders: [] }
              : asset
          ))
        }
        const stale = folderCache.get(libraryId)
        if (stale) folderCache.set(libraryId, stale.filter((item) => !isUnderAnyFolder(item, deletedPaths)))
        /* 回收站里可能正开着:列表要立刻反映这次删除，不必等用户切视图 */
        get().refreshDeletedFolders()
        /* 撤销栈随 uiPrefs 落盘:重启后 Ctrl+Z 仍能撤销这次删除 */
        persistUiPrefs()
        get().showToast(
          r.permanentPaths.length > 0 && r.paths.length === 0
            ? `已永久删除空文件夹「${label}」`
            : r.affectedAssets > 0
              ? `已删除「${label}」，${r.affectedAssets} 个素材已回到未分类`
              : `已删除「${label}」`,
          'ok',
          r.paths.length > 0 ? ['Ctrl', 'Z'] : undefined
        )
      })()
    },
    undoFolderDelete: () => {
      const entry = get().folderUndoStack[get().folderUndoStack.length - 1]
      if (!entry) return false
      set((s) => ({ folderUndoStack: s.folderUndoStack.slice(0, -1) }))
      persistUiPrefs()
      const activeLibraryId = get().tabs.find((x) => x.id === get().activeTabId)?.libraryId ?? null
      void window.windowApi.folders.restore(entry.libraryId, entry.paths).then(async (r) => {
        if ('error' in r) {
          set((s) => ({ folderUndoStack: [...s.folderUndoStack, entry].slice(-20) }))
          persistUiPrefs()
          get().showToast(r.error, 'warn')
          return
        }
        const note = r.ancestors.length > 0 ? `，同时恢复了上级「${r.ancestors.join('、')}」` : ''
        if (activeLibraryId !== entry.libraryId) {
          dirtyLibraries.add(entry.libraryId)
          get().showToast(`已恢复「${entry.label}」${note}`)
          return
        }
        const folders = await window.windowApi.folders.list(entry.libraryId).catch(() => null)
        applyRestoredFolders(entry.libraryId, entry.paths, folders && 'paths' in folders ? folders.paths : null)
        get().refreshDeletedFolders()
        get().showToast(`已恢复「${entry.label}」${note}`)
      }).catch(() => {
        set((s) => ({ folderUndoStack: [...s.folderUndoStack, entry].slice(-20) }))
        persistUiPrefs()
        get().showToast('恢复文件夹失败,请重试', 'warn')
      })
      return true
    },
    refreshDeletedFolders: () => {
      const t = get().tabs.find((x) => x.id === get().activeTabId)
      const libraryId = t?.libraryId
      if (libraryId == null) {
        set({ deletedFolders: null })
        return
      }
      void window.windowApi.folders.deleted(libraryId).then((r) => {
        /* 切库后返回的旧结果不能盖到新库的回收站上 */
        if (get().tabs.find((x) => x.id === get().activeTabId)?.libraryId !== libraryId) return
        set({ deletedFolders: { libraryId, folders: 'folders' in r ? r.folders : [] } })
        if ('error' in r) get().showToast(r.error, 'warn')
      }).catch(() => {
        /* 读失败就当作未知(null):界面不会替用户断言「没有已删除的文件夹」 */
        set({ deletedFolders: null })
        get().showToast('无法读取已删除的文件夹', 'warn')
      })
    },
    restoreDeletedFolder: (path) => {
      const t = get().tabs.find((x) => x.id === get().activeTabId)
      const libraryId = t?.libraryId
      if (libraryId == null) return
      /* 与 Ctrl+Z 共用同一条恢复链路:摘自身墓碑、必要时摘祖先墓碑、回读目录树并恢复素材目录链 */
      const label = path.split('/').pop() ?? path
      void window.windowApi.folders.restore(libraryId, [path]).then(async (r) => {
        if ('error' in r) {
          get().showToast(r.error, 'warn')
          get().refreshDeletedFolders()
          return
        }
        const note = r.ancestors.length > 0 ? `，同时恢复了上级「${r.ancestors.join('、')}」` : ''
        const folders = await window.windowApi.folders.list(libraryId).catch(() => null)
        applyRestoredFolders(libraryId, [path], folders && 'paths' in folders ? folders.paths : null)
        get().refreshDeletedFolders()
        get().showToast(`已恢复「${label}」${note}`)
      }).catch(() => {
        get().showToast('恢复文件夹失败,请重试', 'warn')
        get().refreshDeletedFolders()
      })
    },
    moveAssetsToFolder: (assetIds, folder) => {
      const t = get().tabs.find((x) => x.id === get().activeTabId)
      if (t?.libraryId == null) return
      const requested = new Set(assetIds)
      const ids = get().assets
        .filter((a) => requested.has(a.id) && a.dbId != null && a.libraryId === t.libraryId && !a.missing && !a.deletedAt)
        .map((a) => a.dbId as number)
      if (ids.length === 0) return
      if (ids.length < assetIds.length) get().showToast('部分素材不可处理,本次已跳过', 'warn')

      void window.windowApi.assets.move(t.libraryId, ids, folder).then((r) => {
        if ('error' in r) {
          if (r.moved) get().reloadActiveLibrary()
          get().showToast(r.error, 'warn')
          return
        }
        get().reloadActiveLibrary()
      }).catch(() => {
        get().showToast('移动素材失败,请重试', 'warn')
        get().reloadActiveLibrary()
      })
    },

    nav: 'all',
    // 当前灯箱素材不在新视图时退出；选中/焦点同样只保留仍可见的项。
    // 否则切换目录后 Del 会作用在屏幕上看不到的旧素材上。
    setNav: (nav) => {
      applyViewChange({ nav }, true)
      /* 离开文件夹视图(点了「全部素材」这类系统视图)就没必要留着文件夹选中 */
      if (get().nav === nav && !nav.startsWith('folder:')) set({ folderSelection: null })
    },
    search: '',
    setSearch: (search) => {
      applyViewChange({ search }, false)
    },
    tagGroups: {},
    setTagGroups: (libraryId, groups) => {
      set((s) => {
        const key = String(libraryId)
        const next = { ...s.tagGroups }
        if (groups.length === 0) delete next[key]
        else next[key] = groups
        return { tagGroups: next }
      })
      persistUiPrefs()
    },

    filters: DEFAULT_FILTERS,
    setFilter: (k, v) => {
      applyViewChange({ filters: { ...get().filters, [k]: v } }, false)
    },
    setFormats: (formats) => {
      applyViewChange({ filters: { ...get().filters, formats: [...new Set(formats)] } }, false)
    },
    setTags: (tags) => {
      applyViewChange({ filters: { ...get().filters, tags: [...new Set(tags)] } }, false)
    },
    stripColor: null,
    setStripColor: (stripColor) => {
      applyViewChange({ stripColor }, false)
    },
    cbarOpen: false,
    toggleCbar: () => {
      set((s) => ({ cbarOpen: !s.cbarOpen, openMenu: null, folderCtxMenu: null }))
      persistUiPrefs()
    },

    view: 'waterfall',
    setView: (view) => {
      set({ view, openMenu: null, folderCtxMenu: null })
      persistUiPrefs()
    },
    colw: COLW_DEFAULT,
    display: DISPLAY_DEFAULT,
    setDisplay: (patch) => {
      set((s) => ({ display: { ...s.display, ...patch } }))
      persistUiPrefs()
    },
    setColw: (colw) => {
      set({ colw })
      // S2-9:Ctrl+滚轮每 tick 都到这,落库防抖 300ms(与主窗口 resize 防抖策略对齐),
      // 避免高频 IPC + SQLite 写;视口令牌由 App.tsx 立即更新,不等待防抖
      if (colwPersistTimer) clearTimeout(colwPersistTimer)
      colwPersistTimer = setTimeout(persistUiPrefs, 300)
    },
    inspHidden: false,
    sideWidth: SIDEBAR_DEFAULT,
    setSideWidth: (sideWidth) => {
      set({ sideWidth: clampSidebarWidth(sideWidth) })
      if (sideWidthPersistTimer) clearTimeout(sideWidthPersistTimer)
      sideWidthPersistTimer = setTimeout(persistUiPrefs, 300)
    },
    toggleInspector: () => {
      set((s) => ({ inspHidden: !s.inspHidden }))
      persistUiPrefs()
    },
    modelShade: 'solid',
    setModelShade: (modelShade) => {
      set({ modelShade })
      persistUiPrefs()
    },
    modelHdr: DEFAULT_HDR,
    setModelHdr: (modelHdr) => {
      set({ modelHdr })
      persistUiPrefs()
    },
    modelHdrRotation: DEFAULT_HDR_SETTINGS.rotation,
    setModelHdrRotation: (modelHdrRotation) => {
      set({ modelHdrRotation })
      scheduleHdrPersist()
    },
    modelHdrStrength: DEFAULT_HDR_SETTINGS.strength,
    setModelHdrStrength: (modelHdrStrength) => {
      set({ modelHdrStrength })
      scheduleHdrPersist()
    },
    modelHdrOpacity: DEFAULT_HDR_SETTINGS.opacity,
    setModelHdrOpacity: (modelHdrOpacity) => {
      set({ modelHdrOpacity })
      scheduleHdrPersist()
    },
    modelHdrBlur: DEFAULT_HDR_SETTINGS.blur,
    setModelHdrBlur: (modelHdrBlur) => {
      set({ modelHdrBlur })
      scheduleHdrPersist()
    },

    assets: [],
    setRating: (id, v) =>
      edit(id, { rating: Math.min(5, Math.max(0, v)) }, (a) => ({
        ...a,
        rating: Math.min(5, Math.max(0, v)) as Asset['rating']
      })),
    toggleFavorite: (id) =>
      edit(id, { favorite: get().assets.find((x) => x.id === id)?.favorite ? 0 : 1 }, (a) => ({
        ...a,
        favorite: !a.favorite
      })),
    toggleReviewFlag: (id) =>
      edit(id, { review_flag: get().assets.find((x) => x.id === id)?.reviewFlag ? 0 : 1 }, (a) => ({
        ...a,
        reviewFlag: !a.reviewFlag
      })),
    copySelected: () => {
      const tab = get().tabs.find((item) => item.id === get().activeTabId)
      const libraryId = tab?.libraryId
      if (libraryId == null) return false
      const ids = get().assets
        .filter((asset) => get().selectedSet.has(asset.id) && asset.dbId != null && asset.libraryId === libraryId)
        .map((asset) => asset.dbId as number)
      if (ids.length === 0) return false
      set({ assetClipboard: { libraryId, ids, mode: 'copy' } })
      void window.windowApi.assets.copy(libraryId, ids).then((result) => {
        if ('error' in result) {
          get().showToast(result.error, 'warn')
          return
        }
        const skipped = result.skipped.length
        if (result.mode === 'paths') {
          get().showToast(
            skipped > 0 ? `已复制 ${result.copied} 条路径,${skipped} 个文件已缺失` : `已复制 ${result.copied} 条路径`,
            skipped > 0 ? 'warn' : 'ok'
          )
          return
        }
        get().showToast(
          skipped > 0 ? `已复制 ${result.copied} 个文件,跳过 ${skipped} 个缺失项` : `已复制 ${result.copied} 个文件`,
          skipped > 0 ? 'warn' : 'ok'
        )
      }).catch(() => get().showToast('复制失败,请重试', 'warn'))
      return true
    },
    assetClipboard: null,
    cutSelected: () => {
      const tab = get().tabs.find((item) => item.id === get().activeTabId)
      const libraryId = tab?.libraryId
      if (libraryId == null) return false
      const ids = get().assets
        .filter((asset) => get().selectedSet.has(asset.id) && asset.dbId != null && asset.libraryId === libraryId && !asset.deletedAt && !asset.missing)
        .map((asset) => asset.dbId as number)
      if (ids.length === 0) return false
      set({ assetClipboard: { libraryId, ids, mode: 'cut' } })
      get().showToast(`已剪切 ${ids.length} 个素材，切换到目标资源库后按 Ctrl V 粘贴`)
      return true
    },
    pasteClipboard: () => {
      const clipboard = get().assetClipboard
      const tab = get().tabs.find((item) => item.id === get().activeTabId)
      const targetLibraryId = tab?.libraryId
      if (!clipboard || targetLibraryId == null) return false
      const nav = get().nav
      const folder = nav.startsWith('folder:') ? nav.slice('folder:'.length) : ''
      void window.windowApi.assets.transfer(clipboard.libraryId, targetLibraryId, clipboard.ids, folder, clipboard.mode).then((result) => {
        get().setTransferProgress(null)
        if ('error' in result) {
          get().showToast(result.error, 'warn')
          return
        }
        if (clipboard.mode === 'cut') {
          /* 剪切是移动语义:同一批只粘贴一次,避免二次粘贴得到重复副本 */
          set({ assetClipboard: null })
        }
        /* 粘贴目标就是当前库:无论跨库与否都要重拉,新入库的行才会出现在网格里 */
        get().reloadActiveLibrary()
        const extra = result.skipped > 0 ? `，跳过 ${result.skipped} 个不可用素材` : ''
        const kept = result.keptSource > 0 ? `，${result.keptSource} 个源文件未能删除，已保留原记录` : ''
        get().showToast(
          `${clipboard.mode === 'cut' ? '已移动' : '已复制'} ${result.transferred} 个素材${extra}${kept}`,
          result.skipped > 0 || result.keptSource > 0 ? 'warn' : 'ok'
        )
      }).catch(() => {
        get().setTransferProgress(null)
        get().showToast(`${clipboard.mode === 'cut' ? '移动' : '复制'}素材失败,请重试`, 'warn')
      })
      return true
    },
    /**
     * 重命名素材:改磁盘文件名,库记录随 `assets:changed` 一起刷新。
     *
     * 磁盘是权威来源,所以不在这里先改内存里的 name —— 等主进程改名成功后重新加载,
     * 避免「界面已改名但磁盘没改」的假象。失败时保持原样,不改动内存。
     */
    renameAsset: (id, name) => {
      set({ renaming: false })
      const a = get().assets.find((x) => x.id === id)
      if (!a || a.dbId == null || a.libraryId == null) return
      void window.windowApi.assets.rename(a.libraryId, a.dbId, name).then((r) => {
        if ('error' in r) {
          // 静默失败会让「重命名没反应」无从排查,这里必须报出来,并把内存回读成磁盘上的真实名字
          get().showToast(r.error, 'warn')
          void get().reloadActiveLibrary()
          return
        }
        get().showToast('已重命名')
        void get().reloadActiveLibrary()
      }).catch(() => {
        get().showToast('重命名失败，界面已回读磁盘上的真实名称', 'warn')
        void get().reloadActiveLibrary()
      })
    },
    addTag: (id, name) => {
      const a = get().assets.find((x) => x.id === id)
      if (!a || a.tags.some((t) => t.name === name)) return
      edit(id, {}, (x) => ({ ...x, tags: [...x.tags, { name, color: TAG_COLOR(name) }] }))
      if (a.dbId != null && a.libraryId != null) {
        void window.windowApi.assets.addTag(a.libraryId, a.dbId, name).then((result) => {
          if (result.ok) return
          get().showToast('添加标签失败,请重试', 'warn')
          get().reloadActiveLibrary()
        }).catch(() => {
          get().showToast('添加标签失败,请重试', 'warn')
          get().reloadActiveLibrary()
        })
      }
    },
    removeTag: (id, name) => {
      edit(id, {}, (x) => ({ ...x, tags: x.tags.filter((t) => t.name !== name) }))
      const a = get().assets.find((x) => x.id === id)
      if (a?.dbId != null && a.libraryId != null) {
        void window.windowApi.assets.removeTag(a.libraryId, a.dbId, name).then((result) => {
          if (result.ok) return
          get().showToast('删除标签失败,请重试', 'warn')
          get().reloadActiveLibrary()
        }).catch(() => {
          get().showToast('删除标签失败,请重试', 'warn')
          get().reloadActiveLibrary()
        })
      }
    },
    clearTags: (id) => {
      const a = get().assets.find((x) => x.id === id)
      if (!a || a.tags.length === 0) return
      if (!window.confirm(`清空「${a.name}」的全部标签？此操作不可撤销。`)) return
      set((s) => ({ assets: s.assets.map((x) => (x.id === id ? { ...x, tags: [] } : x)) }))
      if (a.dbId != null && a.libraryId != null) {
        void window.windowApi.assets.clearTags(a.libraryId, a.dbId).then((result) => {
          if (result.ok) return
          get().showToast('清空标签失败,请重试', 'warn')
          get().reloadActiveLibrary()
        }).catch(() => {
          get().showToast('清空标签失败,请重试', 'warn')
          get().reloadActiveLibrary()
        })
      }
    },
    setNote: (id, note) => edit(id, { note }, (a) => ({ ...a, note })),
    setSourceUrl: (id, url) => edit(id, { source_url: url || null }, (a) => ({ ...a, sourceUrl: url || undefined })),
    trashAsset: (id) => get().trashAssets([id]),
    trashAssets: (ids) => {
      const requested = new Set(ids)
      const targets = get().assets.filter((a) => requested.has(a.id) && !a.deletedAt)
      if (targets.length === 0) return
      const now = new Date().toISOString()
      const deletedIds = new Set(targets.map((a) => a.id))
      set((s) => ({
        assets: s.assets.map((a) => deletedIds.has(a.id)
          ? { ...a, deletedAt: now, previewUrl: a.originalUrl }
          : a),
        ...withSelection(s.selectedIds.filter((x) => !deletedIds.has(x))),
        activeId: s.activeId && deletedIds.has(s.activeId) ? null : s.activeId,
        focusedCardId: s.focusedCardId && deletedIds.has(s.focusedCardId) ? null : s.focusedCardId,
        selectionAnchorId: s.selectionAnchorId && deletedIds.has(s.selectionAnchorId) ? null : s.selectionAnchorId,
        renaming: s.renaming && (!s.activeId || !deletedIds.has(s.activeId)),
        lightboxId: s.lightboxId && deletedIds.has(s.lightboxId) ? null : s.lightboxId,
        cssDirty: s.lightboxId && deletedIds.has(s.lightboxId) ? false : s.cssDirty,
        ctxMenu: null
      }))
      const dbTargets = targets.filter((a) => a.dbId != null && a.libraryId != null)
      const libraryId = dbTargets[0]?.libraryId
      if (libraryId == null) return
      void window.windowApi.assets.trash(libraryId, dbTargets.map((a) => a.dbId as number))
        .then((r) => {
          if (r.failed === 0) return
          get().showToast(`有 ${r.failed} 个素材未能移入回收站,请重试`, 'warn')
          get().reloadActiveLibrary()
        })
        .catch(() => {
          get().showToast('移入回收站失败,请重试', 'warn')
          get().reloadActiveLibrary()
        })
    },
      restoreAsset: (id) => edit(id, { deleted_at: null }, (a) => ({ ...a, deletedAt: undefined, previewUrl: a.originalUrl ? thumbUrl(a.originalUrl) : a.previewUrl })),
    emptyTrash: () => {
      const t = get().tabs.find((x) => x.id === get().activeTabId)
      if (t?.libraryId == null) return
      const libraryId = t.libraryId
      const trashed = get().assets.filter((a) => a.deletedAt)
      const count = trashed.length
      if (!window.confirm(`清空回收站会删除 ${count} 条素材的数据库记录、缩略图缓存与磁盘原文件。确定继续吗?`)) return
      get().setPurgeProgress({ libraryId, done: 0, total: count, label: '正在清空回收站' })
      const done = (r?: { ok: boolean; purged?: number; failed?: number }): void => {
        if (r?.failed) {
          get().showToast(`有 ${r.failed} 条素材的文件未能删除，记录已保留`, 'warn')
          void get().reloadActiveLibrary()
          return
        }
        if (r?.ok !== true) {
          get().showToast('清空回收站失败，记录未被清除', 'warn')
          void get().reloadActiveLibrary()
          return
        }
        forgetAssets(libraryId, new Set(trashed.map((a) => a.id)))
      }
      void window.windowApi.assets.emptyTrash(libraryId)
        .then(done)
        .catch(() => done())
        .finally(() => get().setPurgeProgress(null))
    },
    purgeAsset: (id) => get().purgeAssets([id]),
    purgeAssets: (ids) => {
      const t = get().tabs.find((x) => x.id === get().activeTabId)
      if (t?.libraryId == null) return
      const requested = new Set(ids)
      const targets = get().assets.filter((a) =>
        requested.has(a.id) && a.deletedAt != null && a.dbId != null && a.libraryId === t.libraryId
      )
      const dbIds = targets.map((a) => a.dbId as number)
      if (dbIds.length === 0) return
      if (!window.confirm(`彻底删除 ${dbIds.length} 个素材？将同时删除数据库记录、缩略图缓存与磁盘原文件，且无法撤销。`)) return
      const libraryId = t.libraryId
      const targetIds = new Set(targets.map((a) => a.id))
      get().setPurgeProgress({ libraryId, done: 0, total: dbIds.length, label: '正在彻底删除' })
      const done = (r?: { ok: boolean; purged?: number; failed?: number }): void => {
        if (r?.failed) {
          get().showToast(`有 ${r.failed} 条素材的文件未能删除，记录已保留`, 'warn')
          void get().reloadActiveLibrary()
          return
        }
        if (r?.ok !== true) {
          get().showToast('彻底删除失败，记录未被清除', 'warn')
          void get().reloadActiveLibrary()
          return
        }
        forgetAssets(libraryId, targetIds)
        get().showToast(`已彻底删除 ${r.purged ?? targetIds.size} 个素材，无法撤销`)
      }
      void window.windowApi.assets.purge(libraryId, dbIds)
        .then(done)
        .catch(() => done())
        .finally(() => get().setPurgeProgress(null))
    },

    selectedIds: [],
    selectedSet: new Set<string>(),
    selectionAnchorId: null,
    activeId: null,
    focusedCardId: null,
    /**
     * 单击的选中语义(桌面惯例)：
     * - 无修饰键：替换为单选，检查器与键盘焦点同步切到该卡
     * - Shift：从锚点重算区间并替换选区（锚点不动，便于继续 Shift 缩选区）
     * - Ctrl/Cmd：对单项 toggle，其它卡片保持不变
     */
    clickCard: (id, options) =>
      set((s) => {
        if (options?.shift) {
          const order = options.order ?? s.assets.map((a) => a.id)
          const anchor = s.selectionAnchorId ?? id
          const start = order.indexOf(anchor)
          const end = order.indexOf(id)
          const range =
            start >= 0 && end >= 0
              ? order.slice(Math.min(start, end), Math.max(start, end) + 1)
              : [id]
          return { ...withSelection(range), selectionAnchorId: anchor, activeId: id, focusedCardId: id }
        }
        if (options?.toggle) {
          const selectedIds = s.selectedIds.includes(id)
            ? s.selectedIds.filter((x) => x !== id)
            : [...s.selectedIds, id]
          return { ...withSelection(selectedIds), selectionAnchorId: id, activeId: id, focusedCardId: id }
        }
        return { ...withSelection([id]), selectionAnchorId: id, activeId: id, focusedCardId: id }
      }),
    /** 单选替换（右键 / Space）：不建全量顺序表也不参与区间算法 */
    selectOnly: (id) =>
      set({ ...withSelection([id]), selectionAnchorId: id, activeId: id, focusedCardId: id }),
    selectAllVisible: () =>
      set((s) => {
        const visible = queryAssets(s.assets, {
          nav: s.nav,
          search: s.search,
          filters: s.filters,
          stripColor: s.stripColor
        })
        const selectedIds = visible.map((a) => a.id)
        const lastId = selectedIds[selectedIds.length - 1] ?? null
        return { ...withSelection(selectedIds), selectionAnchorId: lastId, activeId: lastId, focusedCardId: lastId }
      }),
    // 框选拖动会连续调用这里:焦点与检查器必须跟着选区走,不能停在框选前那张。
    setSelectedIds: (ids) => {
      const last = ids[ids.length - 1] ?? null
      set({ ...withSelection(ids), selectionAnchorId: last, activeId: last, focusedCardId: last })
    },
    setFocusedCard: (focusedCardId) => set({ focusedCardId }),
    clearSelection: () =>
      set({ ...withSelection([]), selectionAnchorId: null, activeId: null, focusedCardId: null }),

    renaming: false,
    setRenaming: (renaming) => set({ renaming }),
    /**
     * 从右键菜单开始重命名。
     *
     * 重命名输入框长在检查器里,而检查器渲染的是 activeId 指向的素材;只置 renaming
     * 会让输入框出现在上一次选中的素材上。这里一并把 activeId/focusedCardId 对齐到目标。
     */
    startRenaming: (id) => set({ activeId: id, focusedCardId: id, renaming: true }),

    openMenu: null,
    setOpenMenu: (openMenu) => set(openMenu ? { openMenu, cbarOpen: false, folderCtxMenu: null } : { openMenu }),
    ctxMenu: null,
    setCtxMenu: (ctxMenu) => set(ctxMenu ? { ctxMenu, folderCtxMenu: null } : { ctxMenu }),
    folderCtxMenu: null,
    openFolderContextMenu: (path, x, y) => {
      const t = get().tabs.find((item) => item.id === get().activeTabId)
      if (t?.libraryId == null) return
      set({
        folderCtxMenu: { path, x, y, libraryId: t.libraryId },
        ctxMenu: null,
        openMenu: null,
        cbarOpen: false
      })
    },
    setFolderCtxMenu: (folderCtxMenu) => set({ folderCtxMenu }),

    lightboxId: null,
    lightboxFullscreen: false,
    setLightboxFullscreen: (v) => set({ lightboxFullscreen: v }),
    stripOpen: true,
    toggleStrip: () => {
      set((s) => ({ stripOpen: !s.stripOpen }))
      persistUiPrefs()
    },
    cssDirty: false,
    setCssDirty: (v) => set({ cssDirty: v }),
    openLightbox: (id) => {
      const s = get()
      // 胶片带换片走这里,与 closeLightbox/stepLightbox 共用同一套未保存 CSS 确认。
      if (s.lightboxId && s.lightboxId !== id && s.cssDirty &&
        !window.confirm('CSS 有未保存的修改,切换素材将丢弃这些改动。')) return
      // 同步 activeId:右侧已有的检查器渲染的就是它,这样灯箱里看的那张与检查器显示的始终一致
      set((state) => ({
        lightboxId: id,
        activeId: id,
        focusedCardId: id,
        cssDirty: false,
        // 从胶片带换片时保留全屏;从网格首次打开时仍从普通布局开始。
        lightboxFullscreen: state.lightboxId ? state.lightboxFullscreen : false,
        openMenu: null,
        ctxMenu: null,
        folderCtxMenu: null
      }))
    },
    closeLightbox: () => {
      // Esc / 关闭按钮 / 遮罩点击都经此处:未保存的 CSS 改动必须先确认
      if (get().cssDirty && !window.confirm('CSS 有未保存的修改,关闭将丢弃这些改动。')) return
      set({ lightboxId: null, cssDirty: false, lightboxFullscreen: false })
    },
    stepLightbox: (dir) => {
      const { lightboxId, assets, nav, search, filters, stripColor } = get()
      if (get().cssDirty && !window.confirm('CSS 有未保存的修改,切换素材将丢弃这些改动。')) return
      const visible = queryLightboxAssets(assets, { nav, search, filters, stripColor }, lightboxId)
      if (visible.length === 0) return
      const idx = visible.findIndex((a) => a.id === lightboxId)
      if (idx < 0) return
      const next = Math.min(visible.length - 1, Math.max(0, idx + dir))
      // 跨素材保留全屏态:连续逐张看片时不必每张都重新按一次全屏;activeId 同步跟随检查器
      set({ lightboxId: visible[next].id, activeId: visible[next].id, focusedCardId: visible[next].id, cssDirty: false })
    }
  }
})

export { rowToAsset }
