import { useEffect, useRef, useState } from 'react'
import {
  MODEL_PROTOCOL_LABELS,
  MODEL_PROTOCOL_OPTIONS,
  normalizeModelBaseUrl,
  normalizeModelList,
  normalizeTagWeight,
  TAG_WEIGHT_DEFAULT,
  TAG_WEIGHT_MAX,
  TAG_WEIGHT_MIN,
  TAG_WEIGHT_STEP,
  tagCountForWeight,
  type ModelProtocol,
  type ModelSettingsView
} from '../../../shared/modelSettings'
import { Icon } from './Icons'
import { ModelCombobox } from './ModelCombobox'
import { LocalModelsSection } from './LocalModelsSection'
import { SettingsSelect } from './SettingsSelect'

const EMPTY_SETTINGS: ModelSettingsView = {
  baseUrl: '',
  model: '',
  protocol: 'auto',
  models: [],
  tagWeight: TAG_WEIGHT_DEFAULT,
  hasApiKey: false,
  encryptionAvailable: true
}

type StatusKind = 'ok' | 'error' | 'info'

interface PaneStatus {
  kind: StatusKind
  text: string
}

interface SaveOptions {
  includeKey?: boolean
  clearKey?: boolean
  silent?: boolean
}

function sameModels(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((model, index) => model === b[index])
}

