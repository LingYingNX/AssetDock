import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { FOLDER_COLORS, FOLDER_ICONS } from '../data/folderStyles'
import { useUI } from '../store/ui'
import { buildMoveTree, MoveLevel, type MoveNode } from './FolderMoveMenu'
import { Icon } from './Icons'
import { useMenuFocus } from './useMenuFocus'

/** 目标库的文件夹层级:库节点本身是「移到库根」,子节点是库内各层目录。 */
function buildLibraryTree(libraryId: number, label: string, paths: string[]): MoveNode {
  const key = (item: string): string => `lib:${libraryId}/${item}`
  const root: MoveNode = {
    path: `lib:${libraryId}`,
    label,
    selectable: true,
    children: [],
    target: { libraryId, destFolder: '' }
  }
  const byPath = new Map<string, MoveNode>([[root.path, root]])
  for (const item of paths) {
    const cut = item.lastIndexOf('/')
    const node: MoveNode = {
      path: key(item),
      label: cut < 0 ? item : item.slice(cut + 1),
      selectable: true,
      children: [],
      target: { libraryId, destFolder: item }
    }
    byPath.set(node.path, node)
    ;(byPath.get(cut < 0 ? root.path : key(item.slice(0, cut))) ?? root).children.push(node)
  }
  return root
}

