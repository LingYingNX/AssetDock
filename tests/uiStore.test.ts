import { describe, expect, it, vi } from 'vitest'
import { queryAssets, DEFAULT_FILTERS } from '../src/renderer/src/data/query'
import { tagNavKey } from '../src/renderer/src/data/tag-nav'
import { CSS_SHELL_VERSION, DOCUMENT_RENDERER_VERSION, MODEL_THUMB_RENDERER, SVG_THUMB_RENDERER, THUMB_CACHE_VERSION } from '../src/shared/thumbnailConfig'

describe('UI store', () => {
  it('creates media URLs from the local library path', async () => {
    vi.stubGlobal('window', { windowApi: {} })
    const { rowToAsset } = await import('../src/renderer/src/store/ui')
    const asset = rowToAsset({
      id: 3,
      library_id: 7,
      rel_path: 'same.jpg',
      fingerprint: 'fp',
      type: 'image',
      format: 'JPG',
      name: 'same',
      size_bytes: 1,
      imported_at: '2026-09-05T00:00',
      rating: 0,
      favorite: 0,
      review_flag: 0,
      tags: [],
      palette: '[]'
    })

    // 原图 URL 不带 thumb;卡片预览 URL 指向缩略图缓存
    expect(asset.originalUrl).toBe('media://7/same.jpg?v=fp')
    // 缓存键要同时带缩略图、文档、CSS、SVG 与三维渲染版本:只带前者时改了渲染规则 URL 不变,
    // 浏览器会一直回旧图,表现为「改了没效果」。
    expect(asset.previewUrl).toBe(
      `media://7/same.jpg?v=fp&thumb=1&tv=${THUMB_CACHE_VERSION}-${DOCUMENT_RENDERER_VERSION}-${CSS_SHELL_VERSION}-${SVG_THUMB_RENDERER}-${MODEL_THUMB_RENDERER}`
    )
  })
  it('does not request thumbnails for assets already in the trash', async () => {
    vi.stubGlobal('window', { windowApi: {} })
    const { rowToAsset } = await import('../src/renderer/src/store/ui')
    const asset = rowToAsset({
      id: 5,
      library_id: 7,
      rel_path: 'trashed.jpg',
      fingerprint: 'fp',
      type: 'image',
      format: 'JPG',
      name: 'trashed',
      size_bytes: 1,
      imported_at: '2026-09-05T00:00',
      rating: 0,
      favorite: 0,
      review_flag: 0,
      tags: [],
      palette: '[]',
      deleted_at: '2026-09-27T00:00:00.000Z'
    })

    // 回收站素材的缩略图已清理,预览必须回退原图,否则 media:// 会把缓存写回来
    expect(asset.originalUrl).toBe('media://7/trashed.jpg?v=fp')
    expect(asset.previewUrl).toBe('media://7/trashed.jpg?v=fp')
  })

  it('uses the local path for asset classification', async () => {
    vi.stubGlobal('window', { windowApi: {} })
    const { rowToAsset } = await import('../src/renderer/src/store/ui')
    const asset = rowToAsset({
      id: 4,
      library_id: 7,
      rel_path: 'target/child/reference/same.jpg',
      fingerprint: 'fp',
      type: 'image',
      format: 'JPG',
      name: 'same',
      size_bytes: 1,
      imported_at: '2026-09-05T00:00',
      rating: 0,
      favorite: 0,
      review_flag: 0,
      tags: [],
      palette: '[]'
    })

    expect(asset.folders).toEqual(['target', 'target/child', 'target/child/reference'])
    expect(queryAssets([asset], {
      nav: 'folder:target',
      search: '',
      filters: DEFAULT_FILTERS,
      stripColor: null
    })).toEqual([asset])
  })

  it('reloads before reporting a partially completed move', async () => {
    const calls: string[] = []
    vi.stubGlobal('window', {
      setTimeout,
      clearTimeout,
      windowApi: {
        assets: {
          move: vi.fn().mockResolvedValue({ error: 'second asset failed', moved: 1 })
        }
      }
    })
    const { useUI } = await import('../src/renderer/src/store/ui')
    useUI.setState({
      toast: null,
      showToast: (text: string) => calls.push(`alert:${text}`),
      tabs: [{ id: 'library-1', name: 'Library', libraryId: 1 }],
      activeTabId: 'library-1',
      assets: [
        { id: 'a1', dbId: 1, libraryId: 1, type: 'image', format: 'JPG', name: 'one', sizeBytes: 1, importedAt: '2026-09-05T00:00', rating: 0, favorite: false, reviewFlag: false, tags: [], folders: [], note: '', palette: [], previewUrl: '', originalUrl: '', absPath: '' },
        { id: 'a2', dbId: 2, libraryId: 1, type: 'image', format: 'JPG', name: 'two', sizeBytes: 1, importedAt: '2026-09-05T00:00', rating: 0, favorite: false, reviewFlag: false, tags: [], folders: [], note: '', palette: [], previewUrl: '', originalUrl: '', absPath: '' }
      ],
      reloadActiveLibrary: vi.fn(() => calls.push('reload'))
    })

    useUI.getState().moveAssetsToFolder(['a1', 'a2'], 'target')
    await vi.waitFor(() => expect(calls).toEqual(['reload', 'alert:second asset failed']))
  })

  it('closes the lightbox when switching the sidebar view', async () => {
    const confirm = vi.fn(() => true)
    vi.stubGlobal('window', {
      setTimeout,
      clearTimeout,
      confirm,
      windowApi: { state: { set: vi.fn().mockResolvedValue({ ok: true }) } }
    })
    const { useUI } = await import('../src/renderer/src/store/ui')
    useUI.setState({ nav: 'all', lightboxId: 'a1', lightboxFullscreen: true, cssDirty: true })

    useUI.getState().setNav('folder:测试')

    expect(useUI.getState().nav).toBe('folder:测试')
    expect(useUI.getState().lightboxId).toBeNull()
    expect(useUI.getState().lightboxFullscreen).toBe(false)
    expect(useUI.getState().cssDirty).toBe(false)
    expect(confirm).toHaveBeenCalled()
  })

  it('keeps the lightbox when its asset belongs to the new view', async () => {
    vi.stubGlobal('window', {
      setTimeout,
      clearTimeout,
      windowApi: { state: { set: vi.fn().mockResolvedValue({ ok: true }) } }
    })
    const { useUI } = await import('../src/renderer/src/store/ui')
    useUI.setState({
      nav: 'all',
      search: '',
      filters: DEFAULT_FILTERS,
      stripColor: null,
      cssDirty: false,
      assets: [{ id: 'a1', type: 'image', format: 'JPG', name: 'one', sizeBytes: 1, importedAt: '2026-09-05T00:00', rating: 0, favorite: false, tags: [], folders: ['测试'], note: '', palette: [] }],
      lightboxId: 'a1'
    })

    useUI.getState().setNav('folder:测试')

    expect(useUI.getState().nav).toBe('folder:测试')
    expect(useUI.getState().lightboxId).toBe('a1')
  })

  it('moves assets without changing the active view and refreshes the library', async () => {
    const move = vi.fn().mockResolvedValue({ moved: 1 })
    const reload = vi.fn()
    vi.stubGlobal('window', { windowApi: { assets: { move } } })
    const { useUI } = await import('../src/renderer/src/store/ui')
    useUI.setState({
      tabs: [{ id: 'library-1', name: 'Library', libraryId: 1 }],
      activeTabId: 'library-1',
      nav: 'folder:target',
      assets: [{ id: 'a1', dbId: 1, libraryId: 1, type: 'image', format: 'JPG', name: 'one', sizeBytes: 1, importedAt: '2026-09-05T00:00', rating: 0, favorite: false, reviewFlag: false, tags: [], folders: ['target'], note: '', palette: [], previewUrl: '', originalUrl: '', absPath: '' }],
      reloadActiveLibrary: reload
    })

    useUI.getState().moveAssetsToFolder(['a1'], '')

    await vi.waitFor(() => {
      expect(move).toHaveBeenCalledWith(1, [1], '')
      expect(useUI.getState().nav).toBe('folder:target')
      expect(reload).toHaveBeenCalled()
    })
  })

  it('updates the folder tree immediately while a folder move is pending', async () => {
    let resolveMove: (value: { path: string }) => void = () => {}
    const pending = new Promise<{ path: string }>((resolve) => { resolveMove = resolve })
    const move = vi.fn(() => pending)
    const reload = vi.fn()
    vi.stubGlobal('window', { windowApi: { folders: { move } } })
    const { useUI } = await import('../src/renderer/src/store/ui')
    useUI.setState({
      tabs: [{ id: 'library-1', name: 'Library', libraryId: 1 }],
      activeTabId: 'library-1',
      nav: 'folder:source',
      folderPaths: ['source', 'target', 'target/existing'],
      physicalFolderPaths: ['source', 'target', 'target/existing'],
      assets: [],
      collapsedFolders: ['source', 'source/child'],
      folderSelection: { libraryId: 1, paths: ['source'], anchor: 'source' },
      reloadActiveLibrary: reload
    })

    useUI.getState().moveFolder('source', 'target', 'inside')

    expect(useUI.getState().folderPaths).toEqual(['target', 'target/existing', 'target/source'])
    expect(useUI.getState().physicalFolderPaths).toEqual(['target', 'target/existing', 'target/source'])
    expect(useUI.getState().nav).toBe('folder:target/source')
    expect(useUI.getState().collapsedFolders).toEqual(['target/source', 'target/source/child'])
    expect(useUI.getState().folderSelection?.paths).toEqual(['target/source'])
    expect(move).toHaveBeenCalledWith(1, 'source', 'target', 'inside')
    expect(reload).not.toHaveBeenCalled()

    resolveMove({ path: 'target/source' })
    await vi.waitFor(() => expect(reload).toHaveBeenCalled())
  })

  it('rejects a same-name folder move without touching the tree or IPC', async () => {
    const move = vi.fn()
    const toasts: string[] = []
    vi.stubGlobal('window', { setTimeout, clearTimeout, windowApi: { folders: { move } } })
    const { useUI } = await import('../src/renderer/src/store/ui')
    useUI.setState({
      tabs: [{ id: 'library-1', name: 'Library', libraryId: 1 }],
      activeTabId: 'library-1',
      folderPaths: ['source', 'target', 'target/source'],
      physicalFolderPaths: ['source', 'target', 'target/source'],
      assets: [],
      showToast: (text: string) => toasts.push(text)
    })

    useUI.getState().moveFolder('source', 'target', 'inside')

    expect(useUI.getState().folderPaths).toEqual(['source', 'target', 'target/source'])
    expect(toasts).toEqual(['目标位置已有同名文件夹'])
    expect(move).not.toHaveBeenCalled()
  })

  it('moves a trashed folder tree to uncategorized and keeps it undoable', async () => {
    const count = vi.fn().mockResolvedValue({ count: 3 })
    const trash = vi.fn().mockResolvedValue({ ok: true, affectedAssets: 3, paths: ['tree', 'treehouse'], permanentPaths: [] })
    const deleted = vi.fn().mockResolvedValue({ folders: [{ path: 'tree', deletedAt: '2026-12-17 08:00:00' }] })
    vi.stubGlobal('window', { confirm: () => true, windowApi: { folders: { count, trash, deleted } } })
    const { useUI } = await import('../src/renderer/src/store/ui')
    useUI.setState({
      tabs: [{ id: 'library-1', name: 'Library', libraryId: 1 }],
      activeTabId: 'library-1',
      nav: 'folder:tree',
      folderPaths: ['tree', 'tree/child', 'treehouse'],
      physicalFolderPaths: ['tree', 'tree/child', 'treehouse'],
      folderSelection: { libraryId: 1, paths: ['tree'], anchor: 'tree' },
      folderEditPath: 'tree/child',
      collapsedFolders: ['tree', 'tree/child', 'treehouse'],
      assets: [
        { id: 'a1', libraryId: 1, relPath: 'tree/a.png', type: 'image', format: 'JPG', name: 'a', sizeBytes: 1, importedAt: '2026-09-05T00:00', rating: 0, favorite: false, tags: [], folders: ['tree'], note: '', palette: [] },
        { id: 'a2', libraryId: 1, relPath: 'tree/child/b.png', type: 'image', format: 'JPG', name: 'b', sizeBytes: 1, importedAt: '2026-09-05T00:00', rating: 0, favorite: false, tags: [], folders: ['tree', 'tree/child'], note: '', palette: [] },
        { id: 'a3', libraryId: 1, relPath: 'treehouse/c.png', type: 'image', format: 'JPG', name: 'c', sizeBytes: 1, importedAt: '2026-09-05T00:00', rating: 0, favorite: false, tags: [], folders: ['treehouse'], note: '', palette: [] }
      ],
      selectedIds: ['a1', 'a3'],
      selectedSet: new Set(['a1', 'a3']),
      selectionAnchorId: 'a1',
      activeId: 'a1',
      focusedCardId: 'a1',
      renaming: true,
      lightboxId: 'a1',
      cssDirty: true,
      showToast: vi.fn(),
      askConfirm: async () => true
    })

    useUI.getState().trashFolder(['tree', 'treehouse'])

    await vi.waitFor(() => expect(useUI.getState().folderUndoStack).toHaveLength(1))
    const state = useUI.getState()
    expect(count).toHaveBeenCalledWith(1, ['tree', 'treehouse'])
    expect(trash).toHaveBeenCalledWith(1, ['tree', 'treehouse'])
    expect(state.assets.find((asset) => asset.id === 'a1')?.folders).toEqual([])
    expect(state.assets.find((asset) => asset.id === 'a2')?.folders).toEqual([])
    expect(state.assets.find((asset) => asset.id === 'a3')?.folders).toEqual([])
    expect(state.selectedIds).toEqual(['a1', 'a3'])
    expect([...state.selectedSet]).toEqual(['a1', 'a3'])
    expect(state.selectionAnchorId).toBe('a1')
    expect(state.activeId).toBe('a1')
    expect(state.focusedCardId).toBe('a1')
    expect(state.renaming).toBe(true)
    expect(state.lightboxId).toBe('a1')
    expect(state.cssDirty).toBe(true)
    expect(state.nav).toBe('untagged')
    expect(state.folderPaths).toEqual([])
    expect(state.folderSelection).toBeNull()
    expect(state.folderEditPath).toBeNull()
    expect(state.collapsedFolders).toEqual([])
    expect(state.folderUndoStack[0].paths).toEqual(['tree', 'treehouse'])
    useUI.setState({ cssDirty: false, lightboxId: null })
  })

  it('permanently deletes a file-free folder without adding an undo entry', async () => {
    const count = vi.fn().mockResolvedValue({ count: 0 })
    const trash = vi.fn().mockResolvedValue({ ok: true, affectedAssets: 0, paths: [], permanentPaths: ['empty'] })
    const deleted = vi.fn().mockResolvedValue({ folders: [] })
    const toasts: { text: string; keys?: string[] }[] = []
    vi.stubGlobal('window', { windowApi: { folders: { count, trash, deleted } } })
    const { useUI } = await import('../src/renderer/src/store/ui')
    useUI.setState({
      tabs: [{ id: 'library-1', name: 'Library', libraryId: 1 }],
      activeTabId: 'library-1',
      nav: 'folder:empty',
      folderPaths: ['empty'],
      physicalFolderPaths: ['empty'],
      folderUndoStack: [],
      assets: [],
      showToast: (text: string, _kind?: 'ok' | 'warn', keys?: string[]) => toasts.push({ text, keys })
    })

    useUI.getState().trashFolder('empty')

    await vi.waitFor(() => expect(useUI.getState().folderPaths).toEqual([]))
    expect(trash).toHaveBeenCalledWith(1, ['empty'])
    expect(useUI.getState().folderUndoStack).toEqual([])
    expect(useUI.getState().nav).toBe('untagged')
    expect(toasts.at(-1)).toEqual({ text: '已永久删除空文件夹「empty」', keys: undefined })
  })

  it('restores a soft-deleted folder and puts its assets back in the folder chain', async () => {
    const restore = vi.fn().mockResolvedValue({ ok: true, restored: 1, ancestors: [] })
    const list = vi.fn().mockResolvedValue({ paths: ['tree', 'tree/child', 'treehouse'] })
    const deleted = vi.fn().mockResolvedValue({ folders: [] })
    vi.stubGlobal('window', { windowApi: { folders: { restore, list, deleted } } })
    const { useUI } = await import('../src/renderer/src/store/ui')
    const a1 = { id: 'a1', libraryId: 1, relPath: 'tree/a.png', type: 'image' as const, format: 'JPG' as const, name: 'a', sizeBytes: 1, importedAt: '2026-09-05T00:00', rating: 0 as const, favorite: false, tags: [], folders: [], note: '', palette: [] }
    useUI.setState({
      tabs: [{ id: 'library-1', name: 'Library', libraryId: 1 }],
      activeTabId: 'library-1',
      folderPaths: ['treehouse'],
      physicalFolderPaths: ['treehouse'],
      assets: [a1],
      folderUndoStack: [{ libraryId: 1, paths: ['tree'], label: 'tree', count: 1 }],
      showToast: vi.fn()
    })

    expect(useUI.getState().undoFolderDelete()).toBe(true)
    await vi.waitFor(() => expect(useUI.getState().folderPaths).toEqual(['tree', 'tree/child', 'treehouse']))
    expect(restore).toHaveBeenCalledWith(1, ['tree'])
    expect(useUI.getState().assets[0].folders).toEqual(['tree'])
    expect(useUI.getState().folderPaths).toEqual(['tree', 'tree/child', 'treehouse'])
  })

  it('shows the storage fallback warning after creating a library', async () => {
    const toasts: string[] = []
    vi.stubGlobal('window', {
      setTimeout,
      clearTimeout,
      windowApi: {
        pickFolder: vi.fn().mockResolvedValue('C:/Library'),
        library: {
          create: vi.fn().mockResolvedValue({
            id: 2,
            name: 'Library',
            path: 'C:/Library',
            warning: '素材库无法创建本地数据库，当前会话将使用全局回退数据'
          })
        }
      }
    })
    const { useUI } = await import('../src/renderer/src/store/ui')
    const openLibrary = vi.fn()
    useUI.setState({ toast: null, showToast: (text: string) => toasts.push(text), libraries: [], openLibrary })

    useUI.getState().createLibraryFlow()

    await vi.waitFor(() => expect(toasts).toEqual(['素材库无法创建本地数据库，当前会话将使用全局回退数据']))
    expect(openLibrary).toHaveBeenCalledWith(2, 'Library')
  })

  it('creates a library with the name and directory supplied by the dialog', async () => {
    const create = vi.fn().mockResolvedValue({ id: 3, name: '设计素材库', path: 'C:/Libraries/Design' })
    vi.stubGlobal('window', { windowApi: { library: { create } } })
    const { useUI } = await import('../src/renderer/src/store/ui')
    const openLibrary = vi.fn()
    useUI.setState({ libraries: [], openLibrary })

    await useUI.getState().createLibraryFlow('设计素材库', 'C:/Libraries/Design')

    expect(create).toHaveBeenCalledWith('C:/Libraries/Design', '设计素材库')
    expect(openLibrary).toHaveBeenCalledWith(3, '设计素材库')
  })

  it('selects the current filtered view with Ctrl+A action', async () => {
    vi.stubGlobal('window', { windowApi: {} })
    const { useUI } = await import('../src/renderer/src/store/ui')
    useUI.setState({
      nav: 'folder:人物',
      assets: [
        { id: 'root', type: 'image', format: 'JPG', name: 'root', sizeBytes: 1, importedAt: '2026-09-05T00:00', rating: 0, favorite: false, tags: [], folders: [], note: '', palette: [] },
        { id: 'foldered', type: 'image', format: 'JPG', name: 'foldered', sizeBytes: 1, importedAt: '2026-09-05T00:00', rating: 0, favorite: false, tags: [], folders: ['人物'], note: '', palette: [] }
      ]
    })

    useUI.getState().selectAllVisible()

    expect(useUI.getState().selectedIds).toEqual(['foldered'])
  })

  it('replaces the selection on a plain click, extends it with shift and toggles with ctrl', async () => {
    vi.stubGlobal('window', { windowApi: {} })
    const { useUI } = await import('../src/renderer/src/store/ui')
    const asset = (id: string) => ({ id, type: 'image', format: 'JPG', name: id, sizeBytes: 1, importedAt: '2026-09-05T00:00', rating: 0, favorite: false, tags: [], folders: [], note: '', palette: [] })
    const order = ['a', 'b', 'c']
    useUI.setState({ nav: 'all', assets: [asset('a'), asset('b'), asset('c')] })

    // 无修饰键是单选:上一次的选中被替换,不再是累加
    useUI.getState().clickCard('a', { order })
    expect(useUI.getState().selectedIds).toEqual(['a'])
    useUI.getState().clickCard('b', { order })
    expect(useUI.getState().selectedIds).toEqual(['b'])
    expect(useUI.getState().activeId).toBe('b')
    expect(useUI.getState().focusedCardId).toBe('b')

    // Shift 从锚点重算区间并整体替换;锚点不动,所以再 Shift 能收窄
    useUI.getState().clickCard('a', { order })
    useUI.getState().clickCard('c', { order, shift: true })
    expect(useUI.getState().selectedIds).toEqual(['a', 'b', 'c'])
    useUI.getState().clickCard('b', { order, shift: true })
    expect(useUI.getState().selectedIds).toEqual(['a', 'b'])

    // Ctrl/Cmd 逐张切换:只翻转目标卡,其余保持
    useUI.getState().clickCard('c', { order, toggle: true })
    expect(useUI.getState().selectedIds).toEqual(['a', 'b', 'c'])
    useUI.getState().clickCard('c', { order, toggle: true })
    expect(useUI.getState().selectedIds).toEqual(['a', 'b'])
  })

  it('selects sidebar folders with the same plain/shift/ctrl semantics, scoped to one library', async () => {
    vi.stubGlobal('window', { windowApi: {} })
    const { useUI } = await import('../src/renderer/src/store/ui')
    const order = ['人物', '人物/头像', '场景']
    useUI.setState({ nav: 'all', folderSelection: null })

    // 无修饰键是单选,替换上一次的选中
    useUI.getState().clickFolder(1, '人物', { order })
    expect(useUI.getState().folderSelection).toEqual({ libraryId: 1, paths: ['人物'], anchor: '人物' })
    useUI.getState().clickFolder(1, '场景', { order })
    expect(useUI.getState().folderSelection?.paths).toEqual(['场景'])

    // Shift 从锚点按可见顺序取区间,锚点不动,所以再 Shift 能收窄
    useUI.getState().clickFolder(1, '人物', { order })
    useUI.getState().clickFolder(1, '场景', { order, shift: true })
    expect(useUI.getState().folderSelection?.paths).toEqual(['人物', '人物/头像', '场景'])
    useUI.getState().clickFolder(1, '人物/头像', { order, shift: true })
    expect(useUI.getState().folderSelection?.paths).toEqual(['人物', '人物/头像'])

    // Ctrl 单项切换,其余保持
    useUI.getState().clickFolder(1, '场景', { order, toggle: true })
    expect(useUI.getState().folderSelection?.paths).toEqual(['人物', '人物/头像', '场景'])
    useUI.getState().clickFolder(1, '场景', { order, toggle: true })
    expect(useUI.getState().folderSelection?.paths).toEqual(['人物', '人物/头像'])

    // 另一个库的选中不会继承上一个库的选区
    useUI.getState().clickFolder(2, '人物', { order, shift: true })
    expect(useUI.getState().folderSelection).toEqual({ libraryId: 2, paths: ['人物'], anchor: '人物' })

    // 离开文件夹视图(系统视图)清空选中;folder: 视图保留
    useUI.getState().setNav('folder:人物' as never)
    expect(useUI.getState().folderSelection?.paths).toEqual(['人物'])
    useUI.getState().setNav('all')
    expect(useUI.getState().folderSelection).toBeNull()
  })

  it('single-selects the target without building an order list (right-click and Space)', async () => {
    vi.stubGlobal('window', { windowApi: {} })
    const { useUI } = await import('../src/renderer/src/store/ui')
    const asset = (id: string) => ({ id, type: 'image', format: 'JPG', name: id, sizeBytes: 1, importedAt: '2026-09-05T00:00', rating: 0, favorite: false, tags: [], folders: [], note: '', palette: [] })
    useUI.setState({ nav: 'all', assets: [asset('a'), asset('b'), asset('c')] })

    useUI.getState().setSelectedIds(['a', 'b'])
    useUI.getState().selectOnly('c')

    expect(useUI.getState().selectedIds).toEqual(['c'])
    expect(useUI.getState().selectionAnchorId).toBe('c')
    expect(useUI.getState().activeId).toBe('c')
    expect(useUI.getState().focusedCardId).toBe('c')
  })

  it('reports an Eagle import failure instead of silently rejecting', async () => {
    const toasts: string[] = []
    vi.stubGlobal('window', {
      setTimeout,
      clearTimeout,
      windowApi: {
        pickFolder: vi.fn().mockResolvedValue('E:/图.library'),
        library: { importEagle: vi.fn().mockRejectedValue(new Error('IPC unavailable')) }
      }
    })
    const { useUI } = await import('../src/renderer/src/store/ui')
    useUI.setState({
      toast: null,
      showToast: (text: string) => toasts.push(text),
      tabs: [{ id: 'library-1', name: 'Library', libraryId: 1 }],
      activeTabId: 'library-1',
      scanProgress: null
    })

    useUI.getState().importEagleFlow()

    await vi.waitFor(() => expect(toasts).toEqual(['导入 Eagle 素材失败: IPC unavailable']))
    expect(useUI.getState().scanProgress).toBeNull()
  })
})

