import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useUI } from '../store/ui'
import { buildMoveTree, MoveLevel, type MoveNode } from './FolderMoveMenu'
import { Icon } from './Icons'
import { useMenuFocus } from './useMenuFocus'

interface MenuItem {
  icon: string
  label: string
  k?: string
  danger?: boolean
  /** 层级子菜单：悬停/聚焦展开右侧面板，点击父项本身不执行动作 */
  tree?: MoveNode
  fn?: () => void
  /** 该项之前插入分隔线(数据驱动，不依赖数组下标) */
  sepBefore?: boolean
}

/** 素材右键菜单:跟随光标,屏边防溢出翻转 */
export function ContextMenu(): React.JSX.Element | null {
  const ctxMenu = useUI((s) => s.ctxMenu)
  const setCtxMenu = useUI((s) => s.setCtxMenu)
  const startRenaming = useUI((s) => s.startRenaming)
  const trashAssets = useUI((s) => s.trashAssets)
  const restoreAsset = useUI((s) => s.restoreAsset)
  const purgeAssets = useUI((s) => s.purgeAssets)
  const moveAssetsToFolder = useUI((s) => s.moveAssetsToFolder)
  const assets = useUI((s) => s.assets)
  const selectedIds = useUI((s) => s.selectedIds)
  const folderPaths = useUI((s) => s.folderPaths)
  const copySelected = useUI((s) => s.copySelected)
  const cutSelected = useUI((s) => s.cutSelected)
  const pasteClipboard = useUI((s) => s.pasteClipboard)
  const assetClipboard = useUI((s) => s.assetClipboard)
  const showToast = useUI((s) => s.showToast)
  const [openSub, setOpenSub] = useState<string | null>(null)
  const moreExpanded = openSub === '__more__'
  const menuRef = useRef<HTMLDivElement>(null)
  const moreRef = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)
  /* 右键菜单的入场本来靠 `.menu.open` 的 @starting-style(挂载首帧带 .open 即可播),
     但退场完全缺失:关闭时 ctxMenu 置空,组件立刻 return null,菜单 0ms 消失。
     这里把「在不在」和「画什么」分开:退场期间用 last 继续渲染同一份菜单,
     并挂上 .closing 播淡出,160ms 后再卸载。
     不能只等 transitionend——reduced-motion 下过渡被全局移除,事件永不触发。 */
  const [mounted, setMounted] = useState(ctxMenu != null)
  const [last, setLast] = useState(ctxMenu)

  useEffect(() => {
    if (ctxMenu) {
      setLast(ctxMenu)
      setMounted(true)
      return
    }
    if (!mounted) return
    const t = window.setTimeout(() => setMounted(false), 160)
    return () => window.clearTimeout(t)
  }, [ctxMenu, mounted])

  /** 渲染用的菜单数据:退场期间回落到最后一次打开的快照 */
  const m = ctxMenu ?? last
  useMenuFocus(
    ctxMenu != null && mounted,
    menuRef,
    () => setCtxMenu(null),
    'menu',
    () => document.querySelector<HTMLElement>(`.card[data-asset-id="${CSS.escape(m?.assetId ?? '')}"]`)
  )

  /** 换素材/关菜单时重置,避免上一个菜单量出的位置残留到下一次打开 */
  const ctxKey = ctxMenu ? `${ctxMenu.x},${ctxMenu.y},${ctxMenu.assetId}` : ''
  useEffect(() => {
    setOpenSub(null)
  }, [ctxKey])

  /** 右键的素材若不在选中集内,则操作只针对它;否则针对整个选中集 */
  const targetIds = useMemo(() => {
    if (!ctxMenu) return []
    return selectedIds.includes(ctxMenu.assetId) ? selectedIds : [ctxMenu.assetId]
  }, [ctxMenu, selectedIds])

  /* 「移动到…」用层级树:库根与顶层目录排一行,子目录悬停后在父项右侧展开,
     不再把所有目录平铺成一条长列表。 */
  const moveTree = useMemo<MoveNode>(() => {
    const libraryRoot = buildMoveTree(folderPaths, null)
    return {
      path: '__asset-move-root__',
      label: '',
      selectable: false,
      children: [{ ...libraryRoot, children: [] }, ...libraryRoot.children]
    }
  }, [folderPaths])

  /**
   * 菜单高度随内容浮动(有无子菜单、多少文件夹),硬编码估算值会让长菜单溢出屏幕底部。
   * 因此先在不可见状态下量出真实尺寸,再钳制到视口内;四项都钳,左上同样会溢出。
   *
   * 必须放在下方 `if (!ctxMenu) return null` 之前:hook 一旦在两次渲染间数量不一致,
   * React 会抛错并丢弃整个子树,表现为「状态已更新但菜单不出现」。
   */
  /* 三态让 mounted 比 ctxMenu 晚一帧:置 ctxMenu 的那次渲染 mounted 仍为 false,
     组件 return null,menuRef.current 是 null —— 而本 effect 的依赖 [ctxKey] 此时
     已经落定,等菜单真正挂上后不会再跑,pos 永远停在 null,菜单以 visibility:hidden
     渲染,右键看起来完全没反应。把 mounted 同时放进守卫与依赖表。 */
  useLayoutEffect(() => {
    const el = menuRef.current
    if (!mounted || !el || !ctxMenu) return
    const { width, height } = el.getBoundingClientRect()
    const MARGIN = 8
    setPos({
      top: Math.max(MARGIN, Math.min(ctxMenu.y, window.innerHeight - height - MARGIN)),
      left: Math.max(MARGIN, Math.min(ctxMenu.x, window.innerWidth - width - MARGIN))
    })
  }, [ctxKey, mounted])

  /* 「更多」向右飞出;右侧放不下时改贴主菜单左侧,纵向仍钳在视口内。 */
  useLayoutEffect(() => {
    const sub = moreRef.current
    if (!sub) return
    const row = sub.parentElement?.getBoundingClientRect()
    if (!row) return
    const MARGIN = 8
    const width = sub.offsetWidth
    const height = sub.offsetHeight
    let left = row.right + 3
    if (left + width > window.innerWidth - MARGIN) {
      const menu = menuRef.current?.getBoundingClientRect()
      left = (menu?.left ?? row.left) - width - 3
    }
    left = Math.max(MARGIN, Math.min(left, window.innerWidth - width - MARGIN))
    const top = Math.max(MARGIN, Math.min(row.top - 5, window.innerHeight - height - MARGIN))
    sub.style.left = `${left - row.left}px`
    sub.style.top = `${top - row.top}px`
  }, [moreExpanded, ctxKey, mounted, pos])

  /* 退场期间 ctxMenu 已为 null,靠 mounted + last 再撑 180ms 播完淡出 */
  if (!mounted || !m) return null
  const assetById = new Map(assets.map((asset) => [asset.id, asset]))
  const a = assetById.get(m.assetId)
  const dbIds = targetIds
    .map((id) => assetById.get(id))
    .filter((x): x is NonNullable<typeof x> => x != null && x.dbId != null && x.libraryId != null)
  const libraryId = dbIds[0]?.libraryId
  const copyable = dbIds.length > 0

  const close = (): void => setCtxMenu(null)
  const act = (fn: () => void): void => {
    fn()
    close()
  }

  const exportSelection = (): void => {
    if (!copyable || libraryId == null) return
    void window.windowApi.assets.export(libraryId, dbIds.map((x) => x.dbId as number)).then((result) => {
      if ('canceled' in result) return
      if ('error' in result) {
        showToast(result.error, 'warn')
        return
      }
      showToast(`已导出 ${result.exported} 个文件`)
    }).catch(() => showToast('导出失败,请重试', 'warn'))
  }

  const inferTags = (): void => {
    if (!a?.libraryId || a.dbId == null) return
    close()
    showToast('正在反推标签…')
    void window.windowApi.assets.inferTags(a.libraryId, a.dbId).then((result) => {
      if (!result.ok) {
        showToast(result.error, 'warn')
        return
      }
      const preview = result.tags.slice(0, 6).join('、')
      const suffix = result.tags.length > 6 ? '…' : ''
      if (result.added > 0) showToast(`已添加 ${result.added} 个标签：${preview}${suffix}`)
      else showToast(`标签已存在：${preview}${suffix}`)
    }).catch(() => showToast('反推标签失败，请重试', 'warn'))
  }

  const items: MenuItem[] = [
    {
      icon: 'external',
      label: '在资源管理器中显示',
      fn: a?.absPath ? () => window.windowApi.showInFolder(a.absPath as string) : undefined
    },
    { icon: 'edit', label: '重命名', k: 'F2', fn: () => startRenaming(m.assetId) },
    { icon: 'folder', label: '移动到…', sepBefore: true, tree: moveTree },
    ...(a?.deletedAt
      ? [{
          icon: 'sync',
          label: '从回收站恢复',
          fn: () => {
            for (const id of targetIds) {
              if (assetById.get(id)?.deletedAt) restoreAsset(id)
            }
          }
        }]
      : []),
    { icon: 'copy', label: '复制', k: 'Ctrl C', sepBefore: true, fn: copyable ? () => { copySelected() } : undefined },
    { icon: 'contract', label: '剪切', k: 'Ctrl X', fn: copyable ? () => { cutSelected() } : undefined },
    {
      icon: 'inbox',
      label: assetClipboard ? `粘贴 ${assetClipboard.ids.length} 个素材` : '粘贴',
      k: 'Ctrl V',
      fn: assetClipboard ? () => { pasteClipboard() } : undefined
    },
    { icon: 'download', label: '导出…', fn: copyable ? exportSelection : undefined },
    { icon: 'trash', label: a?.deletedAt ? '彻底删除' : '删除', k: 'Del', sepBefore: true, danger: true, fn: () => (a?.deletedAt ? purgeAssets(targetIds) : trashAssets(targetIds)) }
  ]

  const row = (it: MenuItem, key: string, keepSubmenu = false): React.JSX.Element => {
    const hasSub = it.tree != null
    const enabled = it.fn != null || hasSub
    const expanded = openSub === key
    return (
      <div key={key} className="menu-row">
        <div className={it.danger ? 'danger' : undefined}>
          <button
            role="menuitem"
            disabled={!enabled}
            aria-haspopup={hasSub ? 'menu' : undefined}
            aria-expanded={hasSub ? expanded : undefined}
            onMouseEnter={() => setOpenSub(keepSubmenu ? '__more__' : hasSub ? key : null)}
            onFocus={() => setOpenSub(keepSubmenu ? '__more__' : hasSub ? key : null)}
            onClick={() => {
              if (hasSub) {
                setOpenSub(expanded ? null : key)
                return
              }
              it.fn?.()
              close()
            }}
          >
            <Icon name={it.icon} />
            {it.label}
            {hasSub ? <Icon name="chev-r" className="ic sub" /> : null}
            {it.k ? <span className="k">{it.k}</span> : null}
          </button>
        </div>
        {hasSub && expanded ? (
          <MoveLevel node={it.tree!} onPick={(node) => act(() => moveAssetsToFolder(targetIds, node.path))} />
        ) : null}
      </div>
    )
  }

  const isImageAsset = a?.type === 'image' && !a.deletedAt && !a.missing
  const moreRow = (
    <div className="menu-row">
      <div>
        <button
          role="menuitem"
          aria-haspopup="menu"
          aria-expanded={moreExpanded}
          onMouseEnter={() => setOpenSub('__more__')}
          onFocus={() => setOpenSub('__more__')}
          onClick={() => setOpenSub('__more__')}
        >
          <Icon name="more-h" />
          更多
          <Icon name="chev-r" className="ic sub" />
        </button>
      </div>
      {moreExpanded ? (
        <div ref={moreRef} className="menu glass-menu open submenu ctx-more-submenu" role="menu">
          {row({ icon: 'spark', label: '反推标签', fn: inferTags }, 'infer-tags', true)}
        </div>
      ) : null}
    </div>
  )

  return (
    <div
      style={{ position: 'fixed', inset: 0, zIndex: 95, pointerEvents: ctxMenu ? 'auto' : 'none' }}
      onClick={close}
      onContextMenu={(e) => {
        e.preventDefault()
        close()
        /* 遮罩铺满视口,第二张卡片上的右键先落到这里。原样吃掉只关菜单,
           用户得再右键一次才轮到卡片,表现为「右键两次才生效」。
           这里把遮罩临时移出命中测试拿到真实目标,再把同一位置的右键原样转发,
           于是这一次右键就直接选中并弹出新菜单。
           命中仍在遮罩内(点在菜单自己身上)时不转发:事件会再次冒泡回本处理器。 */
        const el = e.currentTarget as HTMLElement
        const prev = el.style.pointerEvents
        el.style.pointerEvents = 'none'
        const hit = document.elementFromPoint(e.clientX, e.clientY)
        el.style.pointerEvents = prev
        if (!hit || el.contains(hit)) return
        hit.dispatchEvent(new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          button: 2,
          buttons: 2,
          clientX: e.clientX,
          clientY: e.clientY
        }))
      }}
    >
      <div
        ref={menuRef}
        /* 关闭时摘掉 .open 换上 .closing:.open 把 opacity 定在 1,只有摘掉它才能从 1 过渡到 0。
           .closing 写在 menu.css 里 .open 之后,同特异性靠顺序取胜。 */
        className={`menu glass-menu ctx-menu${ctxMenu ? ' open' : ' closing'}`}
        role="menu"
        aria-label="素材操作"
        style={{
          top: pos?.top ?? m.y,
          left: pos?.left ?? m.x,
          visibility: pos ? 'visible' : 'hidden'
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {items.map((it) => (
          <div key={it.label}>
            {it.sepBefore ? <div className="sep" /> : null}
            {row(it, it.label)}
            {it.label === '导出…' && isImageAsset ? moreRow : null}
          </div>
        ))}
      </div>
    </div>
  )
}
