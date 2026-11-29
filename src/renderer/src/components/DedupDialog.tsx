import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { formatBytes } from '../data/query'
import { useUI } from '../store/ui'
import { Icon } from './Icons'
import type { DedupCandidate, DedupGroup, DedupRule } from '../../../shared/types'
import { planDedupCleanup } from '../../../shared/dedupSelection'

type Phase = 'idle' | 'scanning' | 'ready'
type DedupView = 'grid' | 'list'

const RULE_KEY = 'dedup-rule'
const VIEW_KEY = 'dedup-view'
const CARD_WIDTH_KEY = 'dedup-card-width'
const CARD_WIDTH_MIN = 150
const CARD_WIDTH_MAX = 320
const CARD_WIDTH_DEFAULT = 224

const RULES: { key: DedupRule; label: string }[] = [
  { key: 'strict', label: '严格' },
  { key: 'balanced', label: '适中' },
  { key: 'loose', label: '宽松' }
]

const CandidateCard = memo(function CandidateCard({
  candidate,
  libraryId,
  selected,
  recommended,
  disabled,
  groupIndex,
  view,
  onSelect
}: {
  candidate: DedupCandidate
  libraryId: number
  selected: boolean
  recommended: boolean
  disabled: boolean
  groupIndex: number
  view: DedupView
  onSelect: (groupIndex: number, candidateId: number) => void
}): React.JSX.Element {
  const url = `media://${libraryId}/${encodeURIComponent(candidate.relPath)}?v=${candidate.fingerprint}`
  const list = view === 'list'
  const idBase = `dedup-candidate-${candidate.id}`
  const labelIds = `${idBase}-action ${idBase}-name${recommended ? ` ${idBase}-recommended` : ''}`
  return (
    <button
      type="button"
      className={`dedup-card${selected ? ' on' : ''}${list ? ' list' : ''}`}
      role="radio"
      aria-checked={selected}
      aria-labelledby={labelIds}
      aria-describedby={`${idBase}-path ${idBase}-dims`}
      tabIndex={selected ? 0 : -1}
      data-candidate-id={candidate.id}
      disabled={disabled}
      title={selected ? '当前保留这张' : '点击保留这张'}
      onClick={() => onSelect(groupIndex, candidate.id)}
    >
      <span className="sr-only" id={`${idBase}-action`}>保留</span>
      {recommended ? <span className="sr-only" id={`${idBase}-recommended`}>推荐</span> : null}
      <span className="dedup-card-img">
        <img
          src={url}
          alt=""
          width={candidate.width || 4}
          height={candidate.height || 3}
          loading="lazy"
        />
        {!list && recommended ? <span className="dedup-card-badge"><Icon name="check" />推荐</span> : null}
        {!list && selected ? <span className="dedup-card-keep"><Icon name="check" />保留</span> : null}
      </span>
      <span className="dedup-card-meta">
        <span className="dedup-card-name-row">
          <span className="dedup-card-name" id={`${idBase}-name`} title={candidate.name}>{candidate.name}</span>
          {list && recommended ? <span className="dedup-tag recommend">推荐</span> : null}
          {list && selected ? <span className="dedup-tag keep">保留</span> : null}
        </span>
        <span className="dedup-card-path" id={`${idBase}-path`} title={candidate.relPath}>{candidate.relPath}</span>
        <span className="dedup-card-dims" id={`${idBase}-dims`}>
          {candidate.width && candidate.height ? `${candidate.width}×${candidate.height}` : '尺寸未知'}
          {' · '}
          {formatBytes(candidate.sizeBytes)}
        </span>
      </span>
    </button>
  )
})

