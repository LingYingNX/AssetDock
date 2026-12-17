import { useEffect, useMemo, useRef, useState } from 'react'
import { fmtCount, formatBytes } from '../data/query'
import { useUI } from '../store/ui'
import { Icon } from './Icons'
import { applyTheme, parseTheme, THEME_OPTIONS, writeMirroredTheme, type ThemeMode } from '../data/theme'
import type { UpdateCheckResult, UpdateDownloadProgress } from '../../../shared/appUpdate'
import { ModelSettingsPane } from './ModelSettingsPane'

type CloseAction = 'minimize' | 'quit'
type PreferenceState = {
  autoSync: boolean
  theme: ThemeMode
  autoLaunch: boolean
  closeAction: CloseAction
  blenderPath: string
  cinema4dPath: string
}

const PREFERENCES_KEY = 'preferences'
const DEFAULT_PREFERENCES: PreferenceState = {
  autoSync: true,
  theme: 'light',
  autoLaunch: false,
  closeAction: 'quit',
  blenderPath: '',
  cinema4dPath: ''
}

type SectionKey = 'general' | 'library' | 'model' | 'shortcuts' | 'about'

const SECTIONS: { key: SectionKey; icon: string; label: string }[] = [
  { key: 'general', icon: 'sliders', label: '常用' },
  { key: 'library', icon: 'drive', label: '资源库' },
  { key: 'model', icon: 'spark', label: '模型设置' },
  { key: 'shortcuts', icon: 'more-h', label: '快捷键' },
  { key: 'about', icon: 'info', label: '关于' }
]

/**
 * 快捷键速查(精选常用项)。只列真实绑定的键,不写"计划中"的条目——
 * 文档与实现漂移比没有文档更坏。
 */
const SHORTCUT_GROUPS: { group: string; items: { keys: string; label: string }[] }[] = [
  {
    group: '素材浏览',
    items: [
      { keys: 'F2', label: '重命名选中素材' },
      { keys: 'N', label: '展开 / 收起右侧信息面板' },
      { keys: 'Ctrl C', label: '复制选中素材（可跨资源库粘贴）' },
      { keys: 'Ctrl X', label: '剪切选中素材（可跨资源库粘贴）' },
      { keys: 'Ctrl V', label: '粘贴到当前资源库 / 当前文件夹' },
      { keys: 'Ctrl F', label: '聚焦搜索框' }
    ]
  },
  {
    group: '素材',
    items: [
      { keys: '← →', label: '上一个 / 下一个素材（视频为快进 / 快退 5 秒）' },
      { keys: 'Space', label: '播放 / 暂停（视频）' },
      { keys: '↑ ↓', label: '音量（视频）' },
      { keys: '鼠标滚轮', label: '缩放素材（图片）' },
      { keys: '鼠标左键', label: '拖拽素材' },
      { keys: 'F', label: '全屏 / 退出全屏' },
      { keys: 'M', label: '静音（视频）' }
    ]
  }
]

function readPreferences(raw: string | null): PreferenceState {
  if (!raw) return DEFAULT_PREFERENCES
  try {
    const value = JSON.parse(raw) as Partial<PreferenceState>
    return {
      autoSync: value.autoSync !== false,
      theme: parseTheme(raw),
      autoLaunch: value.autoLaunch === true,
      closeAction: value.closeAction === 'minimize' ? 'minimize' : 'quit',
      blenderPath: typeof value.blenderPath === 'string' ? value.blenderPath : '',
      cinema4dPath: typeof value.cinema4dPath === 'string' ? value.cinema4dPath : ''
    }
  } catch {
    return DEFAULT_PREFERENCES
  }
}

function Choice({ checked, disabled, label, name, onChange }: { checked: boolean; disabled?: boolean; label: string; name: string; onChange?: () => void }): React.JSX.Element {
  return (
    <label className={`pref-choice${disabled ? ' disabled' : ''}`}>
      <input type="radio" name={name} checked={checked} disabled={disabled} onChange={onChange} />
      <span>{label}</span>
    </label>
  )
}