describe('restoreUiPrefs', () => {
  // 桩按 key 返回:restoreUiPrefs 现在并行读 uiPrefs 与 preferences(主题段见文件末尾)
  const load = async (stored: string | null) => {
    vi.resetModules()
    vi.stubGlobal('window', {
      windowApi: {
        state: { get: async (key: string) => (key === 'uiPrefs' ? stored : null), set: async () => ({ ok: true }) }
      }
    })
    const mod = await import('../src/renderer/src/store/ui')
    // 用真实 store 的状态断言:恢复函数应直接 setState 到 store
    await mod.restoreUiPrefs()
    return mod.useUI.getState()
  }

  it('applies every stored preference', async () => {
    const s = await load(
      JSON.stringify({
        view: 'list',
        colw: 300,
        inspHidden: true,
        cbarOpen: true,
        modelShade: 'render',
        modelHdr: 'sunset',
        modelHdrRotation: 45,
        modelHdrStrength: 2,
        modelHdrOpacity: 0.3,
        modelHdrBlur: 0.8,
        stripOpen: false,
        tagGroups: {
          '7': [{ id: 'g1', name: '人物', tagNames: ['克鲁鲁'] }]
        }
      })
    )
    expect(s.view).toBe('list')
    expect(s.colw).toBe(300)
    expect(s.inspHidden).toBe(true)
    expect(s.cbarOpen).toBe(true)
    expect(s.modelShade).toBe('render')
    expect(s.modelHdr).toBe('sunset')
    expect(s.modelHdrRotation).toBe(45)
    expect(s.modelHdrStrength).toBe(2)
    expect(s.modelHdrOpacity).toBe(0.3)
    expect(s.modelHdrBlur).toBe(0.8)
    expect(s.stripOpen).toBe(false)
    expect(s.tagGroups).toEqual({
      '7': [{ id: 'g1', name: '人物', tagNames: ['克鲁鲁'] }]
    })
  })

  it('falls back to defaults when nothing is stored', async () => {
    const s = await load(null)
    expect(s.view).toBe('waterfall')
    expect(s.colw).toBe(232)
    expect(s.inspHidden).toBe(false)
    expect(s.cbarOpen).toBe(false)
    expect(s.modelShade).toBe('solid')
    expect(s.modelHdr).toBe('forest')
    expect(s.modelHdrRotation).toBe(0)
    expect(s.modelHdrStrength).toBe(1)
    expect(s.modelHdrOpacity).toBe(0)
    expect(s.modelHdrBlur).toBe(0.5)
    expect(s.tagGroups).toEqual({})
    // 胶片带默认展开:老库里没有这个键时不能把用户的传送带弄没
    expect(s.stripOpen).toBe(true)
    // 撤销栈默认空:没有存过时 Ctrl+Z 应明确地「没有可撤销的删除」
    expect(s.folderUndoStack).toEqual([])
  })

  it('restores the persisted folder undo stack so Ctrl+Z survives a restart', async () => {
    const s = await load(JSON.stringify({
      folderUndoStack: [
        { libraryId: 3, paths: ['tree'], label: 'tree', count: 2 },
        { libraryId: 3, paths: ['tree/child', 'other'], label: '2 个文件夹', count: 0 }
      ]
    }))
    expect(s.folderUndoStack).toEqual([
      { libraryId: 3, paths: ['tree'], label: 'tree', count: 2 },
      { libraryId: 3, paths: ['tree/child', 'other'], label: '2 个文件夹', count: 0 }
    ])
  })

  it('drops the whole undo stack when a stored entry is malformed', async () => {
    const s = await load(JSON.stringify({
      folderUndoStack: [
        { libraryId: 1, paths: ['tree'], label: 'tree', count: 1 },
        { libraryId: 'x', paths: [], label: 'broken', count: 0 }
      ]
    }))
    expect(s.folderUndoStack).toEqual([])
    const notArray = await load(JSON.stringify({ folderUndoStack: 'tree' }))
    expect(notArray.folderUndoStack).toEqual([])
  })

  it('ignores malformed JSON instead of throwing', async () => {
    const s = await load('{not json')
    expect(s.view).toBe('waterfall')
    expect(s.colw).toBe(232)
  })

  it('rejects out-of-range and unknown values field by field', async () => {
    const s = await load(
      JSON.stringify({
        view: 'diagonal',
        colw: 9999,
        inspHidden: 'yes',
        cbarOpen: 1,
        modelShade: 'ghost',
        modelHdr: 'volcano',
        modelHdrRotation: 999,
        modelHdrStrength: -1,
        modelHdrOpacity: 'half',
        modelHdrBlur: 2
      })
    )
    expect(s.view).toBe('waterfall')
    expect(s.colw).toBe(320)
    expect(s.inspHidden).toBe(false)
    expect(s.cbarOpen).toBe(false)
    expect(s.modelShade).toBe('solid')
    expect(s.modelHdr).toBe('forest')
    expect(s.modelHdrRotation).toBe(0)
    expect(s.modelHdrStrength).toBe(1)
    expect(s.modelHdrOpacity).toBe(0)
    expect(s.modelHdrBlur).toBe(0.5)
  })

  it('toggles the filmstrip and persists the new state', async () => {
    vi.resetModules()
    const set = vi.fn(async () => ({ ok: true }))
    vi.stubGlobal('window', {
      windowApi: { state: { get: async () => null, set } }
    })
    const mod = await import('../src/renderer/src/store/ui')
    expect(mod.useUI.getState().stripOpen).toBe(true)

    mod.useUI.getState().toggleStrip()
    expect(mod.useUI.getState().stripOpen).toBe(false)
    expect(set).toHaveBeenCalledWith('uiPrefs', expect.stringContaining('"stripOpen":false'))
  })
})