export function DedupDialog(): React.JSX.Element | null {
  const open = useUI((s) => s.openMenu === 'dedup')
  const setOpenMenu = useUI((s) => s.setOpenMenu)
  const tabs = useUI((s) => s.tabs)
  const activeTabId = useUI((s) => s.activeTabId)
  const nav = useUI((s) => s.nav)
  const reloadActiveLibrary = useUI((s) => s.reloadActiveLibrary)
  const showToast = useUI((s) => s.showToast)

  const libraryId = useMemo(
    () => tabs.find((tab) => tab.id === activeTabId)?.libraryId ?? null,
    [tabs, activeTabId]
  )

  const dialogRef = useRef<HTMLElement>(null)
  const openFocus = useRef<HTMLElement | null>(null)
  const aliveRef = useRef(true)
  const [mounted, setMounted] = useState(open)
  const [shown, setShown] = useState(false)
  const [rule, setRule] = useState<DedupRule>('balanced')
  const [phase, setPhase] = useState<Phase>('idle')
  const [progress, setProgress] = useState({ done: 0, total: 0, cached: 0 })
  const [groups, setGroups] = useState<DedupGroup[]>([])
  const [keepers, setKeepers] = useState<number[]>([])
  const [groupSelected, setGroupSelected] = useState<boolean[]>([])
  const [scannedCount, setScannedCount] = useState(0)
  const [cachedCount, setCachedCount] = useState(0)
  const [cleaning, setCleaning] = useState(false)
  const [view, setView] = useState<DedupView>('grid')
  const [cardWidth, setCardWidth] = useState(CARD_WIDTH_DEFAULT)

  useEffect(() => {
    if (open) setMounted(true)
  }, [open])

  useEffect(() => {
    if (open) return
    setShown(false)
    if (!mounted) return
    const timer = window.setTimeout(() => setMounted(false), 180)
    return () => window.clearTimeout(timer)
  }, [open, mounted])

  /* 关闭弹窗就丢本次结果:下次打开从空白开始,只有文件哈希缓存会在磁盘上保留 */
  useEffect(() => {
    if (open || cleaning || phase === 'scanning') return
    setPhase('idle')
    setGroups([])
    setKeepers([])
    setGroupSelected([])
    setScannedCount(0)
    setCachedCount(0)
    setProgress({ done: 0, total: 0, cached: 0 })
  }, [open, cleaning, phase])

  /* 与偏好面板同规则:下一帧才显形,退场走完再卸载 */
  useEffect(() => {
    if (!open) return
    const id = requestAnimationFrame(() => setShown(true))
    return () => cancelAnimationFrame(id)
  }, [open])

  useEffect(() => {
    if (!mounted) {
      const target = openFocus.current
      openFocus.current = null
      if (target?.isConnected) target.focus()
      return
    }
    openFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const id = requestAnimationFrame(() => {
      dialogRef.current?.querySelector<HTMLElement>('.dedup-close')?.focus()
    })
    return () => cancelAnimationFrame(id)
  }, [mounted])

  /* Esc 走关闭路径并截断冒泡,别让全局 Esc 再叠一次 */
  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopImmediatePropagation()
      setOpenMenu(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, setOpenMenu])

  /* 模态面板自己收住 Tab */
  useEffect(() => {
    if (!open || !mounted) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Tab') return
      const root = dialogRef.current
      if (!root) return
      const focusable = Array.from(root.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
      )).filter((el) => el.getClientRects().length > 0)
      if (focusable.length === 0) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      const active = document.activeElement
      if (!root.contains(active)) {
        event.preventDefault()
        first.focus()
        return
      }
      if (event.shiftKey && active === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && active === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, mounted])

  useEffect(() => {
    if (!open) return
    aliveRef.current = true
    return () => { aliveRef.current = false }
  }, [open])

  /* 规则是长期偏好:上次选过的相似度下次打开还在 */
  useEffect(() => {
    if (!open) return
    let cancelled = false
    void window.windowApi.state.get(RULE_KEY).then((raw) => {
      if (cancelled) return
      if (raw === 'strict' || raw === 'balanced' || raw === 'loose') setRule(raw)
    }).catch(() => undefined)
    return () => { cancelled = true }
  }, [open])

  useEffect(() => {
    if (!open) return
    let cancelled = false
    void Promise.all([
      window.windowApi.state.get(VIEW_KEY),
      window.windowApi.state.get(CARD_WIDTH_KEY)
    ]).then(([rawView, rawWidth]) => {
      if (cancelled) return
      if (rawView === 'grid' || rawView === 'list') setView(rawView)
      const width = Number(rawWidth)
      if (Number.isFinite(width)) {
        setCardWidth(Math.min(CARD_WIDTH_MAX, Math.max(CARD_WIDTH_MIN, width)))
      }
    }).catch(() => undefined)
    return () => { cancelled = true }
  }, [open])

  const chooseRule = (next: DedupRule): void => {
    setRule(next)
    void window.windowApi.state.set(RULE_KEY, next).catch(() => {})
  }

  const chooseView = (next: DedupView): void => {
    setView(next)
    void window.windowApi.state.set(VIEW_KEY, next).catch(() => {})
  }

  const chooseCardWidth = (next: number): void => {
    const width = Math.min(CARD_WIDTH_MAX, Math.max(CARD_WIDTH_MIN, next))
    setCardWidth(width)
    void window.windowApi.state.set(CARD_WIDTH_KEY, String(width)).catch(() => {})
  }

  /* 左侧选中的文件夹即扫描范围;其他导航(view)下回落整库 */
  const folder = nav.startsWith('folder:') ? nav.slice('folder:'.length) : null

  const startScan = async (force = false): Promise<void> => {
    if (libraryId == null || (!force && cleaning)) return
    setPhase('scanning')
    setCachedCount(0)
    setProgress({ done: 0, total: 0, cached: 0 })
    const off = window.windowApi.on('dedup:progress', (payload) => setProgress(payload))
    try {
      const result = await window.windowApi.dedup.scan(libraryId, rule, folder)
      if (!aliveRef.current) {
        setPhase('idle')
        setProgress({ done: 0, total: 0, cached: 0 })
        return
      }
      if ('error' in result) {
        setPhase('idle')
        setProgress({ done: 0, total: 0, cached: 0 })
        showToast(result.error, 'warn')
        return
      }
      setGroups(result.groups)
      setKeepers(result.groups.map((group) => group.candidates[0].id))
      setGroupSelected(result.groups.map(() => true))
      setScannedCount(result.scanned)
      setCachedCount(result.cached)
      setPhase('ready')
    } catch {
      setPhase('idle')
      setProgress({ done: 0, total: 0, cached: 0 })
      if (aliveRef.current) showToast('扫描失败，请重试', 'warn')
    } finally {
      off()
    }
  }

  const selectKeeper = useCallback((groupIndex: number, candidateId: number): void => {
    setKeepers((prev) => {
      const next = [...prev]
      next[groupIndex] = candidateId
      return next
    })
  }, [])

  const onGroupKeyDown = (event: React.KeyboardEvent<HTMLDivElement>, groupIndex: number): void => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
    const radios = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]:not([disabled])'))
    if (radios.length === 0) return
    const current = radios.findIndex((radio) => radio === document.activeElement)
    if (current < 0) return
    let next = current
    if (event.key === 'Home') {
      next = 0
    } else if (event.key === 'End') {
      next = radios.length - 1
    } else {
      const delta = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1
      next = (current + delta + radios.length) % radios.length
    }
    event.preventDefault()
    const candidateId = Number(radios[next].dataset.candidateId)
    if (Number.isFinite(candidateId)) selectKeeper(groupIndex, candidateId)
    radios[next].focus()
  }

  const toggleGroup = (groupIndex: number): void => {
    setGroupSelected((prev) => groups.map((_, index) => index === groupIndex ? !(prev[index] ?? true) : (prev[index] ?? true)))
  }

  const selectAllGroups = (): void => setGroupSelected(groups.map(() => true))
  const selectNoGroups = (): void => setGroupSelected(groups.map(() => false))

  const cleanup = async (): Promise<void> => {
    if (cleaning || libraryId == null) return
    const targets = planDedupCleanup(groups, keepers, groupSelected).targetIds
    if (targets.length === 0) return
    if (!window.confirm(`将 ${targets.length} 个重复素材移入素材库回收站（保留磁盘原文件）？`)) return
    const off = window.windowApi.on('assets:trash-progress', (payload) => setProgress({ ...payload, cached: 0 }))
    setCleaning(true)
    setProgress({ done: 0, total: targets.length, cached: 0 })
    let trashed = 0
    let failed = 0
    try {
      const result = await window.windowApi.assets.trash(libraryId, targets)
      trashed = result.trashed
      failed = result.failed
    } catch {
      failed = targets.length
    } finally {
      off()
    }
    setCleaning(false)
    setProgress({ done: 0, total: 0, cached: 0 })
    reloadActiveLibrary()
    if (failed === 0) {
      showToast(`已移入回收站 ${trashed} 个重复素材`)
    } else {
      showToast(`已移入回收站 ${trashed} 个，有 ${failed} 个失败，请重试`, 'warn')
    }
    /* 回收站里的条目不再参与扫描:清掉旧组并立刻重扫,列表里不会留下刚移走的素材 */
    setGroups([])
    setKeepers([])
    setGroupSelected([])
    setScannedCount(0)
    setCachedCount(0)
    setPhase('idle')
    if (aliveRef.current) void startScan(true)
  }

  const cleanupPlan = useMemo(
    () => planDedupCleanup(groups, keepers, groupSelected),
    [groups, keepers, groupSelected]
  )
  const selectedGroupCount = cleanupPlan.selectedGroups
  const toDelete = cleanupPlan.targetIds.length
  const duplicateBytes = cleanupPlan.bytes
  const scanning = phase === 'scanning'

  if (!mounted) return null

  return (
    <div className={`dedup-backdrop${shown ? ' show' : ''}`} role="presentation">
      <section ref={dialogRef} className={`dedup-dialog glass-preferences${shown ? ' show' : ''}`} role="dialog" aria-modal="true" aria-label="重复素材清理">
        <header className="dedup-header">
          <span className="dedup-title">重复素材清理</span>
          <button className="dedup-close" title="关闭" aria-label="关闭" onClick={() => setOpenMenu(null)}><Icon name="x" /></button>
        </header>
        <div className="dedup-toolbar">
          <div className="dedup-rule">
            <span className="dedup-rule-label">相似度</span>
            <div className="dedup-seg" role="radiogroup" aria-label="相似度">
              {RULES.map((r) => (
                <button
                  key={r.key}
                  type="button"
                  role="radio"
                  aria-checked={rule === r.key}
                  className={`dedup-seg-item${rule === r.key ? ' on' : ''}`}
                  onClick={() => chooseRule(r.key)}
                >{r.label}</button>
              ))}
            </div>
          </div>
          <button className="dedup-scan" disabled={scanning || cleaning || libraryId == null} onClick={() => void startScan()}>
            {scanning ? '扫描中…' : '扫描素材'}
          </button>
        </div>
        {(scanning || cleaning) && progress.total > 0 ? (
          <div className="dedup-progress" aria-live="polite">
            <span className="dedup-progress-text">
              {scanning
                ? `正在计算 ${progress.done} / ${progress.total} 张${progress.cached > 0 ? ` · 其余 ${progress.cached} 张复用缓存` : ''}`
                : `已移入 ${progress.done} / ${progress.total}`}
            </span>
            <span className="dedup-progress-bar" style={{ width: `${progress.total ? Math.min(100, (progress.done / progress.total) * 100) : 0}%` }} />
          </div>
        ) : null}
        {phase === 'ready' && groups.length > 0 ? (
          <>
            <div className="dedup-viewbar">
              <div className="dedup-bulk">
                <button type="button" className="dedup-text-btn" disabled={cleaning} onClick={selectAllGroups}>全选</button>
                <button type="button" className="dedup-text-btn" disabled={cleaning} onClick={selectNoGroups}>全不选</button>
                <span className="dedup-bulk-count">已选 {selectedGroupCount} / {groups.length} 组</span>
              </div>
              <div className="dedup-view-controls">
                <div className="dedup-view-toggle" role="group" aria-label="排列方式">
                  <button
                    type="button"
                    className={`dedup-view-btn${view === 'grid' ? ' on' : ''}`}
                    aria-pressed={view === 'grid'}
                    aria-label="网格排列"
                    title="网格排列"
                    onClick={() => chooseView('grid')}
                  ><Icon name="grid" /></button>
                  <button
                    type="button"
                    className={`dedup-view-btn${view === 'list' ? ' on' : ''}`}
                    aria-pressed={view === 'list'}
                    aria-label="列表排列"
                    title="列表排列"
                    onClick={() => chooseView('list')}
                  ><Icon name="list" /></button>
                </div>
                {view === 'grid' ? (
                  <label className="dedup-size" title="调整卡片大小">
                    <Icon name="sliders" />
                    <input
                      type="range"
                      min={CARD_WIDTH_MIN}
                      max={CARD_WIDTH_MAX}
                      step={1}
                      value={cardWidth}
                      aria-label="卡片大小"
                      onChange={(event) => chooseCardWidth(Number(event.target.value))}
                    />
                  </label>
                ) : null}
              </div>
            </div>
          </>
        ) : null}
        <div className="dedup-body">
          {phase === 'idle' ? (
            <div className="dedup-empty">
              <Icon name="scan" className="dedup-empty-icon" />
              <p>扫描素材，自动找出相似图片</p>
              <p className="dedup-empty-hint">未改动的文件会复用本地哈希缓存，中断后可从已完成处继续</p>
            </div>
          ) : phase === 'scanning' ? (
            <div className="dedup-empty">
              <Icon name="scan" className="dedup-empty-icon spin" />
              <p>正在比对图片…</p>
            </div>
          ) : groups.length === 0 ? (
            <div className="dedup-empty">
              <Icon name="check" className="dedup-empty-icon" />
              <p>已扫描 {scannedCount} 张{cachedCount > 0 ? `（复用缓存 ${cachedCount} 张）` : ''}，没有发现相似素材</p>
            </div>
          ) : (
            <div className="dedup-groups" style={{ '--dedup-card-w': `${cardWidth}px` } as React.CSSProperties}>
              {groups.map((group, index) => (
                <div className={`dedup-group${(groupSelected[index] ?? true) ? '' : ' off'}`} key={group.candidates[0].id}>
                  <div className="dedup-group-head">
                    <label className="dedup-group-check">
                      <input
                        type="checkbox"
                        checked={groupSelected[index] ?? true}
                        disabled={cleaning}
                        onChange={() => toggleGroup(index)}
                      />
                      <span>第 {index + 1} 组 · {group.candidates.length} 张</span>
                    </label>
                  </div>
                  <div
                    className={`dedup-group-cards${view === 'list' ? ' list' : ''}`}
                    role="radiogroup"
                    aria-label={`第 ${index + 1} 组保留项`}
                    onKeyDown={(event) => onGroupKeyDown(event, index)}
                  >
                    {group.candidates.map((candidate, candidateIndex) => (
                      <CandidateCard
                        key={candidate.id}
                        candidate={candidate}
                        libraryId={libraryId as number}
                        selected={candidate.id === keepers[index]}
                        recommended={candidateIndex === 0}
                        disabled={cleaning || !(groupSelected[index] ?? true)}
                        groupIndex={index}
                        view={view}
                        onSelect={selectKeeper}
                      />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
        {phase === 'ready' ? (
          <footer className="dedup-footer">
            <span className="dedup-footer-count" title="重复文件合计大小；清理只移出素材库，不删除磁盘原文件">
              已选 {selectedGroupCount} / {groups.length} 组 · 待清理 {toDelete} 个 · 合计 {formatBytes(duplicateBytes)}
            </span>
            <button className="dedup-clean" disabled={cleaning || toDelete === 0} onClick={() => void cleanup()}>
              {cleaning ? '清理中…' : '清理所选'}
            </button>
          </footer>
        ) : null}
      </section>
    </div>
  )
}