function Check({ checked, label, onChange }: { checked: boolean; label: string; onChange: () => void }): React.JSX.Element {
  return (
    <label className="pref-choice">
      <input type="checkbox" checked={checked} onChange={onChange} />
      <span>{label}</span>
    </label>
  )
}

export function PreferencesDialog(): React.JSX.Element | null {
  const open = useUI((s) => s.openMenu === 'preferences')
  const setOpenMenu = useUI((s) => s.setOpenMenu)
  const libraries = useUI((s) => s.libraries)
  const tabs = useUI((s) => s.tabs)
  const activeTabId = useUI((s) => s.activeTabId)
  const assets = useUI((s) => s.assets)
  const createLibraryFlow = useUI((s) => s.createLibraryFlow)
  const openTab = useUI((s) => s.openTab)
  const closeTab = useUI((s) => s.closeTab)
  const createLibraryTab = useUI((s) => s.createLibraryTab)
  const setLibraries = useUI((s) => s.setLibraries)
  const showToast = useUI((s) => s.showToast)
  const [section, setSection] = useState<SectionKey>('general')
  const [draft, setDraft] = useState<PreferenceState>(DEFAULT_PREFERENCES)
  const [creating, setCreating] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [libraryPath, setLibraryPath] = useState('')
  const [confirmRemove, setConfirmRemove] = useState<number | null>(null)
  const [autoLaunchSupported, setAutoLaunchSupported] = useState(true)
  const [toolStatus, setToolStatus] = useState<{ blender: string; cinema4d: string }>({ blender: '未检测', cinema4d: '未检测' })
  const [appVersion, setAppVersion] = useState('')
  /** 更新检测的四个阶段:未检测 / 检测中 / 有更新 / 无更新;下载是第五个独立阶段 */
  const [update, setUpdate] = useState<UpdateCheckResult | null>(null)
  const [checking, setChecking] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const [progress, setProgress] = useState<UpdateDownloadProgress | null>(null)
  const [downloadError, setDownloadError] = useState('')
  const [downloaded, setDownloaded] = useState(false)
  /** 已下载安装包的本机路径:用于「打开安装包」;下载失败或重新检测时清空 */
  const [downloadedPath, setDownloadedPath] = useState('')
  /** 偏好是否已从磁盘加载完成:加载前不把默认值回写到磁盘 */
  const [draftLoaded, setDraftLoaded] = useState(false)
  const dialogRef = useRef<HTMLElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const openFocus = useRef<HTMLElement | null>(null)
  const createPathRef = useRef<HTMLInputElement>(null)
  const createTriggerRef = useRef<HTMLButtonElement>(null)
  const createWasOpen = useRef(false)
  const [pathError, setPathError] = useState('')

  /* 偏好即时生效:Esc 只负责关闭面板/子弹窗。 */
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      /* 模型下拉是偏好页里的二级浮层：先让它消费 Esc，避免一次关掉整个偏好面板 */
      if (document.querySelector('.model-picker-menu')) return
      e.preventDefault()
      e.stopImmediatePropagation()
      if (createOpen) {
        if (creating) return
        setCreateOpen(false)
        setLibraryPath('')
        setPathError('')
        return
      }
      setOpenMenu(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, createOpen, creating, setOpenMenu])

  const activeLibrary = useMemo(() => {
    const libraryId = tabs.find((tab) => tab.id === activeTabId)?.libraryId
    return libraries.find((library) => library.id === libraryId)
  }, [activeTabId, libraries, tabs])
  const libraryAssets = useMemo(
    () => assets.filter((asset) => asset.libraryId === activeLibrary?.id && !asset.deletedAt && !asset.missing),
    [activeLibrary?.id, assets]
  )
  const librarySize = useMemo(() => libraryAssets.reduce((total, asset) => total + asset.sizeBytes, 0), [libraryAssets])

  useEffect(() => {
    if (!open) return
    // 关于页是面板每次打开都该看到最新数据的只读页:版本号与更新状态都在这里拉
    void window.windowApi.app.version().then((v) => setAppVersion(v)).catch(() => setAppVersion(''))
    // 先标记未加载,避免默认草稿被当成用户修改回写到磁盘。
    setDraftLoaded(false)
    let cancelled = false
    void window.windowApi.state.get(PREFERENCES_KEY).then((raw) => {
      if (cancelled) return
      const loaded = readPreferences(raw)
      setDraft(loaded)
      setDraftLoaded(true)
    })
    void window.windowApi.app.getAutoLaunch().then((r) => {
      if (!cancelled) setAutoLaunchSupported(r.supported)
    })
    void window.windowApi.tools.status().then((r) => {
      if (cancelled) return
      setToolStatus({
        blender: r.blender.available ? (r.blender.version ?? '可用') : (r.blender.error ?? '不可用'),
        cinema4d: r.cinema4d.available ? (r.cinema4d.version ?? '可用') : (r.cinema4d.error ?? '不可用')
      })
    }).catch(() => {
      if (!cancelled) setToolStatus({ blender: '检测失败', cinema4d: '检测失败' })
    })
    return () => { cancelled = true }
  }, [open])

  /* 下载进度走主进程事件:流式下载耗时不可控,invoke 只能在结束时给一次结果。
     只在下载中订阅,结束即摘,面板卸载时也不会留下悬空监听。 */
  useEffect(() => {
    if (!downloading) return
    const off = window.windowApi.on('update:progress', (p) => setProgress(p))
    return off
  }, [downloading])

  // 偏好自动生效:改动立即应用并落盘,不需要保存/取消。
  useEffect(() => {
    if (!open || !draftLoaded) return
    applyTheme(draft.theme)
    writeMirroredTheme(draft.theme)
    void window.windowApi.state.set(PREFERENCES_KEY, JSON.stringify(draft)).catch(() => {
      useUI.getState().showToast('保存偏好设置失败,请重试', 'warn')
    })
  }, [open, draftLoaded, draft])

  useEffect(() => {
    if (!open || !draftLoaded || !autoLaunchSupported) return
    void window.windowApi.app.setAutoLaunch(draft.autoLaunch)
  }, [open, draftLoaded, autoLaunchSupported, draft.autoLaunch])

  /* 遮罩与对话框都是整窗尺寸的层,原来直接 return null 卸载 —— 0ms 硬消失。
     改成:mounted 决定是否在 DOM 里,shown 决定外观两态,关闭后再等退场走完才卸载。
     卸载定时器不能省:reduced-motion 下过渡被全局移除,transitionend 永不触发,
     只靠事件会让关闭后的弹窗永远留在 DOM 里。 */
  const [mounted, setMounted] = useState(open)
  const [shown, setShown] = useState(false)

  useEffect(() => {
    if (open) setMounted(true)
  }, [open])

  /* 打开期间给 html 挂标记:body 摘掉光斑只留纯净底色,避免蓝羽化溢出到弹窗边框外;关窗还原 */
  useEffect(() => {
    if (open) document.documentElement.setAttribute('data-pref-open', '')
    else document.documentElement.removeAttribute('data-pref-open')
    return () => document.documentElement.removeAttribute('data-pref-open')
  }, [open])

  useEffect(() => {
    if (!open) return
    // 下一帧才置 shown:让「已挂载但未显形」这一帧成为过渡起点
    const id = requestAnimationFrame(() => setShown(true))
    return () => cancelAnimationFrame(id)
  }, [open])

  useEffect(() => {
    if (open) return
    setShown(false)
    if (!mounted) return
    const t = window.setTimeout(() => setMounted(false), 180)
    return () => window.clearTimeout(t)
  }, [open, mounted])

  /* 模态面板自己收住 Tab:遮罩从标题栏下方开始,不设陷阱时焦点能跑到后面的库标签/窗口按钮 */
  useEffect(() => {
    if (!open || !mounted) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Tab') return
      const root = document.querySelector<HTMLElement>(createOpen ? '.pref-create-dialog' : '.pref-dialog')
      if (!root) return
      const focusable = Array.from(root.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
      )).filter((el) => el.getClientRects().length > 0)
      if (focusable.length === 0) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      const active = document.activeElement
      if (!root.contains(active)) {
        e.preventDefault()
        first.focus()
        return
      }
      if (e.shiftKey && active === first) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && active === last) {
        e.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, mounted, createOpen])

  /* 打开时把焦点送进面板,关闭后还给打开前的元素 */
  useEffect(() => {
    if (!mounted) {
      const target = openFocus.current
      openFocus.current = null
      if (target?.isConnected) target.focus()
      return
    }
    openFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const id = requestAnimationFrame(() => {
      dialogRef.current?.querySelector<HTMLElement>('.pref-close')?.focus()
    })
    return () => cancelAnimationFrame(id)
  }, [mounted])

  /* 创建资源库是第二层弹窗:焦点进名称输入,关闭回到触发按钮 */
  useEffect(() => {
    if (createOpen) {
      createWasOpen.current = true
      setPathError('')
      const id = requestAnimationFrame(() => createPathRef.current?.focus())
      return () => cancelAnimationFrame(id)
    }
    if (createWasOpen.current) {
      createWasOpen.current = false
      createTriggerRef.current?.focus()
    }
  }, [createOpen])

  /* 关闭面板即解除二次确认,避免下次打开时「移除」还是待确认态 */
  useEffect(() => {
    if (!open) setConfirmRemove(null)
  }, [open])

  /* 分类切换与重新打开都从顶部开始:内容区是共享滚动容器,不重置会继承上一页的滚动位置 */
  useEffect(() => {
    if (open) contentRef.current?.scrollTo({ top: 0 })
  }, [open, section])

  if (!mounted) return null

  const close = (): void => {
    setOpenMenu(null)
  }
  const closeCreate = (force = false): void => {
    if (creating && !force) return
    setCreateOpen(false)
    setLibraryPath('')
    setPathError('')
  }
  const browseLibraryPath = (): void => {
    void window.windowApi.pickFolder().then((path) => {
      if (path) setLibraryPath(path)
      if (path) setPathError('')
    })
  }
  const browseToolPath = (key: 'blenderPath' | 'cinema4dPath'): void => {
    void window.windowApi.pickFile().then((path) => {
      if (path) setDraft((current) => ({ ...current, [key]: path }))
    })
  }
  /* 检测与下载都走主进程：渲染层不直接发网络请求，失败原因由主进程归一成 error 文案 */
  const checkUpdate = async (): Promise<void> => {
    if (checking || downloading) return
    setChecking(true)
    setUpdate(null)
    setDownloadError('')
    setDownloaded(false)
    setDownloadedPath('')
    try {
      setUpdate(await window.windowApi.app.checkUpdate())
    } catch (e) {
      setUpdate({ hasUpdate: false, currentVersion: appVersion, manifest: null, error: e instanceof Error ? e.message : '更新检测失败' })
    } finally {
      setChecking(false)
    }
  }
  const downloadUpdate = async (): Promise<void> => {
    const manifest = update?.manifest
    if (!manifest?.downloadUrl || downloading) return
    setDownloading(true)
    setProgress(null)
    setDownloadError('')
    setDownloaded(false)
    setDownloadedPath('')
    try {
      /* 清单里的 sizeBytes 交给主进程校验：响应带 content-length 时字节数不符会删包报错 */
      const res = await window.windowApi.app.downloadUpdate(manifest.downloadUrl, manifest.sizeBytes)
      if (res.ok) {
        setDownloaded(true)
        setDownloadedPath(res.path ?? '')
      } else {
        setDownloadError(res.error ?? '下载失败')
      }
    } catch (e) {
      setDownloadError(e instanceof Error ? e.message : '下载失败')
    } finally {
      setDownloading(false)
    }
  }
  /* 安装包只在本机打开：应用不做自动安装，下载完成后由用户点按钮启动安装程序 */
  const openDownloadedUpdate = async (): Promise<void> => {
    if (!downloadedPath) {
      setDownloadError('找不到已下载的安装包，请重新下载')
      return
    }
    try {
      const r = await window.windowApi.app.openDownloadedUpdate(downloadedPath)
      if ('error' in r) setDownloadError(r.error)
    } catch (e) {
      setDownloadError(e instanceof Error ? e.message : '无法打开安装包')
    }
  }
  /* 状态行只在有话说时出现：空闲/已是最新不占一行，徽章已说明当前版本 */
  const updateStatus = (): string => {
    if (downloaded) return '已下载到本机，点击「打开安装包」启动安装程序（不会自动安装）'
    if (downloading) return `正在下载 ${progress?.percent ?? 0}%`
    if (checking) return '正在检查更新'
    if (update?.error) return update.error
    return ''
  }
  /* 徽章右对齐显示当前版本；有新版时换成目标版本，与状态行不重复 */
  const updateBadge = update?.hasUpdate ? `新版本 ${update.manifest?.version ?? ''}` : ''
  const createLibrary = (): void => {
    if (!libraryPath) {
      setPathError('请选择存储文件夹路径')
      createPathRef.current?.focus()
      return
    }
    setCreating(true)
    // 库名由主进程取所选文件夹名，这里不再让用户另起名字
    void createLibraryFlow(undefined, libraryPath).then((created) => {
      if (created) closeCreate(true)
    }).finally(() => setCreating(false))
  }

  const generalPane = (
    <>
      <section className="pref-section">
        <h2>主题</h2>
        <div className="pref-theme-grid" role="radiogroup" aria-label="主题">
          {THEME_OPTIONS.map((opt, index) => {
            const active = draft.theme === opt.id
            return (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={active}
                className={`pref-theme-card${active ? ' on' : ''}`}
                onClick={() => setDraft({ ...draft, theme: opt.id })}
                onKeyDown={(e) => {
                  const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
                  if (!step) return
                  e.preventDefault()
                  const nextIndex = (index + step + THEME_OPTIONS.length) % THEME_OPTIONS.length
                  const next = THEME_OPTIONS[nextIndex]
                  setDraft({ ...draft, theme: next.id })
                  const radios = e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]')
                  radios?.[nextIndex]?.focus()
                }}
              >
                <span className="pref-theme-thumb" data-preview-theme={opt.id} aria-hidden="true">
                  <span className="ptp-bar">
                    <span className="ptp-dot" />
                    <span className="ptp-tab" />
                  </span>
                  <span className="ptp-body">
                    <span className="ptp-side">
                      <span className="ptp-nav on" />
                      <span className="ptp-nav" />
                      <span className="ptp-nav" />
                    </span>
                    <span className="ptp-main">
                      <span className="ptp-cards">
                        <span className="ptp-card" />
                        <span className="ptp-card" />
                        <span className="ptp-card" />
                        <span className="ptp-card" />
                      </span>
                    </span>
                  </span>
                  {active ? (
                    <span className="pref-theme-check">
                      <Icon name="check" />
                    </span>
                  ) : null}
                </span>
                <span className="pref-theme-name">{opt.label}</span>
              </button>
            )
          })}
        </div>
      </section>
      <section className="pref-section">
        <h2>启动</h2>
        <div className="pref-options">
          <Check
            checked={draft.autoLaunch}
            label={autoLaunchSupported ? '开机时自动启动' : '开机时自动启动（打包后可用）'}
            onChange={() => setDraft({ ...draft, autoLaunch: !draft.autoLaunch })}
          />
        </div>
      </section>
      <section className="pref-section">
        <h2>关闭按钮</h2>
        <div className="pref-row">
          <Choice name="close-action" label="最小化" checked={draft.closeAction === 'minimize'} onChange={() => setDraft({ ...draft, closeAction: 'minimize' })} />
          <Choice name="close-action" label="退出软件" checked={draft.closeAction === 'quit'} onChange={() => setDraft({ ...draft, closeAction: 'quit' })} />
        </div>
      </section>
      <section className="pref-section">
        <h2>外部预览工具</h2>
        <div className="pref-tool-row">
          <span className="pref-tool-name">Blender</span>
          <span className="pref-path-picker">
            <input
              value={draft.blenderPath}
              placeholder="留空则自动探测"
              aria-label="Blender 程序路径"
              name="blender-path"
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setDraft({ ...draft, blenderPath: e.target.value })}
            />
            <button aria-label="选择 Blender 程序" onClick={() => browseToolPath('blenderPath')}>选择</button>
          </span>
          <span className="pref-tool-status">{toolStatus.blender}</span>
        </div>
        <div className="pref-tool-row">
          <span className="pref-tool-name">Cinema 4D</span>
          <span className="pref-path-picker">
            <input
              value={draft.cinema4dPath}
              placeholder="留空则自动探测"
              aria-label="Cinema 4D 程序路径"
              name="cinema4d-path"
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setDraft({ ...draft, cinema4dPath: e.target.value })}
            />
            <button aria-label="选择 Cinema 4D 程序" onClick={() => browseToolPath('cinema4dPath')}>选择</button>
          </span>
          <span className="pref-tool-status">{toolStatus.cinema4d}</span>
        </div>
      </section>
    </>
  )

  const removeLibrary = async (id: number, name: string): Promise<void> => {
    const result = await window.windowApi.library.remove(id)
    if ('error' in result) {
      showToast(result.error, 'warn')
      return
    }
    setLibraries(await window.windowApi.library.list())
    setConfirmRemove(null)
    showToast(`已移除资源库「${name}」，磁盘文件未删除`)
  }

  const toggleLibraryOpen = (library: { id: number; name: string }, opened: boolean): void => {
    if (opened) {
      const tab = tabs.find((t) => t.libraryId === library.id)
      if (tab) closeTab(tab.id)
      return
    }
    const existing = tabs.find((t) => t.libraryId === library.id)
    if (existing) openTab(existing.id)
    else createLibraryTab(library.id, library.name)
  }

  const libraryPane = (
    <>
      <section className="pref-section">
        <h2>打开资源库是否自动同步</h2>
        <div className="pref-row">
          <Choice name="auto-sync" label="是" checked={draft.autoSync} onChange={() => setDraft({ ...draft, autoSync: true })} />
          <Choice name="auto-sync" label="否" checked={!draft.autoSync} onChange={() => setDraft({ ...draft, autoSync: false })} />
        </div>
      </section>
      <section className="pref-section">
        <h2>资源库信息</h2>
        {libraries.length === 0 ? (
          <div className="pref-library-empty">尚未创建资源库</div>
        ) : (
          <ul className="pref-library-list">
            {libraries.map((library) => {
              const current = library.id === activeLibrary?.id
              const opened = tabs.some((t) => t.libraryId === library.id)
              return (
                <li key={library.id} className={`pref-library${current ? ' current' : ''}`}>
                  <div className="pref-library-badge">
                    <span className="pref-library-icon"><Icon name="layers" /></span>
                    {current ? <span className="pref-current">（当前）</span> : null}
                    <span className="pref-library-name" title={library.name}>{library.name}</span>
                  </div>
                  <div className="pref-library-details">
                    {current ? (
                      <>
                        <span>资源库大小：{formatBytes(librarySize)}</span>
                        <span>素材数量：{fmtCount(libraryAssets.length)}</span>
                      </>
                    ) : null}
                    <span className="pref-library-path">{library.path}</span>
                    <span className="pref-library-actions">
                      <button className="pref-link" onClick={() => window.windowApi.showInFolder(library.path)}>在资源管理器中打开</button>
                      {opened ? null : (
                        <button
                          className={`pref-link${confirmRemove === library.id ? ' danger' : ''}`}
                          onClick={() => {
                            if (confirmRemove === library.id) void removeLibrary(library.id, library.name)
                            else setConfirmRemove(library.id)
                          }}
                        >
                          {confirmRemove === library.id ? '确认移除' : '移除'}
                        </button>
                      )}
                    </span>
                  </div>
                  <label className="pref-lib-switch" title={opened ? '关闭资源库' : '打开资源库'}>
                    <span className="pref-lib-switch-text">{opened ? '已打开' : '已关闭'}</span>
                    <input
                      type="checkbox"
                      className="pref-switch-input"
                      checked={opened}
                      aria-label={`${opened ? '关闭' : '打开'}资源库 ${library.name}`}
                      onChange={() => toggleLibraryOpen(library, opened)}
                    />
                    <span className="pref-switch-track" aria-hidden="true"><span className="pref-switch-thumb" /></span>
                  </label>
                </li>
              )
            })}
          </ul>
        )}
        <div className="pref-create-bar">
          <button ref={createTriggerRef} className="pref-create-library" onClick={() => setCreateOpen(true)}><Icon name="plus" />创建资源库</button>
        </div>
      </section>
    </>
  )

  /* 快捷键为只读速查表:无草稿可改,故不参与「保存/取消」那套提交语义 */
  const shortcutsPane = (
    <>
      {SHORTCUT_GROUPS.map((g) => (
        <section className="pref-section" key={g.group}>
          <h2>{g.group}</h2>
          <div className="pref-keys">
            {g.items.map((it) => (
              <div className="pref-key-row" key={`${g.group}-${it.label}`}>
                <span className="pref-key-label">{it.label}</span>
                <span className="pref-key-combo">
                  {it.keys.split(' ').map((k) => <kbd key={k}>{k}</kbd>)}
                </span>
              </div>
            ))}
          </div>
        </section>
      ))}
    </>
  )

  /* 关于页同为只读:版本号、作者、更新检测与日志都不落偏好草稿 */
  const aboutNotes = update?.manifest?.notes ?? []
  const statusLine = downloadError || updateStatus()
  const statusIsError = Boolean(downloadError || update?.error)
  const aboutPane = (
    <>
      <section className="pref-section">
        <div className="pref-about-card">
          <a
            className="pref-about-mark"
            href="https://github.com/LingYingNX/AssetDock"
            target="_blank"
            rel="noreferrer"
            title="打开 GitHub 仓库"
            aria-label="打开 GitHub 仓库"
          >
            <Icon name="github" />
          </a>
          <div className="pref-about-text">
            <span className="pref-about-name">AssetDock</span>
            <span className="pref-about-author">作者：铃音奈绪</span>
          </div>
          <span className="pref-version-badge" title="当前安装版本">{appVersion || '—'}</span>
        </div>
      </section>

      <section className="pref-section">
        <div className="pref-update-card">
          <div className="pref-update-head">
            <span className="pref-update-label">更新日志</span>
            {updateBadge ? <span className="pref-version-badge">{updateBadge}</span> : null}
          </div>
          <div className="pref-changelog">
            {aboutNotes.length > 0 ? (
              <ul>
                {aboutNotes.map((note, index) => (
                  <li key={`${index}-${note}`}>{note}</li>
                ))}
              </ul>
            ) : (
              <span className="pref-changelog-empty">暂无更新日志</span>
            )}
          </div>
          <div className="pref-update-footer">
            {statusLine ? (
              <div className={`pref-update-status${statusIsError ? ' is-error' : ''}`} role="status" aria-live="polite">{statusLine}</div>
            ) : null}
            {downloading ? (
              /* 服务器没给 content-length 时去掉 value:不定长下载显示滚动条,而不是永远 0% */
              <progress className="pref-update-progress" aria-label="更新进度" max={100} value={progress?.total ? progress.percent : undefined} />
            ) : null}
            <div className="pref-update-actions">
              <button className="pref-update-secondary" disabled={checking || downloading} onClick={() => void checkUpdate()}>
                <Icon name="sync" />
                {checking ? '检查中…' : '检查更新'}
              </button>
              <button className="pref-update-primary" disabled={!update?.manifest?.downloadUrl || downloading || downloaded} onClick={() => void downloadUpdate()}>
                <Icon name="download" />
                {downloading ? '下载中…' : downloaded ? '已下载' : '立即更新'}
              </button>
              {downloaded ? (
                <button className="pref-update-primary" onClick={() => void openDownloadedUpdate()}>
                  <Icon name="folder" />
                  打开安装包
                </button>
              ) : null}
            </div>
          </div>
        </div>
      </section>
    </>
  )
  const panes: Record<SectionKey, React.JSX.Element> = {
    general: generalPane,
    library: libraryPane,
    model: <ModelSettingsPane dialogOpen={open} />,
    shortcuts: shortcutsPane,
    about: aboutPane
  }

  return (
    <div className={`pref-backdrop${shown ? ' show' : ''}`} role="presentation">
      <section ref={dialogRef} className={`pref-dialog glass-preferences${shown ? ' show' : ''}`} role="dialog" aria-modal="true" aria-label="偏好设置">
        <header className="pref-header">
          <span className="pref-title">偏好设置</span>
          <button className="pref-close" title="关闭" aria-label="关闭" onClick={close}><Icon name="x" /></button>
        </header>
        <div className="pref-body">
          <nav className="pref-nav" aria-label="偏好设置分类">
            {SECTIONS.map((s) => (
              <button
                key={s.key}
                type="button"
                className={`pref-nav-item${section === s.key ? ' on' : ''}`}
                aria-current={section === s.key ? 'page' : undefined}
                onClick={() => setSection(s.key)}
              >
                <Icon name={s.icon} />
                {s.label}
              </button>
            ))}
          </nav>
          <div ref={contentRef} className="pref-content" role="region" aria-label="偏好设置内容">
            {SECTIONS.map((item) => (
              <div key={item.key} className="pref-pane" hidden={section !== item.key}>
                {panes[item.key]}
              </div>
            ))}
          </div>
        </div>
      </section>
      {createOpen ? (
        <div className="pref-create-backdrop" role="presentation">
          <section className="pref-create-dialog glass-preferences" role="dialog" aria-modal="true" aria-label="创建资源库">
            <header className="pref-create-header">创建资源库</header>
            <label className="pref-field">
              <span>存储路径</span>
              <span className="pref-path-picker">
                <input
                  ref={createPathRef}
                  value={libraryPath}
                  placeholder="请选择存储文件夹路径…"
                  name="library-path"
                  autoComplete="off"
                  aria-invalid={pathError ? true : undefined}
                  aria-describedby={pathError ? 'library-path-error' : undefined}
                  readOnly
                  onClick={browseLibraryPath}
                />
                <button type="button" aria-label="浏览选择存储文件夹" onClick={browseLibraryPath}>浏览…</button>
              </span>
              {pathError ? <span id="library-path-error" className="pref-field-error" role="alert">{pathError}</span> : null}
            </label>
            <footer className="pref-create-footer">
              <button type="button" className="pref-cancel" disabled={creating} onClick={() => closeCreate()}>取消</button>
              <button type="button" className="pref-save" disabled={creating} onClick={createLibrary}>{creating ? '创建中…' : '确认创建'}</button>
            </footer>
          </section>
        </div>
      ) : null}
    </div>
  )
}
