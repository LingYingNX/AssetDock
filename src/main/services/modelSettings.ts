import { safeStorage } from 'electron'
import { getDb } from './db'
import { getAppState, setAppState } from './store'
import {
  isModelProtocol,
  modelEndpoint,
  modelHttpErrorMessage,
  normalizeModelBaseUrl,
  normalizeModelList,
  MODEL_PROTOCOL_LABELS,
  normalizeTagWeight,
  TAG_WEIGHT_DEFAULT,
  type ModelListInput,
  type ModelListResult,
  type ModelProtocol,
  type ModelSettingsInput,
  type ModelSettingsSaveResult,
  type ModelSettingsView,
  type ModelTestInput,
  type ModelTestResult,
  type ResolvedModelProtocol
} from '../../shared/modelSettings'

const MODEL_SETTINGS_KEY = 'modelSettings'
const MAX_BASE_URL = 2048
const MAX_MODEL = 200
const MAX_CIPHER = 8192
const REQUEST_TIMEOUT_MS = 20_000
const DETECT_TIMEOUT_MS = 12_000

interface StoredModelSettings {
  baseUrl: string
  model: string
  protocol: ModelProtocol
  models: string[]
  tagWeight: number
  apiKeyEnc?: string
}

interface Attempt {
  ok: boolean
  message: string
  status?: number
  network?: boolean
  latencyMs?: number
}

type ModelListAttempt = ModelListResult & {
  status?: number
  network?: boolean
}

function encryptionAvailable(): boolean {
  try {
    return safeStorage.isEncryptionAvailable()
  } catch {
    return false
  }
}

function readStored(): StoredModelSettings {
  const raw = getAppState(getDb(), MODEL_SETTINGS_KEY)
  if (!raw) return { baseUrl: '', model: '', protocol: 'auto', models: [], tagWeight: TAG_WEIGHT_DEFAULT }
  try {
    const value = JSON.parse(raw) as {
      baseUrl?: unknown
      model?: unknown
      protocol?: unknown
      models?: unknown
      tagWeight?: unknown
      apiKeyEnc?: unknown
    }
    return {
      baseUrl: typeof value.baseUrl === 'string' ? normalizeModelBaseUrl(value.baseUrl.slice(0, MAX_BASE_URL)) ?? '' : '',
      model: typeof value.model === 'string' ? value.model.trim().slice(0, MAX_MODEL) : '',
      protocol: isModelProtocol(value.protocol) ? value.protocol : 'auto',
      models: normalizeModelList(value.models),
      tagWeight: normalizeTagWeight(value.tagWeight),
      apiKeyEnc: typeof value.apiKeyEnc === 'string' && value.apiKeyEnc.length <= MAX_CIPHER ? value.apiKeyEnc : undefined
    }
  } catch {
    return { baseUrl: '', model: '', protocol: 'auto', models: [], tagWeight: TAG_WEIGHT_DEFAULT }
  }
}

function writeStored(value: StoredModelSettings): void {
  setAppState(getDb(), MODEL_SETTINGS_KEY, JSON.stringify(value))
}

function encryptKey(apiKey: string): string | null {
  if (!encryptionAvailable()) return null
  try {
    return safeStorage.encryptString(apiKey).toString('base64')
  } catch {
    return null
  }
}

function decryptKey(cipher: string): string | null {
  try {
    const plain = safeStorage.decryptString(Buffer.from(cipher, 'base64')).trim()
    return plain || null
  } catch {
    return null
  }
}

function usableStoredKey(stored: StoredModelSettings): string | null {
  return stored.apiKeyEnc ? decryptKey(stored.apiKeyEnc) : null
}

function viewOf(stored: StoredModelSettings): ModelSettingsView {
  return {
    baseUrl: stored.baseUrl,
    model: stored.model,
    protocol: stored.protocol,
    models: stored.models,
    tagWeight: stored.tagWeight,
    hasApiKey: Boolean(usableStoredKey(stored)),
    encryptionAvailable: encryptionAvailable()
  }
}

export function getModelSettings(): ModelSettingsView {
  return viewOf(readStored())
}

export function getTagWeight(): number {
  return readStored().tagWeight
}

export function setTagWeight(value: unknown): ModelSettingsView {
  const next = readStored()
  next.tagWeight = normalizeTagWeight(value)
  writeStored(next)
  return viewOf(next)
}

