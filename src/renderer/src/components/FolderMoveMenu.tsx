import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { canDropFolder } from '../data/folder-drag'
import { Icon } from './Icons'

export interface MoveNode {
  path: string
  label: string
  selectable: boolean
  children: MoveNode[]
  /** 跨库移动的落点:选中的库与库内相对目录(库节点自身是库根) */
  target?: { libraryId: number; destFolder: string }
}

/**
 * 按目录路径建层级树。source 为 null 时不做源目录过滤,所有节点都可选,
 * 供素材右键菜单复用;传源目录时排除自身、后代与当前父目录。
 */
export function buildMoveTree(paths: string[], source: string | null): MoveNode {
  const root: MoveNode = { path: '', label: '库根目录', selectable: source == null, children: [] }
  const byPath = new Map<string, MoveNode>([['', root]])
  for (const item of paths) {
    const cut = item.lastIndexOf('/')
    const node: MoveNode = {
      path: item,
      label: cut < 0 ? item : item.slice(cut + 1),
      selectable: source == null ? true : canDropFolder(source, item, 'inside', true),
      children: []
    }
    byPath.set(item, node)
    ;(byPath.get(cut < 0 ? '' : item.slice(0, cut)) ?? root).children.push(node)
  }
  const prune = (node: MoveNode): MoveNode | null => {
    if (source != null && (node.path === source || node.path.startsWith(`${source}/`))) return null
    const children = node.children.map(prune).filter((child): child is MoveNode => child != null)
    if (!node.selectable && children.length === 0) return null
    return { ...node, children }
  }
  return prune(root) ?? { ...root, children: [] }
}

/** 多级移动菜单:悬停展开子级,点击文件夹直接移入。 */
export function MoveLevel({
  node,
  onPick,
  anchor
}: {
  node: MoveNode
  onPick: (node: MoveNode) => void
  anchor?: HTMLElement | null
}): React.JSX.Element {
  const [open, setOpen] = useState<{ path: string; anchor: HTMLElement } | null>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  const nested = anchor != null

  useLayoutEffect(() => {
    const menu = ref.current
    if (!menu) return
    const margin = 8
    const width = menu.offsetWidth
    const height = menu.offsetHeight
    if (!nested) {
      const row = menu.parentElement?.getBoundingClientRect()
      if (!row) return
      const top = Math.max(margin, Math.min(row.top - 5, window.innerHeight - height - margin))
      menu.style.top = `${top - row.top}px`
      menu.classList.toggle('flip-x', row.right + 3 + width > window.innerWidth - margin)
      return
    }
    const row = anchor.getBoundingClientRect()
    const flip = row.right + 3 + width > window.innerWidth - margin
    setPos({
      left: flip ? row.left - 3 - width : row.right + 3,
      top: Math.max(margin, Math.min(row.top - 5, window.innerHeight - height - margin))
    })
  }, [anchor, nested])

  const content = (
    <>
      {node.children.map((child) => (
        <div
          key={child.path}
          className="menu-row"
          onMouseEnter={(event) => setOpen({ path: child.path, anchor: event.currentTarget })}
        >
          <button
            type="button"
            role="menuitem"
            title={child.children.length > 0 ? '点击移入，悬停展开子文件夹' : undefined}
            aria-haspopup={child.children.length > 0 ? 'menu' : undefined}
            aria-expanded={child.children.length > 0 ? open?.path === child.path : undefined}
            onFocus={(event) =>
              setOpen(child.children.length > 0 ? { path: child.path, anchor: event.currentTarget.parentElement as HTMLElement } : null)
            }
            onClick={(event) => {
              if (child.selectable) {
                onPick(child)
                return
              }
              const row = event.currentTarget.parentElement as HTMLElement
              setOpen((value) => (value?.path === child.path ? null : { path: child.path, anchor: row }))
            }}
          >
            {child.label}
            {child.children.length > 0 ? <Icon name="chev-r" className="ic sub" /> : null}
          </button>
          {open?.path === child.path && child.children.length > 0 ? (
            <MoveLevel node={child} onPick={onPick} anchor={open.anchor} />
          ) : null}
        </div>
      ))}
      {node.children.length === 0 ? <div className="menu-empty">没有可移动到的文件夹</div> : null}
    </>
  )

  if (nested) {
    return createPortal(
      <div
        ref={ref}
        className="menu glass-menu open folder-move-popup"
        role="menu"
        style={{ left: pos?.left ?? 0, top: pos?.top ?? 0, visibility: pos ? 'visible' : 'hidden' }}
      >
        {content}
      </div>,
      document.body
    )
  }

  return (
    <div ref={ref} className="menu glass-menu open submenu folder-move-menu" role="menu">
      {content}
    </div>
  )
}