describe('restoreUiPrefs: 导航记忆', () => {
  const loadNav = async (stored: string | null) => {
    vi.resetModules()
    vi.stubGlobal('window', {
      windowApi: {
        state: { get: async (key: string) => (key === 'uiPrefs' ? stored : null), set: async () => ({ ok: true }) }
      }
    })
    const mod = await import('../src/renderer/src/store/ui')
    await mod.restoreUiPrefs()
    return mod.useUI.getState().nav
  }

  it('restores a folder nav key', async () => {
    await expect(loadNav(JSON.stringify({ nav: 'folder:壁纸图/壁纸' }))).resolves.toBe('folder:壁纸图/壁纸')
  })

  it('restores simple nav keys', async () => {
    await expect(loadNav(JSON.stringify({ nav: 'fav' }))).resolves.toBe('fav')
  })

  /* 侧栏标签组已删除:标签导航没有界面入口,持久化的 tag: 键必须退回「全部素材」, */
  /* 否则重启后会停在一个没有任何界面指示的标签过滤视图上 */
  it('falls back to all for persisted tag nav keys', async () => {
    await expect(loadNav(JSON.stringify({ nav: 'tag:参考' }))).resolves.toBe('all')
    const multi = tagNavKey(['壁纸', '二次元'])
    await expect(loadNav(JSON.stringify({ nav: multi }))).resolves.toBe('all')
  })

  it('falls back to all for unknown or malformed nav values', async () => {
    await expect(loadNav(JSON.stringify({ nav: 'nonsense' }))).resolves.toBe('all')
    await expect(loadNav(JSON.stringify({ nav: 'folder:' }))).resolves.toBe('all')
    await expect(loadNav(JSON.stringify({ nav: 42 }))).resolves.toBe('all')
    await expect(loadNav(JSON.stringify({}))).resolves.toBe('all')
  })
})
describe('restoreUiPrefs: 主题引导', () => {
  /** 伪造最小 DOM + localStorage:theme.ts 只用 documentElement 属性、matchMedia 与 localStorage */
  const loadTheme = async (stored: Record<string, string | null>) => {
    vi.resetModules()
    const attrs: Record<string, string> = {}
    const doc = {
      documentElement: {
        setAttribute: (k: string, v: string): void => { attrs[k] = v },
        removeAttribute: (k: string): void => { delete attrs[k] },
        getAttribute: (k: string): string | null => attrs[k] ?? null
      }
    }
    const setItem = vi.fn((_k: string, _v: string): void => {})
    vi.stubGlobal('document', doc)
    vi.stubGlobal('window', {
      document: doc,
      localStorage: {
        getItem: (key: string): string | null => (stored[key] ?? null),
        setItem
      },
      matchMedia: () => ({ matches: true }),
      windowApi: {
        state: { get: async (key: string) => (stored[key] ?? null), set: async () => ({ ok: true }) }
      }
    })
    const mod = await import('../src/renderer/src/store/ui')
    await mod.restoreUiPrefs()
    return { attrs, setItem, state: mod.useUI.getState() }
  }

  it('applies the saved theme even when no uiPrefs are stored', async () => {
    // 旧实现里 uiPrefs 缺失会整段 return,连主题一起跳过  这里锁住拆分后的行为
    const { attrs, setItem } = await loadTheme({ preferences: JSON.stringify({ theme: 'dark' }) })
    expect(attrs['data-theme']).toBe('dark')
    expect(setItem).toHaveBeenCalledWith('mediahub.theme', 'dark')
  })

  it('keeps the attribute absent for light and still writes the mirror', async () => {
    const { attrs, setItem } = await loadTheme({ preferences: JSON.stringify({ theme: 'light' }) })
    expect(attrs['data-theme']).toBeUndefined()
    expect(setItem).toHaveBeenCalledWith('mediahub.theme', 'light')
  })

  it('applies and mirrors frosted and acrylic themes from preferences', async () => {
    for (const theme of ['frosted', 'acrylic'] as const) {
      const { attrs, setItem } = await loadTheme({ preferences: JSON.stringify({ theme }) })
      expect(attrs['data-theme']).toBe(theme)
      expect(setItem).toHaveBeenCalledWith('mediahub.theme', theme)
    }
  })

  it('does not overwrite the first-paint mirror when the preferences read fails', async () => {
    vi.resetModules()
    const attrs: Record<string, string> = { 'data-theme': 'dark' }
    const setItem = vi.fn()
    vi.stubGlobal('document', {
      documentElement: {
        setAttribute: (key: string, value: string): void => { attrs[key] = value },
        removeAttribute: (key: string): void => { delete attrs[key] },
        getAttribute: (key: string): string | null => attrs[key] ?? null
      }
    })
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string): string | null => key === 'mediahub.theme' ? 'dark' : null,
        setItem
      },
      matchMedia: () => ({ matches: true }),
      windowApi: {
        state: {
          get: async (): Promise<string> => { throw new Error('IPC unavailable') },
          set: async () => ({ ok: true })
        }
      }
    })
    const mod = await import('../src/renderer/src/store/ui')
    await expect(mod.restoreUiPrefs()).resolves.toBeUndefined()
    expect(attrs['data-theme']).toBe('dark')
    expect(setItem).not.toHaveBeenCalled()
  })
})

