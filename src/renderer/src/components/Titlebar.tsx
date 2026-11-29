import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useUI } from '../store/ui'
import { Icon } from './Icons'
import { SettingsMenu } from './SettingsMenu'

interface TabDrag {
  id: string
  name: string
  pointerId: number
  startX: number
  offsetX: number
  width: number
  height: number
  top: number
  active: boolean
}

interface TabGhost {
  id: string
  name: string
  x: number
  offsetX: number
  width: number
  height: number
  top: number
}

export function Titlebar(): React.JSX.Element {
  const tabs = useUI((s) => s.tabs)
  const activeTabId = useUI((s) => s.activeTabId)
  const openTab = useUI((s) => s.openTab)
  const moveTab = useUI((s) => s.moveTab)
  const openMenu = useUI((s) => s.openMenu)
  const setOpenMenu = useUI((s) => s.setOpenMenu)
  const inspHidden = useUI((s) => s.inspHidden)
  const toggleInspector = useUI((s) => s.toggleInspector)
  const navRef = useRef<HTMLElement | null>(null)
  const dragRef = useRef<TabDrag | null>(null)
  const dragEndAt = useRef(0)
  const [ghost, setGhost] = useState<TabGhost | null>(null)

  useEffect(() => {
    const computeDrop = (clientX: number, id: string): number | null => {
      const nav = navRef.current
      if (!nav) return null
      const others = useUI.getState().tabs.filter((t) => t.id !== id)
      let index = 0
      for (const tab of others) {
        const el = nav.querySelector<HTMLElement>(`[data-tab-id="${tab.id}"]`)
        if (!el) return null
        const r = el.getBoundingClientRect()
        if (clientX > r.left + r.width / 2) index++
      }
      return index
    }

    const finish = (): void => {
      const drag = dragRef.current
      if (!drag) return
      if (drag.active) dragEndAt.current = performance.now()
      dragRef.current = null
      setGhost(null)
    }

    const onMove = (e: PointerEvent): void => {
      const drag = dragRef.current
      if (!drag || drag.pointerId !== e.pointerId) return
      if (e.buttons === 0) {
        finish()
        return
      }
      if (!drag.active) {
        if (Math.abs(e.clientX - drag.startX) < 4) return
        drag.active = true
        setOpenMenu(null)
        setGhost({
          id: drag.id,
          name: drag.name,
          x: e.clientX,
          offsetX: drag.offsetX,
          width: drag.width,
          height: drag.height,
          top: drag.top
        })
      } else {
        setGhost((g) => (g ? { ...g, x: e.clientX } : g))
      }
      const toIndex = computeDrop(e.clientX, drag.id)
      const fromIndex = useUI.getState().tabs.findIndex((t) => t.id === drag.id)
      if (toIndex != null && toIndex !== fromIndex) useUI.getState().moveTab(drag.id, toIndex)
    }

    const onUp = (e: PointerEvent): void => {
      const drag = dragRef.current
      if (!drag || drag.pointerId !== e.pointerId) return
      finish()
    }
    const onCancel = (): void => finish()

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    window.addEventListener('blur', onCancel)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
      window.removeEventListener('blur', onCancel)
    }
  }, [setOpenMenu])

  const onTabPointerDown = (e: React.PointerEvent<HTMLButtonElement>, id: string, name: string): void => {
    if (e.button !== 0) return
    const rect = e.currentTarget.getBoundingClientRect()
    dragRef.current = {
      id,
      name,
      pointerId: e.pointerId,
      startX: e.clientX,
      offsetX: e.clientX - rect.left,
      width: rect.width,
      height: rect.height,
      top: rect.top,
      active: false
    }
  }

  return (
    <>
    <header className="titlebar glass-titlebar">
      {/* 品牌区只剩齿轮:logo 方块已删除(它是个没有文字的孤立色块,和下面的窗口控制、
          库按钮都不同尺寸,只贡献噪音)。齿轮是「创建资源库 / 资源库管理 / 偏好设置」
          的唯一入口,必须留着。 */}
      <div className="brand-section">
        <button
          className={`settings-btn${openMenu === 'settings' ? ' on' : ''}`}
          data-menu="settings"
          title="软件设置"
          aria-label="软件设置"
          aria-expanded={openMenu === 'settings'}
          onClick={() => setOpenMenu(openMenu === 'settings' ? null : 'settings')}
        >
          <Icon name="gear" />
        </button>
      </div>
      <SettingsMenu />
      {/* 素材库切换:每个库一颗胶囊(样式见 app.css 的 .lib-tab)。
          这里既不挂「关闭」也不挂「新建」——它们在标题栏里就是浏览器标签页的样子,
          且一颗胶囊才 32px 高,塞进第二个图标后命中区会挤成一团。
          库的新建/关闭改由齿轮菜单承载:创建资源库 / 资源库管理 › 关闭当前素材库。 */}
      <nav
        className={`lib-tabs${ghost ? ' sorting' : ''}`}
        aria-label="素材库切换"
        ref={navRef}
        onClickCapture={(e) => {
          if (performance.now() - dragEndAt.current < 300) {
            e.preventDefault()
            e.stopPropagation()
          }
        }}
      >
        {tabs.map((t) => {
          return (
            <button
              key={t.id}
              data-tab-id={t.id}
              className={`lib-tab${t.id === activeTabId ? ' on' : ''}${t.id === ghost?.id ? ' dragging' : ''}`}
              title={`${t.name} · 本地库 · 可拖动排序，Alt+←/→ 移动`}
              aria-current={t.id === activeTabId ? 'page' : undefined}
              aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
              onPointerDown={(e) => onTabPointerDown(e, t.id, t.name)}
              onKeyDown={(e) => {
                if (!e.altKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return
                const index = tabs.findIndex((tab) => tab.id === t.id)
                const to = index + (e.key === 'ArrowLeft' ? -1 : 1)
                if (index < 0 || to < 0 || to >= tabs.length) return
                e.preventDefault()
                moveTab(t.id, to)
              }}
              onClick={() => {
                if (performance.now() - dragEndAt.current < 300) return
                setOpenMenu(null)
                openTab(t.id)
              }}
            >
              <Icon name="drive" />
              {t.name}
            </button>
          )
        })}
      </nav>
      <div className="tb-spacer" />
      <div className="win-ctrls">
        <span className="tb-sep" />
        <button
          className={`tb-btn${inspHidden ? '' : ' on'}`}
          title={inspHidden ? '展开右侧信息面板 (N)' : '收起右侧信息面板 (N)'}
          aria-label={inspHidden ? '展开右侧信息面板 (N)' : '收起右侧信息面板 (N)'}
          aria-pressed={!inspHidden}
          onClick={toggleInspector}
        >
          <Icon name="panel-r" />
        </button>
        <button className="tb-btn" title="最小化" aria-label="最小化窗口" onClick={() => window.windowApi.minimize()}>
          <Icon name="minus" />
        </button>
        <button className="tb-btn" title="最大化" aria-label="最大化窗口" onClick={() => window.windowApi.maximize()}>
          <Icon name="sq" />
        </button>
        <button className="tb-btn close" title="关闭" aria-label="关闭窗口" onClick={() => window.windowApi.close()}>
          <Icon name="x" />
        </button>
      </div>
    </header>
    {ghost
      ? createPortal(
        <div
          className="lib-tab lib-tab-ghost"
          style={{
            width: ghost.width,
            height: ghost.height,
            transform: `translate3d(${ghost.x - ghost.offsetX}px, ${ghost.top}px, 0) scale(1.05)`
          }}
          aria-hidden="true"
        >
          <Icon name="drive" />
          {ghost.name}
        </div>,
        document.body
      )
      : null}
    </>
  )
}