function formatLatency(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${Math.round(ms)} ms`
}

interface ModelSettingsPaneProps {
  dialogOpen?: boolean
}

export function ModelSettingsPane({ dialogOpen = true }: ModelSettingsPaneProps): React.JSX.Element {
  const [settings, setSettings] = useState<ModelSettingsView>(EMPTY_SETTINGS)
  const [baseUrl, setBaseUrl] = useState('')
  const [model, setModel] = useState('')
  const [protocol, setProtocol] = useState<ModelProtocol>('auto')
  const [models, setModels] = useState<string[]>([])
  const [tagWeight, setTagWeight] = useState(TAG_WEIGHT_DEFAULT)
  const [apiKey, setApiKey] = useState('')
  const [showKey, setShowKey] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [pulling, setPulling] = useState(false)
  const [baseUrlError, setBaseUrlError] = useState('')
  const [status, setStatus] = useState<PaneStatus | null>(null)
  const baseUrlRef = useRef<HTMLInputElement>(null)
  const modelRef = useRef<HTMLInputElement>(null)
  const keyRef = useRef<HTMLInputElement>(null)
  const lastSaveSignature = useRef('')
  const closedRef = useRef(false)

  useEffect(() => {
    let cancelled = false
    void window.windowApi.modelSettings.get().then((value) => {
      if (cancelled) return
      setSettings(value)
      setBaseUrl(value.baseUrl)
      setModel(value.model)
      setProtocol(value.protocol)
      setModels(value.models)
      setTagWeight(value.tagWeight)
      setLoaded(true)
    }).catch(() => {
      if (cancelled) return
      setLoaded(true)
      setStatus({ kind: 'error', text: '读取模型设置失败，请重试' })
    })
    return () => {
      cancelled = true
    }
  }, [])

  const modelsSaved =
    normalizeModelBaseUrl(baseUrl) === settings.baseUrl &&
    sameModels(models, settings.models)
  const modelsLabel =
    models.length === 0
      ? '尚未拉取模型'
      : modelsSaved
        ? `已保存 ${models.length} 个模型`
        : `已拉取 ${models.length} 个模型（未保存）`
  const blocking = testing || pulling
  const touch = (): void => {
    if (!blocking) setStatus(null)
  }

  const validateBaseUrl = (): string | null => {
    const normalized = normalizeModelBaseUrl(baseUrl)
    if (!normalized) {
      setBaseUrlError('请输入 http:// 或 https:// 开头的有效地址')
      return null
    }
    setBaseUrlError('')
    return normalized
  }

  const save = async (options: SaveOptions = {}): Promise<boolean> => {
    if (saving || testing || pulling || !loaded) return false
    const normalized = validateBaseUrl()
    if (!normalized) {
      baseUrlRef.current?.focus()
      setStatus({ kind: 'error', text: '请检查接口地址' })
      return false
    }
    const modelName = model.trim()
    if (!modelName) {
      modelRef.current?.focus()
      setStatus({ kind: 'error', text: '请填写模型名称' })
      return false
    }

    setSaving(true)
    try {
      const typedKey = options.includeKey ? apiKey.trim() : ''
      const result = await window.windowApi.modelSettings.save({
        baseUrl: normalized,
        model: modelName,
        protocol,
        models,
        apiKey: typedKey || undefined
      })
      if (!result.ok) {
        setStatus({ kind: 'error', text: result.error })
        return false
      }
      setSettings(result.settings)
      setBaseUrl(result.settings.baseUrl)
      setModel(result.settings.model)
      setProtocol(result.settings.protocol)
      setModels(result.settings.models)
      if (typedKey && options.clearKey !== false && result.settings.encryptionAvailable) {
        setApiKey('')
        setShowKey(false)
      }
      if (result.warning) {
        setStatus({ kind: 'info', text: result.warning })
      } else if (!options.silent) {
        setStatus({ kind: 'ok', text: '设置已保存' })
      }
      return true
    } catch {
      setStatus({ kind: 'error', text: '保存失败，请重试' })
      return false
    } finally {
      setSaving(false)
    }
  }

  const test = async (): Promise<void> => {
    if (testing || pulling || !loaded) return
    const normalized = validateBaseUrl()
    if (!normalized) {
      baseUrlRef.current?.focus()
      setStatus({ kind: 'error', text: '请检查接口地址' })
      return
    }
    const modelName = model.trim()
    if (!modelName) {
      modelRef.current?.focus()
      setStatus({ kind: 'error', text: '请填写模型名称' })
      return
    }

    setTesting(true)
    setStatus({ kind: 'info', text: protocol === 'auto' ? '正在自动检测协议与模型…' : '正在检测模型可用性…' })
    try {
      const result = await window.windowApi.modelSettings.test({
        baseUrl: normalized,
        model: modelName,
        protocol,
        apiKey: apiKey.trim() || undefined
      })
      if (result.ok) {
        if (result.protocol && protocol === 'auto') setProtocol(result.protocol)
        const latency = result.latencyMs != null ? ` · 延迟 ${formatLatency(result.latencyMs)}` : ''
        setStatus({
          kind: 'ok',
          text: `${result.message}${latency}`
        })
      } else {
        if (/API 密钥/.test(result.message)) keyRef.current?.focus()
        setStatus({ kind: 'error', text: result.message })
      }
    } catch {
      setStatus({ kind: 'error', text: '检测失败，请重试' })
    } finally {
      setTesting(false)
    }
  }

  const pull = async (): Promise<void> => {
    if (pulling || testing || !loaded) return
    const normalized = validateBaseUrl()
    if (!normalized) {
      baseUrlRef.current?.focus()
      setStatus({ kind: 'error', text: '请检查接口地址' })
      return
    }
    setPulling(true)
    setStatus({ kind: 'info', text: protocol === 'auto' ? '正在识别协议并拉取模型…' : '正在拉取模型…' })
    try {
      const result = await window.windowApi.modelSettings.listModels({
        baseUrl: normalized,
        protocol,
        apiKey: apiKey.trim() || undefined
      })
      if (!result.ok) {
        if (/API 密钥/.test(result.message)) keyRef.current?.focus()
        setStatus({ kind: 'error', text: result.message })
        return
      }
      const list = normalizeModelList(result.models)
      setModels(list)
      if (result.protocol) setProtocol(result.protocol)
      if (!model.trim() && list.length > 0) setModel(list[0])
      setStatus({
        kind: 'ok',
        text: result.protocol
          ? `已拉取 ${list.length} 个模型（协议：${MODEL_PROTOCOL_LABELS[result.protocol]}）`
          : `已拉取 ${list.length} 个模型；测试模型时会自动识别协议`
      })
    } catch {
      setStatus({ kind: 'error', text: '拉取模型失败，请重试' })
    } finally {
      setPulling(false)
    }
  }

  const clearKey = async (): Promise<void> => {
    try {
      const result = await window.windowApi.modelSettings.clearKey()
      if (!result.ok) {
        setStatus({ kind: 'error', text: result.error })
        return
      }
      setSettings(result.settings)
      setApiKey('')
      setShowKey(false)
      setStatus({ kind: 'info', text: '已清除 API 密钥' })
    } catch {
      setStatus({ kind: 'error', text: '清除密钥失败，请重试' })
    }
  }

  /* 云端配置自动保存:改动停顿 500ms 后写入,测试/拉取进行中先让位。
     同一份配置失败后不无限重试,等用户下一次改动或手动回车再试。 */
  useEffect(() => {
    if (!loaded || testing || pulling || saving) return
    const normalized = normalizeModelBaseUrl(baseUrl)
    const modelName = model.trim()
    if (!normalized || !modelName) return
    const configDirty =
      normalized !== settings.baseUrl ||
      modelName !== settings.model ||
      protocol !== settings.protocol ||
      !modelsSaved
    if (!configDirty) return
    const signature = `${normalized}\n${modelName}\n${protocol}\n${models.join('\n')}`
    if (lastSaveSignature.current === signature) return
    const timer = window.setTimeout(() => {
      lastSaveSignature.current = signature
      void save({ silent: true })
    }, 500)
    return () => window.clearTimeout(timer)
  }, [loaded, testing, pulling, saving, baseUrl, model, protocol, models, modelsSaved, settings])

  /* 反推权重独立保存:本地模型模式没有云端地址/模型名称,不能走整份配置保存。 */
  useEffect(() => {
    if (!loaded || tagWeight === settings.tagWeight) return
    const timer = window.setTimeout(() => {
      void window.windowApi.modelSettings.setTagWeight(tagWeight).then((next) => {
        setSettings(next)
        setTagWeight(next.tagWeight)
      }).catch(() => {
        setStatus({ kind: 'error', text: '保存反推权重失败' })
      })
    }, 350)
    return () => window.clearTimeout(timer)
  }, [loaded, tagWeight, settings.tagWeight])

  /* 关闭偏好面板时补一次保存:API 密钥只在失焦/关闭时写入,避免边输入边覆盖。 */
  useEffect(() => {
    if (dialogOpen) {
      closedRef.current = false
      return
    }
    if (closedRef.current) return
    closedRef.current = true
    const timer = window.setTimeout(() => {
      if (tagWeight !== settings.tagWeight) {
        void window.windowApi.modelSettings.setTagWeight(tagWeight).then(setSettings).catch(() => {})
      }
      if (loaded) void save({ includeKey: true, silent: true })
    }, 120)
    return () => window.clearTimeout(timer)
  }, [dialogOpen, loaded, tagWeight, settings.tagWeight])

  return (
    <>
    <section className="pref-section pref-model-section">
      <h2>模型设置</h2>
      <form
        className="pref-model-form"
        onSubmit={(event) => {
          event.preventDefault()
          void save({ includeKey: true, clearKey: true })
        }}
      >
        <div className="pref-field">
          <span id="model-protocol-label">API 协议</span>
          <SettingsSelect
            id="model-protocol"
            value={protocol}
            options={MODEL_PROTOCOL_OPTIONS}
            disabled={!loaded || blocking}
            ariaLabelledBy="model-protocol-label"
            dialogOpen={dialogOpen}
            onChange={(value) => {
              touch()
              setProtocol(value as ModelProtocol)
            }}
          />
        </div>

        <div className="pref-field">
          <label htmlFor="model-base-url">接口地址</label>
          <input
            ref={baseUrlRef}
            id="model-base-url"
            value={baseUrl}
            placeholder="https://api.openai.com/v1"
            name="model-base-url"
            autoComplete="off"
            spellCheck={false}
            disabled={!loaded || blocking}
            aria-invalid={baseUrlError ? true : undefined}
            aria-describedby={baseUrlError ? 'model-base-url-error' : undefined}
            onChange={(event) => {
              const value = event.target.value
              const normalized = normalizeModelBaseUrl(value)
              touch()
              setBaseUrl(value)
              if (normalized !== settings.baseUrl) {
                setApiKey('')
                setShowKey(false)
              }
              setModels(normalized === settings.baseUrl ? settings.models : [])
              if (baseUrlError) setBaseUrlError('')
            }}
            onBlur={() => {
              if (baseUrl.trim()) validateBaseUrl()
            }}
          />
          {baseUrlError ? (
            <span id="model-base-url-error" className="pref-field-error" role="alert">{baseUrlError}</span>
          ) : null}
        </div>

        <div className="pref-field">
          <label htmlFor="model-api-key">API 密钥</label>
          <span className="pref-path-picker">
            <input
              ref={keyRef}
              id="model-api-key"
              type={showKey ? 'text' : 'password'}
              value={apiKey}
              placeholder={settings.hasApiKey ? '已保存，留空保持不变' : '输入 API 密钥'}
              name="model-api-key"
              autoComplete="new-password"
              spellCheck={false}
              disabled={!loaded || blocking}
              onChange={(event) => {
                touch()
                setApiKey(event.target.value)
              }}
              onBlur={() => {
                if (!apiKey.trim() || !loaded) return
                if (!normalizeModelBaseUrl(baseUrl) || !model.trim()) return
                void save({ includeKey: true, clearKey: true, silent: true })
              }}
            />
            <button
              type="button"
              aria-label={showKey ? '隐藏 API 密钥' : '显示 API 密钥'}
              aria-pressed={showKey}
              disabled={!apiKey}
              onClick={() => setShowKey((value) => !value)}
            >
              {showKey ? '隐藏' : '显示'}
            </button>
          </span>
          <span className="pref-model-key-line">
            <span className="pref-model-hint">
              {settings.hasApiKey
                ? '已保存；密钥加密存储，只会发送到此接口。'
                : '密钥经系统安全存储加密后保存在本机。'}
            </span>
            {settings.hasApiKey ? (
              <button type="button" className="pref-link danger" disabled={blocking} onClick={() => void clearKey()}>清除密钥</button>
            ) : null}
          </span>
        </div>

        <div className="pref-field">
          <label htmlFor="model-name">模型</label>
          <div className="pref-model-picker-row">
            <ModelCombobox
              id="model-name"
              value={model}
              models={models}
              disabled={!loaded || blocking}
              dialogOpen={dialogOpen}
              inputRef={modelRef}
              onChange={(value) => {
                touch()
                setModel(value)
              }}
            />
            <button
              type="button"
              className="pref-model-refresh"
              title="拉取模型"
              aria-label="拉取模型"
              disabled={testing || pulling || !loaded}
              onClick={() => void pull()}
            >
              <Icon name="sync" className={pulling ? 'spin' : undefined} />
            </button>
          </div>
          <span className="pref-model-meta">{modelsLabel}{models.length > 0 ? ' · 输入可筛选' : ''}</span>
        </div>

        <div className="pref-field pref-weight-field">
          <div className="pref-weight-head">
            <label htmlFor="model-tag-weight">反推权重</label>
            <span className="pref-weight-value">{tagWeight.toFixed(1)}</span>
          </div>
          <input
            id="model-tag-weight"
            type="range"
            min={TAG_WEIGHT_MIN}
            max={TAG_WEIGHT_MAX}
            step={TAG_WEIGHT_STEP}
            value={tagWeight}
            disabled={!loaded || blocking || saving}
            aria-describedby="model-tag-weight-hint"
            onChange={(event) => {
              touch()
              setTagWeight(normalizeTagWeight(event.target.value))
            }}
          />
          <span id="model-tag-weight-hint" className="pref-model-hint">
            权重越高，反推标签越少；当前最多 {tagCountForWeight(tagWeight)} 个。
          </span>
        </div>

        {!settings.encryptionAvailable ? (
          <p className="pref-model-warning">当前系统不支持安全存储，API 密钥无法保存到本机。</p>
        ) : null}

        <div className="pref-model-result-row">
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
          <div className="pref-model-actions">
            <button type="button" className="pref-update-secondary" disabled={testing || pulling || !loaded} onClick={() => void test()}>
              <Icon name="spark" />
              {testing ? '检测中…' : '检测连接'}
            </button>
          </div>
        </div>
      </form>
    </section>
    <LocalModelsSection dialogOpen={dialogOpen} />
    </>
  )
}