describe('record parsing tolerance', () => {
  it('degrades a broken palette field to an empty array', async () => {
    const { parsePalette } = await import('../src/renderer/src/data/safe-parse')

    expect(parsePalette('[{oops')).toEqual([]) // 非法 JSON
    expect(parsePalette('')).toEqual([]) // 空字符串
    expect(parsePalette(null)).toEqual([]) // null
    expect(parsePalette('{"hex":"#ffffff"}')).toEqual([]) // 合法 JSON 但非数组
    expect(parsePalette('[{"hex":"#112233","ratio":40}]')).toEqual([{ hex: '#112233', ratio: 40 }])
  })

  it('keeps every record of a batch when one of them has a broken palette', async () => {
    vi.stubGlobal('window', { windowApi: {} })
    const { rowToAsset } = await import('../src/renderer/src/store/ui')
    const row = (id: number, palette: unknown): Record<string, unknown> => ({
      id,
      library_id: 7,
      rel_path: `a${id}.jpg`,
      fingerprint: 'fp',
      type: 'image',
      format: 'JPG',
      name: `a${id}`,
      size_bytes: 1,
      imported_at: '2026-09-05T00:00',
      rating: 0,
      favorite: 0,
      review_flag: 0,
      tags: [],
      palette
    })

    const batch = [row(1, '[]'), row(2, '[{broken'), row(3, '[{"hex":"#AABBCC","ratio":50}]')]
    const assets = batch.map(rowToAsset)

    // 一条坏记录不该让整批加载失败,也不该影响同批其它记录
    expect(assets).toHaveLength(3)
    expect(assets.map((a) => a.id)).toEqual(['a1', 'a2', 'a3'])
    expect(assets[0].palette).toEqual([])
    expect(assets[1].palette).toEqual([])
    expect(assets[2].palette).toEqual([{ hex: '#AABBCC', ratio: 50 }])
  })
})

