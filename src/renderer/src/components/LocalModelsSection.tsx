import { useCallback, useEffect, useState } from 'react'
import {
  LOCAL_MODEL_SOURCES,
  localModelSourceHost,
  type LocalModelId,
  type LocalModelInfo,
  type LocalModelsDefault,
  type LocalModelsView,
  type LocalModelSource
} from '../../../shared/localModels'
import type { LocalInferenceRuntimeView } from '../../../shared/localInference'
import { formatBytes } from '../data/query'
import { SettingsSelect } from './SettingsSelect'

type StatusKind = 'ok' | 'error' | 'info'

interface LocalStatus {
  kind: StatusKind
  text: string
}

const STATUS_LABELS: Record<LocalModelInfo['status'], string> = {
  missing: '未下载',
  partial: '已暂停',
  downloading: '下载中',
  installed: '已安装',
  error: '下载失败'
}

const RUNTIME_LABELS: Record<LocalInferenceRuntimeView['status'], string> = {
  missing: '未安装',
  installing: '安装中',
  installed: '已安装',
  error: '安装失败'
}

function LocalModelCard({
  model,
  source,
  busy,
  onDownload,
  onCancel
}: {
  model: LocalModelInfo
  source: LocalModelsView['source']
  busy: boolean
  onDownload: (id: LocalModelId) => void
  onCancel: (id: LocalModelId) => void
}): React.JSX.Element {
  const percent = model.sizeBytes > 0
    ? Math.min(100, Math.round((model.downloadedBytes / model.sizeBytes) * 100))
    : 0
  const speed = model.status === 'downloading' && model.speedBytesPerSecond > 0
    ? `${formatBytes(model.speedBytesPerSecond)}/s`
    : ''
  const hasProgress = model.status === 'downloading' || model.status === 'partial' ||
    (model.status === 'error' && model.downloadedBytes > 0)
  const href = `${localModelSourceHost(source)}/${model.repo}`
  const stat =
    model.status === 'installed'
      ? `已安装 · ${formatBytes(model.sizeBytes)}`
      : model.status === 'downloading'
        ? `${percent}% · ${formatBytes(model.downloadedBytes)} / ${formatBytes(model.sizeBytes)}${speed ? ` · ${speed}` : ''}`
        : model.status === 'partial'
          ? `已下载 ${formatBytes(model.downloadedBytes)} / ${formatBytes(model.sizeBytes)}`
          : model.status === 'error' && model.downloadedBytes > 0
            ? `已下载 ${formatBytes(model.downloadedBytes)} / ${formatBytes(model.sizeBytes)}`
            : formatBytes(model.sizeBytes)

  return (
    <article className={`pref-local-card ${model.status}`}>
      <div className="pref-local-head">
        <div className="pref-local-heading">
          <div className="pref-local-name">{model.name}</div>
          <div className="pref-local-desc">{model.description}</div>
        </div>
        <span className={`pref-local-badge ${model.status}`}>{STATUS_LABELS[model.status]}</span>
      </div>

      {hasProgress ? (
        <progress className="pref-local-progress" max={100} value={percent} aria-label={`${model.name} 下载进度`} />
      ) : null}

      <div className="pref-local-foot">
        <span className="pref-local-stat">{stat}</span>
        <div className="pref-local-actions">
          <a className="pref-local-link" href={href} target="_blank" rel="noreferrer">HuggingFace</a>
          {model.status === 'downloading' ? (
            <button type="button" className="pref-update-secondary" onClick={() => onCancel(model.id)}>取消</button>
          ) : model.status === 'installed' ? null : (
            <button
              type="button"
              className="pref-update-primary"
              disabled={busy}
              onClick={() => onDownload(model.id)}
            >
              {model.status === 'partial' ? '继续下载' : model.status === 'error' ? '重试' : '下载'}
            </button>
          )}
        </div>
      </div>

      {model.status === 'error' && model.error ? (
        <div className="pref-local-error" role="alert">{model.error}</div>
      ) : null}
    </article>
  )
}

