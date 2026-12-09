export type ModelProtocol = 'auto' | 'openai-chat' | 'openai-responses' | 'anthropic'
export type ResolvedModelProtocol = Exclude<ModelProtocol, 'auto'>

export const TAG_WEIGHT_MIN = 1
export const TAG_WEIGHT_MAX = 3
export const TAG_WEIGHT_STEP = 0.1
export const TAG_WEIGHT_DEFAULT = 1
export const TAG_COUNT_MAX = 12
export const TAG_COUNT_MIN = 3

/** 反推权重:1 保留原上限,越高标签越少。 */
export function normalizeTagWeight(value: unknown): number {
  const raw = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(raw)) return TAG_WEIGHT_DEFAULT
  return Math.min(TAG_WEIGHT_MAX, Math.max(TAG_WEIGHT_MIN, Math.round(raw * 10) / 10))
}

export function tagCountForWeight(value: unknown): number {
  const weight = normalizeTagWeight(value)
  if (weight <= TAG_WEIGHT_MIN) return TAG_COUNT_MAX
  return Math.max(TAG_COUNT_MIN, Math.round(TAG_COUNT_MAX / weight))
}

export const MODEL_PROTOCOL_LABELS: Record<ModelProtocol, string> = {
  auto: '自动检测',
  'openai-responses': 'OpenAI Responses',
  'openai-chat': 'OpenAI Chat Completions',
  anthropic: 'Anthropic Messages'
}

export const MODEL_PROTOCOL_OPTIONS: { value: ModelProtocol; label: string }[] = (
  Object.keys(MODEL_PROTOCOL_LABELS) as ModelProtocol[]
).map((value) => ({ value, label: MODEL_PROTOCOL_LABELS[value] }))

export function isModelProtocol(value: unknown): value is ModelProtocol {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(MODEL_PROTOCOL_LABELS, value)
}

export function isResolvedModelProtocol(value: unknown): value is ResolvedModelProtocol {
  return value === 'openai-chat' || value === 'openai-responses' || value === 'anthropic'
}

export interface ModelSettingsView {
  baseUrl: string
  model: string
  protocol: ModelProtocol
  models: string[]
  tagWeight: number
  hasApiKey: boolean
  encryptionAvailable: boolean
}

export interface ModelSettingsInput {
  baseUrl: string
  model: string
  protocol: ModelProtocol
  models?: string[]
  tagWeight?: number
  apiKey?: string
}

export type ModelSettingsSaveResult =
  | { ok: true; settings: ModelSettingsView; warning?: string }
  | { ok: false; error: string }

export interface ModelTestInput {
  baseUrl: string
  model: string
  protocol: ModelProtocol
  apiKey?: string
}

export interface ModelTestResult {
  ok: boolean
  message: string
  protocol?: ResolvedModelProtocol
  latencyMs?: number
}

export interface ModelListInput {
  baseUrl: string
  protocol: ModelProtocol
  apiKey?: string
}

export type ModelListResult =
  | { ok: true; models: string[]; protocol?: ResolvedModelProtocol; message?: string }
  | { ok: false; message: string }

export function normalizeModelList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const value = item.trim()
    if (!value || value.length > 200 || seen.has(value)) continue
    seen.add(value)
    out.push(value)
    if (out.length >= 500) break
  }
  return out
}

/**
 * 只接受不带查询与锚点的 http(s) 基址；统一去掉末尾斜杠，
 * 后续按 OpenAI 兼容路径拼 /models 或 /chat/completions。
 */
export function normalizeModelBaseUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const value = raw.trim()
  if (!value) return null
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  if (!url.hostname || url.username || url.password || url.search || url.hash) return null
  url.pathname = url.pathname.replace(/\/+$/, '')
  return url.toString().replace(/\/$/, '')
}

export function modelEndpoint(
  baseUrl: unknown,
  path: '/models' | '/chat/completions' | '/responses' | '/messages'
): string | null {
  const base = normalizeModelBaseUrl(baseUrl)
  return base ? `${base}${path}` : null
}

/** 把 OpenAI 兼容接口的错误体压成一行可读文案，供设置页直接显示。 */
export function modelHttpErrorMessage(status: number, body: string): string {
  const head =
    status === 401 || status === 403
      ? '鉴权失败'
      : status === 404
        ? '接口地址或模型不存在'
        : status === 429
          ? '请求过于频繁'
          : '连接失败'
  const text = body.trim()
  let detail = ''
  try {
    const parsed = JSON.parse(text) as { error?: unknown; message?: unknown }
    const error = parsed.error
    if (typeof error === 'string') detail = error
    else if (error && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string') {
      detail = (error as { message: string }).message
    } else if (typeof parsed.message === 'string') {
      detail = parsed.message
    }
  } catch {
    detail = text
  }
  detail = detail.trim().slice(0, 300)
  return detail ? `${head}（HTTP ${status}）：${detail}` : `${head}（HTTP ${status}）`
}