type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void; reject: (e?: unknown) => void }

function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void
  let reject!: (e?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const ROW = (id: number, name: string): Record<string, unknown> => ({
  id,
  library_id: 7,
  rel_path: `${name}.jpg`,
  fingerprint: 'fp',
  type: 'image',
  format: 'JPG',
  name,
  size_bytes: 1,
  imported_at: '2026-09-05T00:00',
  rating: 0,
  favorite: 0,
  review_flag: 0,
  tags: [],
  palette: '[]'
})

describe('library load failure visibility', () => {
  it('reports the failure and does not keep the previous collection', async () => {
    const toasts: { text: string; kind: string }[] = []
    const list = vi.fn().mockRejectedValue(new Error('ipc down'))
    vi.stubGlobal('window', {
      setTimeout,
      clearTimeout,
      windowApi: {
        assets: { list },
        folders: { list: vi.fn().mockResolvedValue({ paths: [] }), styles: vi.fn().mockResolvedValue({ styles: [] }) }
      }
    })
    vi.resetModules()
    const { useUI, rowToAsset } = await import('../src/renderer/src/store/ui')
    useUI.setState({
      tabs: [{ id: 't1', name: 'lib', libraryId: 7 }],
      activeTabId: 't1',
      assets: [rowToAsset(ROW(1, 'stale'))],
      mode: 'library',
      showToast: (text: string, kind = 'ok') => {
        toasts.push({ text, kind })
      }
    })

    useUI.getState().reloadActiveLibrary()
    await vi.waitFor(() => expect(toasts).toHaveLength(1))

    expect(toasts[0].kind).toBe('warn')
    expect(list).toHaveBeenCalledWith(7)
    // 上次的集合没有被当成当前结果继续展示,界面进明确的失败态
    expect(useUI.getState().assets).toEqual([])
    expect(useUI.getState().mode).toBe('error')
  })

  it('drops a superseded request failure instead of clobbering the newer tab', async () => {
    const toasts: { text: string; kind: string }[] = []
    const old = deferred<{ assets: Record<string, unknown>[] }>()
    const fresh = deferred<{ assets: Record<string, unknown>[] }>()
    const list = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise)
    vi.stubGlobal('window', {
      setTimeout,
      clearTimeout,
      windowApi: {
        assets: { list },
        folders: { list: vi.fn().mockResolvedValue({ paths: [] }), styles: vi.fn().mockResolvedValue({ styles: [] }) }
      }
    })
    vi.resetModules()
    const { useUI } = await import('../src/renderer/src/store/ui')
    useUI.setState({
      tabs: [{ id: 't1', name: 'lib', libraryId: 7 }],
      activeTabId: 't1',
      assets: [],
      mode: 'library',
      showToast: (text: string, kind = 'ok') => {
        toasts.push({ text, kind })
      }
    })

    useUI.getState().reloadActiveLibrary() // 旧请求
    useUI.getState().reloadActiveLibrary() // 新请求顶替它

    old.reject(new Error('boom'))
    await Promise.resolve()
    await Promise.resolve()

    // 旧请求的失败既不改界面也不提示 —— 它已经不属于当前界面了
    expect(toasts).toEqual([])
    expect(useUI.getState().mode).toBe('library')

    fresh.resolve({ assets: [ROW(2, 'fresh')] })
    await vi.waitFor(() => expect(useUI.getState().assets).toHaveLength(1))
    expect(useUI.getState().assets[0].name).toBe('fresh')
    expect(useUI.getState().mode).toBe('library')
  })
})

describe('collapsed folder state across libraries', () => {
  it('restores each library collapsed folders instead of leaking them across libraries', async () => {
    const foldersList = vi.fn(async (libraryId: number) => ({
      paths: libraryId === 1 ? ['图', '图/壁纸'] : []
    }))
    vi.stubGlobal('window', {
      setTimeout,
      clearTimeout,
      windowApi: {
        assets: { list: vi.fn().mockResolvedValue({ assets: [] }) },
        folders: { list: foldersList, styles: vi.fn().mockResolvedValue({ styles: [] }) },
        state: { set: vi.fn().mockResolvedValue({ ok: true }) }
      }
    })
    vi.resetModules()
    const { useUI } = await import('../src/renderer/src/store/ui')
    useUI.setState({
      tabs: [
        { id: 't1', name: '素材', libraryId: 1 },
        { id: 't2', name: 'UI组件', libraryId: 2 }
      ],
      activeTabId: 't1',
      collapsedFolders: [],
      folderPaths: [],
      mode: 'library'
    })

    useUI.getState().reloadActiveLibrary()
    await vi.waitFor(() => expect(useUI.getState().folderPaths).toEqual(['图', '图/壁纸']))
    useUI.setState({ collapsedFolders: ['图'] })

    // 切到另一个库:折叠记忆按库隔离,不能把上一个库的路径带过来
    useUI.setState({ activeTabId: 't2' })
    useUI.getState().reloadActiveLibrary()
    await vi.waitFor(() => expect(useUI.getState().folderPaths).toEqual([]))
    expect(useUI.getState().collapsedFolders).toEqual([])

    // 切回来:该库的折叠状态原样恢复
    useUI.setState({ activeTabId: 't1' })
    useUI.getState().reloadActiveLibrary()
    await vi.waitFor(() => expect(useUI.getState().folderPaths).toEqual(['图', '图/壁纸']))
    expect(useUI.getState().collapsedFolders).toEqual(['图'])

    // 目录刷新也不能冲掉已恢复的状态
    useUI.getState().refreshFolders()
    await vi.waitFor(() => expect(foldersList).toHaveBeenCalledTimes(4))
    expect(useUI.getState().collapsedFolders).toEqual(['图'])
  })
})