export function LocalModelsSection({ dialogOpen = true }: { dialogOpen?: boolean }): React.JSX.Element {
  const [view, setView] = useState<LocalModelsView | null>(null)
  const [loadError, setLoadError] = useState('')
  const [status, setStatus] = useState<LocalStatus | null>(null)
  const [changing, setChanging] = useState(false)
  const [runtime, setRuntime] = useState<LocalInferenceRuntimeView | null>(null)
  const [runtimeBusy, setRuntimeBusy] = useState(false)
  const [runtimeProgress, setRuntimeProgress] = useState<{ message: string; percent?: number } | null>(null)

  const refresh = useCallback(async (): Promise<LocalModelsView | null> => {
    try {
      const next = await window.windowApi.localModels.get()
      setView(next)
      setLoadError('')
      return next
    } catch {
      setLoadError('读取本地模型状态失败')
      return null
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const refreshRuntime = useCallback(async (): Promise<void> => {
    try {
      setRuntime(await window.windowApi.localInference.get())
    } catch {
      setRuntime(null)
    }
  }, [])

  useEffect(() => {
    void refreshRuntime()
  }, [refreshRuntime])

  useEffect(() => {
    return window.windowApi.on('localInference:progress', (progress) => {
      setRuntimeProgress({ message: progress.message, percent: progress.percent })
      if (progress.phase === 'done' || progress.phase === 'error') void refreshRuntime()
    })
  }, [refreshRuntime])

  useEffect(() => {
    return window.windowApi.on('localModels:progress', (progress) => {
      setView((current) => {
        if (!current) return current
        return {
          ...current,
          models: current.models.map((model) => model.id === progress.id
            ? {
                ...model,
                status: progress.status,
                downloadedBytes: progress.downloadedBytes,
                sizeBytes: progress.totalBytes,
                speedBytesPerSecond: progress.speedBytesPerSecond,
                error: progress.error
              }
            : model)
        }
      })
      if (progress.status === 'installed' || progress.status === 'error' || progress.status === 'partial') {
        void refresh()
      }
    })
  }, [refresh])

  const busy = view?.models.some((model) => model.status === 'downloading') ?? false
  const disabled = busy || changing

  const changeDefault = async (value: LocalModelsDefault): Promise<void> => {
    setChanging(true)
    try {
      const result = await window.windowApi.localModels.setDefault(value)
      if (!result.ok) {
        setStatus({ kind: 'error', text: result.error })
        return
      }
      setView(result.view)
      setStatus({ kind: 'ok', text: '默认反推模型已更新' })
    } catch {
      setStatus({ kind: 'error', text: '保存默认模型失败' })
    } finally {
      setChanging(false)
    }
  }

  const changeSource = async (value: LocalModelSource): Promise<void> => {
    setChanging(true)
    try {
      const result = await window.windowApi.localModels.setSource(value)
      if (!result.ok) {
        setStatus({ kind: 'error', text: result.error })
        return
      }
      setView(result.view)
      setStatus({ kind: 'ok', text: value === 'hf-mirror' ? '下载源已切换为 hf-mirror 镜像' : '下载源已切换为 HuggingFace 官方' })
    } catch {
      setStatus({ kind: 'error', text: '切换下载源失败' })
    } finally {
      setChanging(false)
    }
  }

  const pickDir = async (): Promise<void> => {
    setChanging(true)
    try {
      const result = await window.windowApi.localModels.pickDir()
      if (!result.ok) {
        setStatus({ kind: 'error', text: result.error })
        return
      }
      if (result.canceled) return
      setView(result.view)
      void refreshRuntime()
      setStatus({ kind: 'info', text: '模型存储目录已更新' })
    } catch {
      setStatus({ kind: 'error', text: '选择模型目录失败' })
    } finally {
      setChanging(false)
    }
  }

  const openDir = async (): Promise<void> => {
    const result = await window.windowApi.localModels.openDir()
    if (!result.ok) setStatus({ kind: 'error', text: result.error })
  }

  const installRuntime = async (): Promise<void> => {
    setRuntimeBusy(true)
    setRuntimeProgress(null)
    setStatus(null)
    try {
      const result = await window.windowApi.localInference.install()
      if (!result.ok) {
        setStatus({ kind: 'error', text: result.error })
        return
      }
      setRuntime(result.view)
      setStatus({ kind: 'ok', text: result.view.cuda ? 'CUDA 本地推理运行时已安装' : '本地推理运行时已安装（CPU 模式）' })
    } catch {
      setStatus({ kind: 'error', text: '安装本地推理运行时失败' })
    } finally {
      setRuntimeBusy(false)
      void refreshRuntime()
    }
  }

  const cancelRuntime = async (): Promise<void> => {
    try {
      const result = await window.windowApi.localInference.cancel()
      if (!result.ok && result.error) setStatus({ kind: 'error', text: result.error })
    } catch {
      setStatus({ kind: 'error', text: '取消安装失败' })
    }
    void refreshRuntime()
  }

  const openRuntimeDir = async (): Promise<void> => {
    const result = await window.windowApi.localInference.openDir()
    if (!result.ok && result.error) setStatus({ kind: 'error', text: result.error })
  }

  const download = async (id: LocalModelId): Promise<void> => {
    setStatus(null)
    try {
      const result = await window.windowApi.localModels.download(id)
      if (!result.ok) {
        setStatus({ kind: 'error', text: result.error })
        return
      }
      setStatus(null)
    } catch {
      setStatus({ kind: 'error', text: '启动下载失败' })
    }
  }

  const cancel = async (id: LocalModelId): Promise<void> => {
    try {
      const result = await window.windowApi.localModels.cancel(id)
      if (!result.ok) {
        setStatus({ kind: 'error', text: result.error })
        return
      }
      setStatus({ kind: 'info', text: '已取消下载' })
    } catch {
      setStatus({ kind: 'error', text: '取消下载失败' })
    }
  }

  const runtimeStatus = runtimeBusy ? 'installing' : runtime?.status ?? 'missing'
  const runtimeInstalling = runtimeStatus === 'installing'

  return (
    <section className="pref-section pref-local-section" aria-label="本地模型">
      <article className={`pref-local-card ${runtimeStatus} pref-local-runtime`}>
        <div className="pref-local-head">
          <div className="pref-local-heading">
            <div className="pref-local-name">本地推理运行时（CUDA）</div>
            <div className="pref-local-desc">下载 PyTorch CUDA 与 transformers 后，已下载的本地模型才能反推标签。需要 Python 3.10–3.12。</div>
          </div>
          <span className={`pref-local-badge ${runtimeStatus}`}>{RUNTIME_LABELS[runtimeStatus]}</span>
        </div>
        {runtimeInstalling ? (
          <progress
            className="pref-local-progress"
            max={100}
            value={runtimeProgress?.percent ?? undefined}
            aria-label="本地推理运行时安装进度"
          />
        ) : null}
        <div className="pref-local-foot">
          <span className="pref-local-stat">
            {runtimeStatus === 'installed' && runtime
              ? `已安装 · ${runtime.cuda ? 'CUDA 可用' : 'CPU 模式'} · ${formatBytes(runtime.sizeBytes)}`
              : runtimeInstalling
                ? runtimeProgress?.message ?? '正在安装…'
                : '约 5GB · 安装到模型目录'}
          </span>
          <div className="pref-local-actions">
            {runtimeInstalling ? (
              <button type="button" className="pref-update-secondary" onClick={() => void cancelRuntime()}>取消</button>
            ) : runtimeStatus === 'installed' ? (
              <button type="button" className="pref-update-secondary" onClick={() => void openRuntimeDir()}>打开目录</button>
            ) : (
              <button type="button" className="pref-update-primary" onClick={() => void installRuntime()}>
                {runtimeStatus === 'error' ? '重新安装' : '下载推理依赖'}
              </button>
            )}
          </div>
        </div>
        {runtimeStatus === 'error' && runtime?.message ? (
          <div className="pref-local-error" role="alert">{runtime.message}</div>
        ) : null}
        {runtimeStatus === 'installed' && runtime && !runtime.cuda ? (
          <div className="pref-local-error" role="alert">CUDA 不可用，将使用 CPU，推理会明显变慢。</div>
        ) : null}
      </article>

      {view ? (
        <>
          <div className="pref-local-field">
            <div className="pref-local-field-head">
              <span id="local-default-label">默认反推模型</span>
              <div className="pref-local-head-controls">
                <button
                  type="button"
                  className="pref-link"
                  title="更改模型存储目录"
                  disabled={disabled}
                  onClick={() => void pickDir()}
                >
                  更改
                </button>
                <button
                  type="button"
                  className="pref-link"
                  title="打开模型存储目录"
                  disabled={changing}
                  onClick={() => void openDir()}
                >
                  打开
                </button>
              </div>
            </div>
            <SettingsSelect
              id="local-default-model"
              value={view.defaultModel}
              options={[
                { value: 'cloud', label: '云端 API（使用上方配置）' },
                ...view.models.map((model) => ({
                  value: model.id,
                  label: `${model.name}${model.status === 'installed' ? '' : '（未安装）'}`,
                  disabled: model.status !== 'installed' && view.defaultModel !== model.id
                }))
              ]}
              disabled={disabled}
              ariaLabelledBy="local-default-label"
              dialogOpen={dialogOpen}
              onChange={(value) => void changeDefault(value as LocalModelsDefault)}
            />
          </div>

          <div className="pref-local-field">
            <div className="pref-local-field-head">
              <span id="local-source-label">下载源</span>
            </div>
            <span className="pref-local-source">
              <SettingsSelect
                id="local-source"
                compact
                value={view.source}
                options={LOCAL_MODEL_SOURCES.map((source) => ({ value: source.value, label: source.label }))}
                disabled={disabled}
                ariaLabelledBy="local-source-label"
                dialogOpen={dialogOpen}
                onChange={(value) => void changeSource(value as LocalModelSource)}
              />
            </span>
          </div>

          <div className="pref-model-status-slot">
            {status ? (
              <div
                className={`pref-model-status${status.kind === 'error' ? ' is-error' : status.kind === 'ok' ? ' is-ok' : ''}`}
                role="status"
                aria-live="polite"
              >
                {status.text}
              </div>
            ) : null}
          </div>

          <div className="pref-local-list">
            {view.models.map((model) => (
              <LocalModelCard
                key={model.id}
                model={model}
                source={view.source}
                busy={busy}
                onDownload={(id) => void download(id)}
                onCancel={(id) => void cancel(id)}
              />
            ))}
          </div>
        </>
      ) : loadError ? (
        <div className="pref-local-empty">
          <span>{loadError}</span>
          <button type="button" className="pref-update-secondary" onClick={() => void refresh()}>重试</button>
        </div>
      ) : (
        <div className="pref-local-empty">正在读取本地模型状态…</div>
      )}
    </section>
  )
}