/** 文件夹右键菜单:分组列表、层级移动子菜单与屏边翻转。 */
export function FolderContextMenu(): React.JSX.Element | null {
  const folderCtxMenu = useUI((s) => s.folderCtxMenu)
  const setFolderCtxMenu = useUI((s) => s.setFolderCtxMenu)
  const createFolder = useUI((s) => s.createFolder)
  const moveFolder = useUI((s) => s.moveFolder)
  const moveFolderToLibrary = useUI((s) => s.moveFolderToLibrary)
  const libraries = useUI((s) => s.libraries)
  const beginFolderRename = useUI((s) => s.beginFolderRename)
  const trashFolder = useUI((s) => s.trashFolder)
  const folderPaths = useUI((s) => s.folderPaths)
  const showToast = useUI((s) => s.showToast)
  const folderStyles = useUI((s) => s.folderStyles)
  const applyFolderStyle = useUI((s) => s.applyFolderStyle)
  const folderSelection = useUI((s) => s.folderSelection)

  const [mounted, setMounted] = useState(folderCtxMenu != null)
  const [last, setLast] = useState(folderCtxMenu)
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)
  /* 两个子菜单共用一格状态:'move'(库内移动)与 'lib'(跨库移动)互斥,悬停另一个就换过去。
     分成两个布尔会留下「点开一个、另一个还挂着」的中间态。 */
  const [sub, setSub] = useState<'move' | 'lib' | 'style' | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (folderCtxMenu) {
      setLast(folderCtxMenu)
      setMounted(true)
      return
    }
    if (!mounted) return
    const timer = window.setTimeout(() => setMounted(false), 160)
    return () => window.clearTimeout(timer)
  }, [folderCtxMenu, mounted])

  const menu = folderCtxMenu ?? last
  const path = menu?.path ?? ''
  /* 在已多选的集合里右键 → 批量应用;否则只改当前这一个 */
  const styleTargets = useMemo(() => {
    if (folderSelection && folderSelection.libraryId === menu?.libraryId && folderSelection.paths.includes(path)) {
      return folderSelection.paths
    }
    return path ? [path] : []
  }, [folderSelection, menu?.libraryId, path])
  const currentStyle = folderStyles[path]
  const currentIcon = currentStyle?.icon || 'folder'
  const currentColor = currentStyle?.color || ''
  const menuKey = folderCtxMenu ? `${folderCtxMenu.libraryId}:${path}:${folderCtxMenu.x}:${folderCtxMenu.y}` : ''
  useMenuFocus(
    folderCtxMenu != null && mounted,
    menuRef,
    () => setFolderCtxMenu(null),
    'menu',
    () => document.querySelector<HTMLElement>(`[data-folder-path="${CSS.escape(path)}"] .folder-main`)
  )

  const moveRoot = useMemo(() => buildMoveTree(folderPaths, path), [folderPaths, path])
  const libraryTargets = useMemo(
    () => libraries.filter((lib) => lib.id !== menu?.libraryId),
    [libraries, menu?.libraryId]
  )
  /* 各目标库的目录清单按库缓存:分开的库各有各的层级,菜单里要先看到再选。 */
  const [libFolders, setLibFolders] = useState<Map<number, string[]>>(new Map())
  const requestedLibs = useRef<Set<number>>(new Set())

  useEffect(() => {
    setSub(null)
    requestedLibs.current.clear()
  }, [menuKey])

  const libraryTree = useMemo<MoveNode>(
    () => ({
      path: 'libs',
      label: '资产库',
      selectable: false,
      children: libraryTargets.map((lib) => buildLibraryTree(lib.id, lib.name, libFolders.get(lib.id) ?? []))
    }),
    [libraryTargets, libFolders]
  )

  useEffect(() => {
    if (sub !== 'lib') return
    for (const lib of libraryTargets) {
      if (requestedLibs.current.has(lib.id)) continue
      requestedLibs.current.add(lib.id)
      void window.windowApi.folders.list(lib.id).then((result) => {
        setLibFolders((value) => new Map(value).set(lib.id, 'paths' in result ? result.paths : []))
      }).catch(() => setLibFolders((value) => new Map(value).set(lib.id, [])))
    }
  }, [sub, libraryTargets])

  useLayoutEffect(() => {
    const element = menuRef.current
    if (!mounted || !element || !folderCtxMenu) return
    // 入口缩放会让 rect 小于最终尺寸，屏边定位必须用布局尺寸。
    // 图标/颜色面板展开会改变菜单高度；重新钳制后底部贴住视口，新增高度向上长。
    const width = element.offsetWidth
    const height = element.offsetHeight
    const margin = 8
    const top = Math.max(margin, Math.min(folderCtxMenu.y, window.innerHeight - height - margin))
    const left = Math.max(margin, Math.min(folderCtxMenu.x, window.innerWidth - width - margin))
    element.style.transformOrigin =
      `${Math.max(6, Math.min(folderCtxMenu.x - left, width - 6))}px ` +
      `${Math.max(6, Math.min(folderCtxMenu.y - top, height - 6))}px`
    setPos({ top, left })
  }, [menuKey, mounted, sub])

  if (!mounted || !menu) return null

  const close = (): void => setFolderCtxMenu(null)
  const act = (run: () => void): void => {
    close()
    run()
  }
  const openSource = (): void => {
    void window.windowApi.folders.open(menu.libraryId, menu.path).then((result) => {
      if ('error' in result) showToast(result.error, 'warn')
    }).catch(() => showToast('无法在资源管理器中显示', 'warn'))
  }

  return (
    <div
      className="folder-menu-overlay"
      style={{ pointerEvents: folderCtxMenu ? 'auto' : 'none' }}
      onClick={close}
      onContextMenu={(event) => {
        event.preventDefault()
        close()
        const overlay = event.currentTarget
        const previous = overlay.style.pointerEvents
        overlay.style.pointerEvents = 'none'
        const hit = document.elementFromPoint(event.clientX, event.clientY)
        overlay.style.pointerEvents = previous
        if (!hit || overlay.contains(hit)) return
        hit.dispatchEvent(new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          button: 2,
          buttons: 2,
          clientX: event.clientX,
          clientY: event.clientY
        }))
      }}
    >
      <div
        ref={menuRef}
        className={`menu glass-menu ctx-menu folder-ctx-menu${folderCtxMenu ? ' open' : ' closing'}`}
        style={{
          top: pos?.top ?? menu.y,
          left: pos?.left ?? menu.x,
          visibility: pos ? 'visible' : 'hidden'
        }}
        role="menu"
        aria-label={`文件夹「${menu.path.split('/').pop() ?? menu.path}」菜单`}
        onClick={(event) => event.stopPropagation()}
      >
        <button
          type="button"
          role="menuitem"
          onMouseEnter={() => setSub(null)}
          onClick={() => act(() => createFolder(menu.path))}
        >
          <Icon name="folder-plus" />
          新增子文件夹
        </button>
        <div className="menu-row" onMouseEnter={() => setSub('move')}>
          <button
            type="button"
            role="menuitem"
            aria-haspopup="menu"
            aria-expanded={sub === 'move'}
            disabled={moveRoot.children.length === 0}
            onFocus={() => setSub('move')}
            onClick={() => setSub((open) => (open === 'move' ? null : 'move'))}
          >
            <Icon name="folder" />
            移动
            <Icon name="chev-r" className="ic sub" />
          </button>
          {sub === 'move' ? (
            <MoveLevel
              node={moveRoot}
              onPick={(node) => act(() => moveFolder(menu.path, node.path, 'inside'))}
            />
          ) : null}
        </div>
        <div className="menu-row" onMouseEnter={() => setSub('lib')}>
          <button
            type="button"
            role="menuitem"
            aria-haspopup="menu"
            aria-expanded={sub === 'lib'}
            disabled={libraryTargets.length === 0}
            title={libraryTargets.length === 0 ? '没有其它资产库' : undefined}
            onFocus={() => setSub('lib')}
            onClick={() => setSub((open) => (open === 'lib' ? null : 'lib'))}
          >
            <Icon name="drive" />
            移动到资产库
            <Icon name="chev-r" className="ic sub" />
          </button>
          {sub === 'lib' ? (
            <MoveLevel
              node={libraryTree}
              onPick={(node) => {
                const target = node.target
                if (target) act(() => moveFolderToLibrary(menu.libraryId, menu.path, target.libraryId, target.destFolder))
              }}
            />
          ) : null}
        </div>
        <button
          type="button"
          role="menuitem"
          onMouseEnter={() => setSub(null)}
          onClick={() => act(() => beginFolderRename(menu.path))}
        >
          <Icon name="edit" />
          重命名
          <span className="k">F2</span>
        </button>