describe('destructive operations', () => {
  const TRASHED = { ...ROW(1, 'gone'), deleted_at: '2026-10-01T00:00:00.000Z' }

  const load = async (
    answer: boolean,
    calls: { emptyTrash: ReturnType<typeof vi.fn>; purge: ReturnType<typeof vi.fn> }
  ): Promise<{
    useUI: typeof import('../src/renderer/src/store/ui').useUI
    confirm: ReturnType<typeof vi.fn>
    list: ReturnType<typeof vi.fn>
    toasts: { text: string; kind: string }[]
  }> => {
    const confirm = vi.fn().mockReturnValue(answer)
    const toasts: { text: string; kind: string }[] = []
    const list = vi.fn().mockResolvedValue({ assets: [] })
    vi.stubGlobal('window', {
      setTimeout,
      clearTimeout,
      confirm,
      windowApi: {
        assets: {
          emptyTrash: calls.emptyTrash,
          purge: calls.purge,
          list
        },
        folders: { list: vi.fn().mockResolvedValue({ paths: [] }), styles: vi.fn().mockResolvedValue({ styles: [] }) }
      }
    })
    vi.resetModules()
    const mod = await import('../src/renderer/src/store/ui')
    mod.useUI.setState({
      tabs: [{ id: 't1', name: 'lib', libraryId: 7 }],
      activeTabId: 't1',
      assets: [mod.rowToAsset(TRASHED)],
      mode: 'library',
      showToast: (text: string, kind = 'ok') => {
        toasts.push({ text, kind })
      }
    })
    return { useUI: mod.useUI, confirm, list, toasts }
  }

  it('purges from trash after confirmation', async () => {
    const calls = { emptyTrash: vi.fn().mockResolvedValue({ ok: true }), purge: vi.fn().mockResolvedValue({ ok: true, purged: 1 }) }
    const { useUI, confirm, list, toasts } = await load(true, calls)

    useUI.getState().purgeAsset('a1')
    await vi.waitFor(() => expect(calls.purge).toHaveBeenCalledTimes(1))

    expect(calls.purge).toHaveBeenCalledWith(7, [1])
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(String(confirm.mock.calls[0][0])).toContain('磁盘原文件')
    expect(useUI.getState().purgeProgress?.label).toBe('正在彻底删除')
    await vi.waitFor(() => expect(useUI.getState().assets).toHaveLength(0))
    await vi.waitFor(() => expect(useUI.getState().purgeProgress).toBeNull())
    expect(list).not.toHaveBeenCalled()
    expect(toasts.some((toast) => toast.text.includes('无法撤销'))).toBe(true)
  })

  it('sends nothing when the purge confirmation is dismissed', async () => {
    const calls = { emptyTrash: vi.fn().mockResolvedValue({ ok: true }), purge: vi.fn().mockResolvedValue({ ok: true, purged: 1 }) }
    const { useUI, confirm } = await load(false, calls)

    useUI.getState().purgeAsset('a1')
    await Promise.resolve()

    expect(confirm).toHaveBeenCalledTimes(1)
    expect(calls.purge).not.toHaveBeenCalled()
    expect(useUI.getState().purgeProgress).toBeNull()
  })

  it('sends nothing when the empty-trash confirmation is dismissed', async () => {
    const calls = { emptyTrash: vi.fn().mockResolvedValue({ ok: true }), purge: vi.fn().mockResolvedValue({ ok: true, purged: 1 }) }
    const { useUI } = await load(false, calls)

    useUI.getState().emptyTrash()
    await Promise.resolve()

    expect(calls.emptyTrash).not.toHaveBeenCalled()
  })

  it('empties the trash after confirmation, with disk deletion spelled out', async () => {
    const calls = { emptyTrash: vi.fn().mockResolvedValue({ ok: true }), purge: vi.fn().mockResolvedValue({ ok: true, purged: 1 }) }
    const { useUI, confirm, list } = await load(true, calls)

    useUI.getState().emptyTrash()
    expect(useUI.getState().purgeProgress?.label).toBe('正在清空回收站')
    await vi.waitFor(() => expect(calls.emptyTrash).toHaveBeenCalledTimes(1))
    expect(calls.emptyTrash).toHaveBeenCalledWith(7)

    const emptyText = String(confirm.mock.calls[0][0])
    expect(emptyText).toContain('1 条')
    expect(emptyText).toContain('磁盘原文件')
    await vi.waitFor(() => expect(useUI.getState().assets).toHaveLength(0))
    await vi.waitFor(() => expect(useUI.getState().purgeProgress).toBeNull())
    expect(list).not.toHaveBeenCalled()
  })

  it('reports a failed purge and re-reads the library', async () => {
    const calls = { emptyTrash: vi.fn().mockResolvedValue({ ok: true }), purge: vi.fn().mockResolvedValue({ ok: false, purged: 0 }) }
    const { useUI, toasts } = await load(true, calls)

    useUI.getState().purgeAsset('a1')
    // 失败后要报出原因并回读,界面不能停在「本地已经删掉」的假象上
    await vi.waitFor(() => expect(toasts).toHaveLength(1))
    expect(calls.purge).toHaveBeenCalledTimes(1)
    expect(toasts[0].kind).toBe('warn')
    expect(toasts[0].text).toContain('失败')
  })

  it('reports files that could not be deleted and keeps their records', async () => {
    const calls = { emptyTrash: vi.fn().mockResolvedValue({ ok: true }), purge: vi.fn().mockResolvedValue({ ok: false, purged: 1, failed: 1 }) }
    const { useUI, toasts } = await load(true, calls)

    useUI.getState().purgeAsset('a1')
    await vi.waitFor(() => expect(toasts).toHaveLength(1))

    expect(toasts[0].kind).toBe('warn')
    expect(toasts[0].text).toContain('未能删除')
    expect(toasts[0].text).toContain('保留')
  })

  it('does not remove another library card with the same short id after switching tabs', async () => {
    let resolvePurge: (value: { ok: boolean; purged: number }) => void = () => {}
    const purge = vi.fn(() => new Promise<{ ok: boolean; purged: number }>((resolve) => {
      resolvePurge = resolve
    }))
    const { useUI } = await load(false, { emptyTrash: vi.fn(), purge })

    useUI.getState().purgeAsset('a1')
    await Promise.resolve()
    useUI.setState({
      tabs: [
        { id: 't1', name: 'lib', libraryId: 7 },
        { id: 't2', name: 'other', libraryId: 8 }
      ],
      activeTabId: 't2',
      assets: [{
        id: 'a1',
        dbId: 1,
        libraryId: 8,
        type: 'image',
        format: 'JPG',
        name: 'other',
        sizeBytes: 1,
        importedAt: '2026-09-05T00:00',
        rating: 0,
        favorite: false,
        reviewFlag: false,
        tags: [],
        folders: [],
        note: '',
        palette: [],
        previewUrl: '',
        originalUrl: '',
        absPath: ''
      }]
    })

    resolvePurge({ ok: true, purged: 1 })
    await vi.waitFor(() => expect(useUI.getState().purgeProgress).toBeNull())

    expect(useUI.getState().assets).toHaveLength(1)
    expect(useUI.getState().assets[0]).toMatchObject({ id: 'a1', libraryId: 8 })
  })
})

describe('selection membership index', () => {
  const asset = (id: string): {
    id: string
    type: string
    format: string
    name: string
    sizeBytes: number
    importedAt: string
    rating: number
    favorite: boolean
    tags: string[]
    folders: string[]
    note: string
    palette: never[]
  } => ({
    id,
    type: 'image',
    format: 'JPG',
    name: id,
    sizeBytes: 1,
    importedAt: '2026-09-05T00:00',
    rating: 0,
    favorite: false,
    tags: [],
    folders: [],
    note: '',
    palette: []
  })

  const load = async (ids: string[]): Promise<typeof import('../src/renderer/src/store/ui').useUI> => {
    vi.stubGlobal('window', { windowApi: {} })
    vi.resetModules()
    const mod = await import('../src/renderer/src/store/ui')
    mod.useUI.setState({ nav: 'all', assets: ids.map(asset) })
    return mod.useUI
  }

  it('keeps the membership set in step with the ordered selection', async () => {
    const useUI = await load(['a', 'b', 'c'])

    useUI.getState().setSelectedIds(['a', 'b'])
    expect(useUI.getState().selectedSet.has('a')).toBe(true)
    expect(useUI.getState().selectedSet.has('c')).toBe(false)

    // 替换式更新后旧成员必须立刻失效,否则卡片会停在「已选中」的样式上
    useUI.getState().selectOnly('c')
    expect(useUI.getState().selectedSet.has('a')).toBe(false)
    expect(useUI.getState().selectedSet.has('c')).toBe(true)

    useUI.getState().clearSelection()
    expect(useUI.getState().selectedSet.size).toBe(0)
  })

  it('tracks every click path, including shift ranges, ctrl toggles and trashing', async () => {
    const useUI = await load(['a', 'b', 'c'])
    const order = ['a', 'b', 'c']

    useUI.getState().clickCard('a', { order })
    useUI.getState().clickCard('c', { order, shift: true })
    expect([...useUI.getState().selectedSet].sort()).toEqual(['a', 'b', 'c'])

    useUI.getState().clickCard('b', { order, toggle: true })
    expect(useUI.getState().selectedSet.has('b')).toBe(false)

    useUI.getState().selectAllVisible()
    expect(useUI.getState().selectedSet.size).toBe(3)

    useUI.getState().trashAsset('a')
    expect(useUI.getState().selectedSet.has('a')).toBe(false)
    expect(useUI.getState().selectedSet.size).toBe(2)
    expect(useUI.getState().selectedIds).not.toContain('a')
  })

  it('holds 2000 ids so membership stays a lookup rather than a scan', async () => {
    const ids = Array.from({ length: 2000 }, (_, i) => `a${i}`)
    const useUI = await load(ids)

    useUI.getState().selectAllVisible()

    expect(useUI.getState().selectedIds).toHaveLength(2000)
    expect(useUI.getState().selectedSet.size).toBe(2000)
    expect(useUI.getState().selectedSet.has('a1999')).toBe(true)
    expect(useUI.getState().selectedSet.has('absent')).toBe(false)
  })
})