export interface CloudInferenceConfig {
  baseUrl: string
  model: string
  protocol: ModelProtocol
  apiKey: string
}

export type CloudInferenceConfigResult =
  | { ok: true; config: CloudInferenceConfig }
  | { ok: false; error: string }

/** 反推标签等主进程 AI 调用使用;密钥只在主进程内解密,不返回渲染层。 */
export function getCloudModelConfigForInference(): CloudInferenceConfigResult {
  const stored = readStored()
  if (!stored.baseUrl || !stored.model) {
    return { ok: false, error: '请先在模型设置里配置接口地址和模型' }
  }
  const apiKey = usableStoredKey(stored)
  if (!apiKey) {
    return { ok: false, error: '请先在模型设置里填写 API 密钥' }
  }
  return {
    ok: true,
    config: {
      baseUrl: stored.baseUrl,
      model: stored.model,
      protocol: stored.protocol,
      apiKey
    }
  }
}

export function saveModelSettings(input: ModelSettingsInput): ModelSettingsSaveResult {
  const baseUrl = normalizeModelBaseUrl(input?.baseUrl)
  if (!baseUrl) return { ok: false, error: '接口地址需要是 http:// 或 https:// 开头的有效地址' }
  const model = typeof input?.model === 'string' ? input.model.trim() : ''
  if (!model) return { ok: false, error: '请填写模型名称' }
  const protocol = isModelProtocol(input?.protocol) ? input.protocol : 'auto'
  const current = readStored()
  const baseChanged = current.baseUrl !== baseUrl
  const models = input && input.models !== undefined
    ? normalizeModelList(input.models)
    : baseChanged
      ? []
      : current.models
  /* 换接口地址时不沿用旧密钥与旧模型列表：否则一次改地址就可能把原密钥发到新主机，
     或把上一个服务的模型列表挂在新地址下面。 */
  const next: StoredModelSettings = {
    baseUrl,
    model,
    protocol,
    models,
    tagWeight: normalizeTagWeight(input?.tagWeight ?? current.tagWeight),
    apiKeyEnc: baseChanged ? undefined : current.apiKeyEnc
  }
  const typedKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : ''
  const warnings: string[] = []
  if (!typedKey && baseChanged && current.apiKeyEnc) {
    warnings.push('接口地址已变更，原 API 密钥已清除，请重新填写密钥。')
  }
  if (baseChanged && current.models.length > 0 && input.models === undefined) {
    warnings.push('模型列表已清除，请重新拉取。')
  }
  if (typedKey) {
    const encrypted = encryptKey(typedKey)
    if (encrypted) next.apiKeyEnc = encrypted
    else warnings.push('当前系统不支持安全存储，API 密钥未保存；本次可继续检测，重启后需重新填写。')
  }
  writeStored(next)
  return {
    ok: true,
    settings: viewOf(next),
    warning: warnings.length > 0 ? warnings.join(' ') : undefined
  }
}

export function clearModelApiKey(): ModelSettingsSaveResult {
  const next = readStored()
  delete next.apiKeyEnc
  writeStored(next)
  return { ok: true, settings: viewOf(next) }
}

function authHeaders(protocol: ResolvedModelProtocol, apiKey: string): Record<string, string> {
  if (protocol === 'anthropic') {
    return {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01'
    }
  }
  return {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    Authorization: `Bearer ${apiKey}`
  }
}

function resolveApiKey(
  baseUrl: string,
  typed: unknown,
  stored: StoredModelSettings
): { apiKey: string } | { error: string } {
  const typedKey = typeof typed === 'string' ? typed.trim() : ''
  /* 已保存密钥只允许发往保存时的同一接口地址；换地址必须显式提供新密钥。 */
  if (!typedKey && baseUrl !== stored.baseUrl) {
    return { error: '接口地址已修改，请重新填写 API 密钥' }
  }
  const apiKey = typedKey || usableStoredKey(stored)
  if (!apiKey) {
    return { error: stored.apiKeyEnc ? '已保存的 API 密钥无法解密，请重新填写' : '请填写 API 密钥' }
  }
  return { apiKey }
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(url, { ...init, signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

function isAbort(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as { name?: unknown }).name === 'AbortError')
}

function networkFailure(error: unknown): Attempt {
  if (isAbort(error)) return { ok: false, message: '检测超时，请检查接口地址与网络', network: true }
  const message = error instanceof Error ? error.message : ''
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT/i.test(message)) {
    return { ok: false, message: '无法连接接口，请检查地址与网络', network: true }
  }
  return { ok: false, message: message ? `连接失败：${message.slice(0, 200)}` : '连接失败', network: true }
}