<div className="menu-row">
          <button
            type="button"
            role="menuitem"
            aria-haspopup="true"
            aria-expanded={sub === 'style'}
            onClick={() => setSub((open) => (open === 'style' ? null : 'style'))}
          >
            <Icon name="spark" />
            图标与颜色
            <Icon name="chev-r" className="ic sub" />
          </button>
        </div>
        {sub === 'style' ? (
          <div className="folder-style-panel" role="group" aria-label="文件夹图标与颜色">
            <div className="fsp-icons" role="radiogroup" aria-label="文件夹图标">
              {FOLDER_ICONS.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  role="radio"
                  aria-checked={currentIcon === item.key}
                  aria-label={item.label}
                  title={item.label}
                  className={currentIcon === item.key ? 'on' : undefined}
                  onClick={() => applyFolderStyle(styleTargets, { icon: item.key })}
                >
                  <Icon name={item.key} />
                </button>
              ))}
            </div>
            <div className="fsp-colors" role="radiogroup" aria-label="文件夹颜色">
              {FOLDER_COLORS.map((color) => (
                <button
                  key={color}
                  type="button"
                  role="radio"
                  aria-checked={currentColor.toLowerCase() === color.toLowerCase()}
                  aria-label={`颜色 ${color}`}
                  title={color}
                  className={currentColor.toLowerCase() === color.toLowerCase() ? 'on' : undefined}
                  onClick={() => applyFolderStyle(styleTargets, { color })}
                >
                  <span style={{ background: color }} />
                </button>
              ))}
            </div>
            <button
              type="button"
              className="fsp-reset"
              onClick={() => applyFolderStyle(styleTargets, { icon: null, color: null })}
            >
              <Icon name="sync" />
              还原样式
            </button>
          </div>
        ) : null}

        <div className="sep" />

        <button
          type="button"
          role="menuitem"
          onMouseEnter={() => setSub(null)}
          onClick={() => act(openSource)}
        >
          <Icon name="external" />
          在资源管理器中显示
        </button>

        <div className="sep" />

        <div className="danger">
          <button
            type="button"
            role="menuitem"
            onMouseEnter={() => setSub(null)}
            onClick={() => act(() => trashFolder(styleTargets))}
          >
            <Icon name="trash" />
            {styleTargets.length > 1 ? `删除 ${styleTargets.length} 个文件夹` : '删除'}
          </button>
        </div>
      </div>
    </div>
  )
}