describe('lightbox filtered navigation', () => {
  it('keeps fullscreen when the filmstrip switches to another asset', async () => {
    vi.stubGlobal('window', { windowApi: {}, confirm: () => true })
    const { useUI } = await import('../src/renderer/src/store/ui')
    useUI.setState({ lightboxId: 'a1', lightboxFullscreen: true })

    useUI.getState().openLightbox('a2')

    expect(useUI.getState().lightboxFullscreen).toBe(true)
  })

  it('opens a lightbox in normal layout from the grid', async () => {
    vi.stubGlobal('window', { windowApi: {}, confirm: () => true })
    const { useUI } = await import('../src/renderer/src/store/ui')
    useUI.setState({ lightboxId: null, lightboxFullscreen: false })

    useUI.getState().openLightbox('a1')

    expect(useUI.getState().lightboxFullscreen).toBe(false)
  })

  it('stays inside the current favorites view when stepping next', async () => {
    vi.stubGlobal('window', { windowApi: {}, confirm: () => true })
    const { useUI, rowToAsset } = await import('../src/renderer/src/store/ui')
    const row = (id: number, name: string, favorite: number) => ({
      id,
      library_id: 7,
      rel_path: `${name}.jpg`,
      fingerprint: '0123456789abcdef0123',
      type: 'image',
      format: 'JPG',
      name,
      size_bytes: 1,
      imported_at: '2026-10-01T00:00',
      rating: 0,
      favorite,
      review_flag: 0,
      tags: [],
      palette: '[]'
    })
    const favA = rowToAsset(row(1, 'fav-a', 1))
    const normal = rowToAsset(row(2, 'normal', 0))
    const favB = rowToAsset(row(3, 'fav-b', 1))
    useUI.setState({
      assets: [favA, normal, favB],
      nav: 'fav',
      search: '',
      filters: DEFAULT_FILTERS,
      stripColor: null,
      lightboxId: favA.id,
      cssDirty: false
    })

    useUI.getState().stepLightbox(1)

    expect(useUI.getState().lightboxId).toBe(favB.id)
  })
})

describe('copy selected assets', () => {
  it('copies selected rows from the active library', async () => {
    const copy = vi.fn().mockResolvedValue({ copied: 1, mode: 'files', skipped: [], paths: [] })
    const toasts: string[] = []
    vi.stubGlobal('window', { setTimeout, clearTimeout, windowApi: { assets: { copy } } })
    const { useUI, rowToAsset } = await import('../src/renderer/src/store/ui')
    const row = rowToAsset({
      id: 1,
      library_id: 7,
      rel_path: 'a.jpg',
      fingerprint: '0123456789abcdef0123',
      type: 'image',
      format: 'JPG',
      name: 'a',
      size_bytes: 1,
      imported_at: '2026-10-01T00:00',
      rating: 0,
      favorite: 0,
      review_flag: 0,
      tags: [],
      palette: '[]'
    })
    useUI.setState({
      tabs: [{ id: 't1', name: 'lib', libraryId: 7 }],
      activeTabId: 't1',
      assets: [row],
      selectedIds: [row.id],
      selectedSet: new Set([row.id]),
      showToast: (text: string) => toasts.push(text)
    })

    expect(useUI.getState().copySelected()).toBe(true)
    await vi.waitFor(() => expect(copy).toHaveBeenCalledWith(7, [1]))
    expect(toasts).toEqual(['已复制 1 个文件'])
  })

  it('does not intercept copy when nothing is selected', async () => {
    const copy = vi.fn()
    vi.stubGlobal('window', { windowApi: { assets: { copy } } })
    const { useUI } = await import('../src/renderer/src/store/ui')
    useUI.setState({
      tabs: [{ id: 't1', name: 'lib', libraryId: 7 }],
      activeTabId: 't1',
      assets: [],
      selectedIds: [],
      selectedSet: new Set()
    })

    expect(useUI.getState().copySelected()).toBe(false)
    expect(copy).not.toHaveBeenCalled()
  })

  it('reports a rejected copy request', async () => {
    const copy = vi.fn().mockRejectedValue(new Error('ipc down'))
    const toasts: string[] = []
    vi.stubGlobal('window', { windowApi: { assets: { copy } } })
    const { useUI, rowToAsset } = await import('../src/renderer/src/store/ui')
    const row = rowToAsset({
      id: 1, library_id: 7, rel_path: 'a.jpg', fingerprint: '0123456789abcdef0123',
      type: 'image', format: 'JPG', name: 'a', size_bytes: 1, imported_at: '2026-10-01T00:00',
      rating: 0, favorite: 0, review_flag: 0, tags: [], palette: '[]'
    })
    useUI.setState({
      tabs: [{ id: 't1', name: 'lib', libraryId: 7 }],
      activeTabId: 't1',
      assets: [row],
      selectedIds: [row.id],
      selectedSet: new Set([row.id]),
      showToast: (text: string) => toasts.push(text)
    })

    useUI.getState().copySelected()
    await vi.waitFor(() => expect(toasts).toEqual(['复制失败,请重试']))
  })
})

describe('persistence failure feedback', () => {
  const row = (id: number): Record<string, unknown> => ({
    id,
    library_id: 7,
    rel_path: `a${id}.jpg`,
    fingerprint: '0123456789abcdef0123',
    type: 'image',
    format: 'JPG',
    name: `a${id}`,
    size_bytes: 1,
    imported_at: '2026-10-01T00:00',
    rating: 0,
    favorite: 0,
    review_flag: 0,
    tags: [],
    palette: '[]'
  })

  it('reports a rejected move and reloads the library', async () => {
    const move = vi.fn().mockRejectedValue(new Error('ipc down'))
    const reload = vi.fn()
    const toasts: string[] = []
    vi.stubGlobal('window', { setTimeout, clearTimeout, windowApi: { assets: { move } } })
    const { useUI, rowToAsset } = await import('../src/renderer/src/store/ui')
    useUI.setState({
      tabs: [{ id: 't1', name: 'lib', libraryId: 7 }],
      activeTabId: 't1',
      assets: [rowToAsset(row(1))],
      reloadActiveLibrary: reload,
      showToast: (text: string) => toasts.push(text)
    })

    useUI.getState().moveAssetsToFolder(['a1'], 'target')
    await vi.waitFor(() => expect(toasts).toEqual(['移动素材失败,请重试']))
    expect(reload).toHaveBeenCalled()
  })

  it('reports a rejected tag write and reloads the library', async () => {
    const update = vi.fn().mockResolvedValue({ ok: true })
    const addTag = vi.fn().mockRejectedValue(new Error('ipc down'))
    const reload = vi.fn()
    const toasts: string[] = []
    vi.stubGlobal('window', { setTimeout, clearTimeout, windowApi: { assets: { update, addTag } } })
    const { useUI, rowToAsset } = await import('../src/renderer/src/store/ui')
    useUI.setState({
      tabs: [{ id: 't1', name: 'lib', libraryId: 7 }],
      activeTabId: 't1',
      assets: [rowToAsset(row(1))],
      reloadActiveLibrary: reload,
      showToast: (text: string) => toasts.push(text)
    })

    useUI.getState().addTag('a1', 'new-tag')
    await vi.waitFor(() => expect(toasts).toEqual(['添加标签失败,请重试']))
    expect(reload).toHaveBeenCalled()
  })
})