async function responseFailure(response: Response): Promise<Attempt> {
  const body = await response.text().catch(() => '')
  return {
    ok: false,
    message: modelHttpErrorMessage(response.status, body),
    status: response.status
  }
}

function modelIdsFromPayload(payload: unknown): string[] {
  if (!payload || typeof payload !== 'object') return []
  const record = payload as { data?: unknown; models?: unknown }
  const list = Array.isArray(record.data) ? record.data : Array.isArray(record.models) ? record.models : []
  const ids: string[] = []
  for (const item of list) {
    if (typeof item === 'string') {
      ids.push(item)
      continue
    }
    if (!item || typeof item !== 'object') continue
    const id = (item as { id?: unknown }).id
    const name = (item as { name?: unknown }).name
    if (typeof id === 'string') ids.push(id)
    else if (typeof name === 'string') ids.push(name)
  }
  return normalizeModelList(ids).sort((a, b) => a.localeCompare(b))
}

async function listModelsWithProtocol(
  baseUrl: string,
  protocol: ResolvedModelProtocol,
  apiKey: string
): Promise<ModelListAttempt> {
  const url = modelEndpoint(baseUrl, '/models')
  if (!url) return { ok: false, message: '请填写有效的接口地址' }
  try {
    const response = await fetchWithTimeout(
      url,
      { method: 'GET', headers: authHeaders(protocol, apiKey) },
      DETECT_TIMEOUT_MS
    )
    if (!response.ok) {
      const body = await response.text().catch(() => '')
      return {
        ok: false,
        message: modelHttpErrorMessage(response.status, body),
        status: response.status
      }
    }
    const payload = await response.json().catch(() => null)
    const models = modelIdsFromPayload(payload)
    if (models.length === 0) return { ok: false, message: '服务没有返回可用模型' }
    return { ok: true, models, message: `已拉取 ${models.length} 个模型` }
  } catch (error) {
    const failure = networkFailure(error)
    return { ok: false, message: failure.message, network: true }
  }
}

async function testWithProtocol(
  baseUrl: string,
  protocol: ResolvedModelProtocol,
  apiKey: string,
  model: string
): Promise<Attempt> {
  const path =
    protocol === 'anthropic' ? '/messages' : protocol === 'openai-responses' ? '/responses' : '/chat/completions'
  const url = modelEndpoint(baseUrl, path)
  if (!url) return { ok: false, message: '请填写有效的接口地址' }
  const body =
    protocol === 'anthropic'
      ? {
          model,
          max_tokens: 16,
          messages: [{ role: 'user', content: '请只回复 OK' }]
        }
      : protocol === 'openai-responses'
        ? {
            model,
            input: '请只回复 OK',
            max_output_tokens: 16
          }
        : {
            model,
            messages: [{ role: 'user', content: '请只回复 OK' }],
            stream: false
          }
  const startedAt = Date.now()
  try {
    const response = await fetchWithTimeout(
      url,
      { method: 'POST', headers: authHeaders(protocol, apiKey), body: JSON.stringify(body) },
      REQUEST_TIMEOUT_MS
    )
    if (!response.ok) return await responseFailure(response)
    const payload = await response.json().catch(() => null) as Record<string, unknown> | null
    if (!payload) return { ok: false, message: '接口已返回，但响应不是有效 JSON' }
    if (protocol === 'anthropic') {
      if (!Array.isArray(payload.content)) {
        return { ok: false, message: '接口已返回，但响应不是 Anthropic Messages 格式' }
      }
    } else if (protocol === 'openai-responses') {
      if (typeof payload.output_text !== 'string' && !Array.isArray(payload.output) && typeof payload.id !== 'string') {
        return { ok: false, message: '接口已返回，但响应不是 OpenAI Responses 格式' }
      }
    } else if (!Array.isArray(payload.choices)) {
      return { ok: false, message: '接口已返回，但响应不是 OpenAI Chat 格式' }
    }
    return { ok: true, message: '连接成功', latencyMs: Date.now() - startedAt }
  } catch (error) {
    return networkFailure(error)
  }
}

