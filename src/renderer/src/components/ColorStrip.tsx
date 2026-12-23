import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useUI } from '../store/ui'
import { useMenuFocus } from './useMenuFocus'
import { cancelColorMenuClose, scheduleColorMenuClose } from '../data/color-menu'
import { hexToHsv, hexToRgb, hsvToHex, normalizeHex, type Hsv } from '../data/color-picker'

/**
 * 颜色构造:取色器(SV 方块 + 色相条 + 数值读数 + hex 输入),
 * 拖动或手输都写入 stripColor;有筛选值时显示「清除颜色筛选」。
 */
export function ColorStrip(): React.JSX.Element | null {
  const cbarOpen = useUI((s) => s.cbarOpen)
  const stripColor = useUI((s) => s.stripColor)
  const setStripColor = useUI((s) => s.setStripColor)
  const ref = useRef<HTMLDivElement>(null)

  /* 三态:open 决定外观,shown 决定是否带 .open,mounted 决定是否留在 DOM。
     原来 `if (!cbarOpen) return null` 一关就卸载,menu.css 里 `.menu` 的 transition
     与 `.menu.closing` 都无从生效 —— 浮层永远 0ms 硬消失。
     入场不需要额外状态:`.menu.open` 自带 @starting-style,挂载首帧就已带 .open。
     卸载定时器不能省:reduced-motion 下 glass.css 全局移除过渡,transitionend 永不触发。 */
  const [mounted, setMounted] = useState(cbarOpen)
  const [shown, setShown] = useState(cbarOpen)
  useMenuFocus(cbarOpen && mounted, ref, () => useUI.getState().toggleCbar())

  useEffect(() => {
    if (cbarOpen) {
      setMounted(true)
      setShown(true)
      return
    }
    /* 同 Dropdown:焦点被下拉菜单抢走时立即卸载,避免两块浮层叠着一起淡出。
       setOpenMenu 会把 cbarOpen 置 false,所以这种切换读到的 openMenu 非空。 */
    if (useUI.getState().openMenu !== null) {
      setShown(false)
      setMounted(false)
      return
    }
    setShown(false)
    const timer = window.setTimeout(() => setMounted(false), 160)
    return () => window.clearTimeout(timer)
  }, [cbarOpen])

  /* 定位要等元素真的挂上。三态里 mounted 比 cbarOpen 晚一帧:打开的那次渲染
     mounted 仍是 false,组件 return null;而依赖 [cbarOpen] 此刻已经落定,
     等元素出现后不会再跑 —— 浮层带着 position:fixed 却没有 top/left,
     掉到 body 末尾的静态位置(实测 [0,860],视口正下方),看起来像没反应。
     把 mounted 放进依赖,并保留 useLayoutEffect,让定位在绘制前写完内联样式。 */
  useLayoutEffect(() => {
    if (!cbarOpen || !mounted) return
    const el = ref.current
    const btn = document.getElementById('colorBtn')
    if (!el || !btn) return
    const r = btn.getBoundingClientRect()
    el.style.top = `${r.bottom + 6}px`
    el.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - el.offsetWidth - 8))}px`
  }, [cbarOpen, mounted])

  useEffect(() => {
    if (!cbarOpen) return
    const close = (event: PointerEvent): void => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (ref.current?.contains(target) || document.getElementById('colorBtn')?.contains(target)) return
      useUI.getState().toggleCbar()
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') useUI.getState().toggleCbar()
    }
    document.addEventListener('pointerdown', close, true)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', close, true)
      document.removeEventListener('keydown', onKey)
    }
  }, [cbarOpen])

  /* 取色器状态:打开时以当前筛选色为初值,没有筛选色就落到默认蓝。
     指针位置与筛选值同源,不会出现「面板显示一个色、筛的是另一个色」。 */
  const [hsv, setHsv] = useState<Hsv>({ h: 228, s: 130, v: 225 })
  const hsvRef = useRef(hsv)
  hsvRef.current = hsv
  /* 面板显示的 hex 单独存一份,不每帧从 hsv 反推:hsv 取整后转回来可能差 1 个色阶
     (#3CDDCE → #3CDDCD),反推会让输入框与预览、读数对不上。 */
  const [shownHex, setShownHex] = useState('#6E85E1')
  const [hexDraft, setHexDraft] = useState('')
  const hexFocused = useRef(false)

  /* 打开那一次读取初值:只在 cbarOpen 变 true 时写入,展开期间拖动取色器不被回写。 */
  const openInitial = useRef<string | null>(null)
  openInitial.current = stripColor
  useEffect(() => {
    if (!cbarOpen) return
    /* 输入框在面板关闭时会随 DOM 卸载,onBlur 不会触发;不清掉这个标记,
       下次打开时输入框会一直显示上次手输的旧值。 */
    hexFocused.current = false
    const initial = openInitial.current
    const next = initial ? hexToHsv(initial) : null
    if (next && initial) {
      setHsv(next)
      setShownHex(initial)
      setHexDraft(initial)
    }
  }, [cbarOpen])

  const rgb = hexToRgb(shownHex)

  useEffect(() => {
    if (!hexFocused.current) setHexDraft(shownHex)
  }, [shownHex])

  /* 这两个 ref 必须在 `if (!mounted) return null` 之前:早退会让两次渲染的 hook 数量不一致,
     React 抛 #310 并丢弃整棵子树(点按钮完全没反应)。 */
  const svRef = useRef<HTMLDivElement>(null)
  const hueRef = useRef<HTMLDivElement>(null)

  if (!mounted) return null

  /* 拖动取色器:pointerdown 后指针捕获到控件上,拖出边界仍继续更新,松开即结束。
     写入筛选值放在事件回调里,不放进 setState 的 updater——StrictMode 会双调用 updater,
     在那里调用 setStripColor 会把副作用执行两遍。 */
  const apply = (next: Hsv): void => {
    setHsv(next)
    const nextHex = hsvToHex(next)
    setShownHex(nextHex)
    setStripColor(nextHex)
  }

  const dragStart = (
    event: React.PointerEvent,
    track: (clientX: number, clientY: number) => void
  ): void => {
    if (event.button !== 0) return
    event.preventDefault()
    const el = event.currentTarget as HTMLElement
    el.setPointerCapture(event.pointerId)
    track(event.clientX, event.clientY)
    const move = (e: PointerEvent): void => track(e.clientX, e.clientY)
    const up = (): void => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', up)
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }

  const trackSv = (clientX: number, clientY: number): void => {
    const el = svRef.current
    if (!el) return
    const r = el.getBoundingClientRect()
    if (r.width <= 0 || r.height <= 0) return
    const x = Math.min(1, Math.max(0, (clientX - r.left) / r.width))
    const y = Math.min(1, Math.max(0, (clientY - r.top) / r.height))
    apply({ h: hsvRef.current.h, s: Math.round(x * 255), v: Math.round((1 - y) * 255) })
  }

  const trackHue = (clientX: number): void => {
    const el = hueRef.current
    if (!el) return
    const r = el.getBoundingClientRect()
    if (r.width <= 0) return
    const x = Math.min(1, Math.max(0, (clientX - r.left) / r.width))
    apply({ ...hsvRef.current, h: Math.round(x * 360) })
  }

  /* hex 输入:合法值立即写入筛选;非法值只回退显示,不把半截输入当成颜色 */
  const commitHex = (value: string): void => {
    const norm = normalizeHex(value)
    const next = norm ? hexToHsv(norm) : null
    if (!norm || !next) {
      setHexDraft(shownHex)
      return
    }
    setHsv(next)
    setShownHex(norm)
    setStripColor(norm)
    setHexDraft(norm)
  }

  const node = (
    <div
      ref={ref}
      className={`menu glass-menu pick-menu color-menu${shown ? ' open' : ' closing'}`}
      id="cbar"
      role="menu"
      aria-label="颜色构造"
      onPointerEnter={cancelColorMenuClose}
      onPointerLeave={(event) => { if ((event.relatedTarget as Node | null) === document.getElementById('colorBtn')) return; scheduleColorMenuClose(() => { if (useUI.getState().cbarOpen) useUI.getState().toggleCbar() }) }}
    >
      <div className="picker">
        <div className="picker-main">
          <div
            ref={svRef}
            className="picker-sv"
            style={{ background: `linear-gradient(to top,#000,transparent),linear-gradient(to right,#fff,hsl(${hsv.h} 100% 50%))` }}
            onPointerDown={(event) => dragStart(event, trackSv)}
          >
            <span
              className="picker-sv-dot"
              style={{ left: `${(hsv.s / 255) * 100}%`, top: `${(1 - hsv.v / 255) * 100}%` }}
            />
          </div>
          <div ref={hueRef} className="picker-hue" onPointerDown={(event) => dragStart(event, trackHue)}>
            <span className="picker-hue-dot" style={{ left: `${(hsv.h / 360) * 100}%` }} />
          </div>
          <div className="picker-hexrow">
            <input
              className="picker-hex"
              value={hexDraft}
              spellCheck={false}
              autoComplete="off"
              aria-label="十六进制颜色"
              onFocus={() => { hexFocused.current = true }}
              onChange={(event) => setHexDraft(event.target.value)}
              onBlur={(event) => { hexFocused.current = false; commitHex(event.target.value) }}
              onKeyDown={(event) => { if (event.key === 'Enter') commitHex(event.currentTarget.value) }}
            />
            <span className="picker-preview" style={{ background: shownHex }} />
          </div>
        </div>
        <div className="picker-readout">
          <span className="picker-readout-title">当前颜色</span>
          <div className="picker-values">
            <label>H<input readOnly tabIndex={-1} value={Math.round(hsv.h)} /></label>
            <label>R<input readOnly tabIndex={-1} value={rgb?.r ?? 0} /></label>
            <label>S<input readOnly tabIndex={-1} value={Math.round(hsv.s)} /></label>
            <label>G<input readOnly tabIndex={-1} value={rgb?.g ?? 0} /></label>
            <label>V<input readOnly tabIndex={-1} value={Math.round(hsv.v)} /></label>
            <label>B<input readOnly tabIndex={-1} value={rgb?.b ?? 0} /></label>
          </div>
        </div>
      </div>

      {stripColor ? (
        <button className="color-menu-clear" onClick={() => setStripColor(null)}>清除颜色筛选</button>
      ) : null}
    </div>
  )
  return createPortal(node, document.body)
}