describe('selection and library switch hygiene', () => {
  const asset = (id: string, name = id): Record<string, unknown> => ({
    id,
    dbId: Number(id.replace(/\D/g, '')) || null,
    libraryId: 1,
    type: 'image',
    format: 'JPG',
    name,
    sizeBytes: 1,
    importedAt: '2026-09-05T00:00',
    rating: 0,
    favorite: false,
    reviewFlag: false,
    tags: [],
    folders: [],
    note: '',
    palette: [],
    previewUrl: '',
    originalUrl: ''
  })

  it('trashes every explicitly selected asset instead of only the active one', async () => {
    const trash = vi.fn().mockResolvedValue({ trashed: 2, failed: 0 })
    vi.stubGlobal('window', { setTimeout, clearTimeout, windowApi: { assets: { trash } } })
    const { useUI } = await import('../src/renderer/src/store/ui')
    useUI.setState({
      assets: [asset('a1'), asset('a2'), asset('a3')] as never,
      ...(() => {
        const ids = ['a1', 'a2']
        return { selectedIds: ids, selectedSet: new Set(ids), selectionAnchorId: 'a1', activeId: 'a1', focusedCardId: 'a1' }
      })(),
      lightboxId: 'a1',
      cssDirty: false
    })

    useUI.getState().trashAssets(useUI.getState().selectedIds)

    expect(trash).toHaveBeenCalledTimes(1)
    expect(trash).toHaveBeenCalledWith(1, [1, 2])
    expect(useUI.getState().selectedIds).toEqual([])
    expect(useUI.getState().assets.filter((item) => item.deletedAt).map((item) => item.id)).toEqual(['a1', 'a2'])
    expect(useUI.getState().lightboxId).toBeNull()
  })

  it('moves active and focus with a marquee selection', async () => {
    vi.stubGlobal('window', { windowApi: {} })
    const { useUI } = await import('../src/renderer/src/store/ui')
    useUI.setState({ activeId: 'old', focusedCardId: 'old' })

    useUI.getState().setSelectedIds(['a1', 'a2'])
    expect(useUI.getState().activeId).toBe('a2')
    expect(useUI.getState().focusedCardId).toBe('a2')

    useUI.getState().clearSelection()
    expect(useUI.getState().activeId).toBeNull()
    expect(useUI.getState().focusedCardId).toBeNull()
  })

  it('drops selection and closes the lightbox when search hides them', async () => {
    vi.stubGlobal('window', { windowApi: {} })
    const { useUI } = await import('../src/renderer/src/store/ui')
    useUI.setState({
      nav: 'all',
      search: '',
      filters: DEFAULT_FILTERS,
      stripColor: null,
      assets: [asset('a1', 'one'), asset('a2', 'two')] as never,
      selectedIds: ['a1', 'a2'],
      selectedSet: new Set(['a1', 'a2']),
      selectionAnchorId: 'a2',
      activeId: 'a2',
      focusedCardId: 'a2',
      lightboxId: 'a2',
      cssDirty: false
    })

    useUI.getState().setSearch('one')

    expect(useUI.getState().selectedIds).toEqual(['a1'])
    expect(useUI.getState().activeId).toBe('a1')
    expect(useUI.getState().lightboxId).toBeNull()
  })

  it('asks before the filmstrip discards unsaved CSS', async () => {
    const confirm = vi.fn(() => false)
    vi.stubGlobal('window', { confirm, windowApi: {} })
    const { useUI } = await import('../src/renderer/src/store/ui')
    useUI.setState({
      assets: [asset('a1'), asset('a2')] as never,
      lightboxId: 'a1',
      cssDirty: true
    })

    useUI.getState().openLightbox('a2')
    expect(confirm).toHaveBeenCalled()
    expect(useUI.getState().lightboxId).toBe('a1')

    confirm.mockReturnValue(true)
    useUI.getState().openLightbox('a2')
    expect(useUI.getState().lightboxId).toBe('a2')
    expect(useUI.getState().cssDirty).toBe(false)
  })

  it('clears the previous library view when switching tabs', async () => {
    const confirm = vi.fn(() => true)
    vi.stubGlobal('window', {
      confirm,
      windowApi: {
        tabs: { save: vi.fn().mockResolvedValue(undefined) },
        state: { set: vi.fn().mockResolvedValue({ ok: true }) },
        library: { open: vi.fn().mockResolvedValue(undefined) }
      }
    })
    const { useUI } = await import('../src/renderer/src/store/ui')
    const reload = vi.fn()
    useUI.setState({
      tabs: [
        { id: 't1', name: 'one', libraryId: 1 },
        { id: 't2', name: 'two', libraryId: 2 }
      ],
      activeTabId: 't1',
      assets: [asset('a1')] as never,
      selectedIds: ['a1'],
      selectedSet: new Set(['a1']),
      activeId: 'a1',
      focusedCardId: 'a1',
      lightboxId: 'a1',
      cssDirty: true,
      reloadActiveLibrary: reload
    })

    useUI.getState().openTab('t2')

    const state = useUI.getState()
    expect(confirm).toHaveBeenCalled()
    expect(state.activeTabId).toBe('t2')
    expect(state.selectedIds).toEqual([])
    expect(state.activeId).toBeNull()
    expect(state.focusedCardId).toBeNull()
    expect(state.lightboxId).toBeNull()
    expect(state.cssDirty).toBe(false)
    expect(reload).toHaveBeenCalled()
  })

  it('reorders library tabs and persists the new order', async () => {
    const save = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('window', {
      windowApi: {
        tabs: { save },
        state: { set: vi.fn().mockResolvedValue({ ok: true }) }
      }
    })
    const { useUI } = await import('../src/renderer/src/store/ui')
    useUI.setState({
      tabs: [
        { id: 't1', name: 'one', libraryId: 1 },
        { id: 't2', name: 'two', libraryId: 2 },
        { id: 't3', name: 'three', libraryId: 3 }
      ],
      activeTabId: 't2'
    })

    useUI.getState().moveTab('t1', 2)

    expect(useUI.getState().tabs.map((tab) => tab.id)).toEqual(['t2', 't3', 't1'])
    expect(useUI.getState().activeTabId).toBe('t2')
    expect(save).toHaveBeenCalledWith([2, 3, 1])
  })

  it('keeps the preferences dialog open when closing the active library tab from it', async () => {
    vi.stubGlobal('window', {
      windowApi: {
        tabs: { save: vi.fn().mockResolvedValue(undefined) },
        state: { set: vi.fn().mockResolvedValue({ ok: true }) },
        library: { open: vi.fn().mockResolvedValue(undefined) }
      }
    })
    const { useUI } = await import('../src/renderer/src/store/ui')
    useUI.setState({
      tabs: [
        { id: 't1', name: 'one', libraryId: 1 },
        { id: 't2', name: 'two', libraryId: 2 }
      ],
      activeTabId: 't1',
      openMenu: 'preferences',
      reloadActiveLibrary: vi.fn()
    })

    useUI.getState().closeTab('t1')

    expect(useUI.getState().openMenu).toBe('preferences')
    expect(useUI.getState().tabs.map((tab) => tab.id)).toEqual(['t2'])
  })

  it('imports dropped paths into the requested folder and reports the result', async () => {
    const importPaths = vi.fn().mockResolvedValue({ imported: 1, skipped: 0 })
    const reload = vi.fn()
    const toasts: string[] = []
    vi.stubGlobal('window', { windowApi: { assets: { importPaths } } })
    const { useUI } = await import('../src/renderer/src/store/ui')
    useUI.setState({
      tabs: [{ id: 'library-1', name: 'Library', libraryId: 1 }],
      activeTabId: 'library-1',
      showToast: (text: string) => toasts.push(text),
      reloadActiveLibrary: reload
    })

    await useUI.getState().importDroppedPaths(['C:/Users/test/进度条加载.html'], '我的分类')

    expect(importPaths).toHaveBeenCalledWith(1, ['C:/Users/test/进度条加载.html'], '我的分类')
    expect(toasts).toEqual(['已导入 1 个素材'])
    expect(reload).toHaveBeenCalled()
  })
})

describe('asset cache across library tabs', () => {
  const stubWindow = (list: ReturnType<typeof vi.fn>): void => {
    vi.stubGlobal('window', {
      setTimeout,
      clearTimeout,
      windowApi: {
        assets: { list },
        folders: { list: vi.fn().mockResolvedValue({ paths: [] }), styles: vi.fn().mockResolvedValue({ styles: [] }) },
        library: { open: vi.fn().mockResolvedValue({ ok: true }) },
        tabs: { save: vi.fn().mockResolvedValue(undefined) },
        state: { set: vi.fn().mockResolvedValue({ ok: true }) }
      }
    })
  }

  it('shows the cached library again without refetching it', async () => {
    const list = vi.fn(async (libraryId: number) => ({
      assets: libraryId === 71 ? [ROW(1, 'a'), ROW(2, 'b')] : [ROW(3, 'c')]
    }))
    stubWindow(list)
    vi.resetModules()
    const { useUI } = await import('../src/renderer/src/store/ui')
    useUI.setState({
      tabs: [
        { id: 'a71', name: 'A', libraryId: 71 },
        { id: 'b72', name: 'B', libraryId: 72 }
      ],
      activeTabId: 'a71',
      assets: [],
      mode: 'empty'
    })

    useUI.getState().reloadActiveLibrary()
    await vi.waitFor(() => expect(useUI.getState().assets).toHaveLength(2))
    useUI.getState().openTab('b72')
    await vi.waitFor(() => expect(useUI.getState().assets).toHaveLength(1))

    useUI.getState().openTab('a71')
    // 缓存命中是同步的:不经过 IPC 就有上一个库的完整列表
    expect(useUI.getState().assets).toHaveLength(2)
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(list).toHaveBeenCalledTimes(2)
  })

  it('paints the first page before the rest of the library arrives', async () => {
    const rest = deferred<{ assets: Record<string, unknown>[] }>()
    const list = vi.fn()
      .mockResolvedValueOnce({
        assets: [ROW(1, 'first')],
        next: { importedAt: '2026-09-05T00:00', id: 1 }
      })
      .mockReturnValueOnce(rest.promise)
    stubWindow(list)
    vi.resetModules()
    const { useUI } = await import('../src/renderer/src/store/ui')
    useUI.setState({
      tabs: [{ id: 'a91', name: 'A', libraryId: 91 }],
      activeTabId: 'a91',
      assets: [],
      mode: 'empty'
    })

    useUI.getState().reloadActiveLibrary()
    await vi.waitFor(() => expect(useUI.getState().assets).toHaveLength(1))
    expect(useUI.getState().mode).toBe('library')
    expect(useUI.getState().assets[0].name).toBe('first')

    rest.resolve({ assets: [ROW(2, 'second')] })
    await vi.waitFor(() => expect(useUI.getState().assets).toHaveLength(2))
    expect(useUI.getState().assets.map((asset) => asset.name)).toEqual(['first', 'second'])
    expect(list).toHaveBeenLastCalledWith(91, { before: { importedAt: '2026-09-05T00:00', id: 1 } })
  })

  it('refreshes the cached library when it changed while inactive', async () => {
    const list = vi.fn(async (libraryId: number) => ({
      assets: libraryId === 81 ? [ROW(1, 'old'), ROW(2, 'b')] : [ROW(3, 'c')]
    }))
    stubWindow(list)
    vi.resetModules()
    const { useUI } = await import('../src/renderer/src/store/ui')
    useUI.setState({
      tabs: [
        { id: 'a81', name: 'A', libraryId: 81 },
        { id: 'b82', name: 'B', libraryId: 82 }
      ],
      activeTabId: 'a81',
      assets: [],
      mode: 'empty'
    })

    useUI.getState().reloadActiveLibrary()
    await vi.waitFor(() => expect(useUI.getState().assets).toHaveLength(2))
    useUI.getState().openTab('b82')
    await vi.waitFor(() => expect(useUI.getState().assets).toHaveLength(1))

    useUI.getState().applyAssetDelta(81, [1])
    useUI.getState().openTab('a81')
    expect(useUI.getState().assets).toHaveLength(2)
    await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(3))
    expect(list).toHaveBeenLastCalledWith(81)
  })
})