function autoFailure(failures: Attempt[]): ModelTestResult {
  const auth = failures.find((item) => item.status === 401 || item.status === 403)
  if (auth) return { ok: false, message: auth.message }
  const real = failures.find(
    (item) => item.status && item.status !== 400 && item.status !== 404 && item.status !== 405
  )
  if (real) return { ok: false, message: real.message }
  if (failures.every((item) => item.status === 400 || item.status === 404 || item.status === 405)) {
    return { ok: false, message: '自动检测失败：接口地址、协议或模型不匹配，请手动选择协议后重试' }
  }
  return { ok: false, message: failures[0]?.message ?? '自动检测失败' }
}

async function autoTest(baseUrl: string, apiKey: string, model: string): Promise<ModelTestResult> {
  const protocols: ResolvedModelProtocol[] = ['openai-responses', 'openai-chat', 'anthropic']
  const failures: Attempt[] = []
  for (const protocol of protocols) {
    const attempt = await testWithProtocol(baseUrl, protocol, apiKey, model)
    if (attempt.ok) {
      return {
        ok: true,
        message: `已检测为 ${MODEL_PROTOCOL_LABELS[protocol]}，连接成功`,
        protocol,
        latencyMs: attempt.latencyMs
      }
    }
    if (attempt.network) return { ok: false, message: attempt.message }
    failures.push(attempt)
  }
  return autoFailure(failures)
}

export async function testModelConnection(input: ModelTestInput): Promise<ModelTestResult> {
  const baseUrl = normalizeModelBaseUrl(input?.baseUrl)
  if (!baseUrl) return { ok: false, message: '请填写有效的接口地址' }
  const model = typeof input?.model === 'string' ? input.model.trim() : ''
  if (!model) return { ok: false, message: '请填写模型名称' }
  const stored = readStored()
  const key = resolveApiKey(baseUrl, input.apiKey, stored)
  if ('error' in key) return { ok: false, message: key.error }
  const protocol = isModelProtocol(input.protocol) ? input.protocol : 'auto'
  if (protocol === 'auto') return autoTest(baseUrl, key.apiKey, model)
  const attempt = await testWithProtocol(baseUrl, protocol, key.apiKey, model)
  return attempt.ok
    ? { ok: true, message: `连接成功，模型「${model}」可用`, protocol, latencyMs: attempt.latencyMs }
    : { ok: false, message: attempt.message }
}

export async function listModelSettings(input: ModelListInput): Promise<ModelListResult> {
  const baseUrl = normalizeModelBaseUrl(input?.baseUrl)
  if (!baseUrl) return { ok: false, message: '请填写有效的接口地址' }
  const stored = readStored()
  const key = resolveApiKey(baseUrl, input.apiKey, stored)
  if ('error' in key) return { ok: false, message: key.error }
  const protocol = isModelProtocol(input.protocol) ? input.protocol : 'auto'
  if (protocol !== 'auto') {
    const result = await listModelsWithProtocol(baseUrl, protocol, key.apiKey)
    return result.ok
      ? { ok: true, models: result.models, protocol, message: result.message }
      : { ok: false, message: result.message }
  }

  const openAi = await listModelsWithProtocol(baseUrl, 'openai-chat', key.apiKey)
  if (openAi.ok) {
    return {
      ok: true,
      models: openAi.models,
      message: '已拉取模型；测试模型时会自动识别 Responses 或 Chat 协议'
    }
  }
  if (openAi.network) return { ok: false, message: openAi.message }

  const anthropic = await listModelsWithProtocol(baseUrl, 'anthropic', key.apiKey)
  if (anthropic.ok) {
    return { ok: true, models: anthropic.models, protocol: 'anthropic', message: anthropic.message }
  }
  if (anthropic.network) return { ok: false, message: anthropic.message }

  const auth = [openAi, anthropic].find((item) => item.status === 401 || item.status === 403)
  if (auth) return { ok: false, message: auth.message }
  if (openAi.status === 404 || openAi.status === 405 || anthropic.status === 404 || anthropic.status === 405) {
    return { ok: false, message: '接口没有提供模型列表，请手动填写模型名称后测试' }
  }
  return { ok: false, message: openAi.message }
}
