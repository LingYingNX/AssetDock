import { readFile, stat } from 'node:fs/promises'
import {
  modelEndpoint,
  modelHttpErrorMessage,
  TAG_COUNT_MAX,
  tagCountForWeight,
  type ResolvedModelProtocol
} from '../../shared/modelSettings'
import { getCloudModelConfigForInference, getTagWeight } from './modelSettings'
import { getDefaultLocalModel } from './localModels'
import { inferLocalImageTags } from './localInference'
import { parseInferredTags, parseLocalModelTags } from './imageTagParser'

function buildTagPrompt(weight: number): string {
  const limit = tagCountForWeight(weight)
  const countRule = limit >= TAG_COUNT_MAX
    ? '输出 6 到 12 个简短标签'
    : `输出不超过 ${limit} 个简短标签，尽量给出 ${limit} 个`
  return [
    `你是素材标签助手。分析图片，${countRule}，必须使用简体中文；专有名词、角色名、作品名可以保留原文。`,
    '覆盖主体、风格、颜色、构图、氛围、用途；不要输出英文描述。',
    '只返回 JSON 字符串数组，例如 ["动漫","少女","蓝色头发","柔和光线"]，不要 Markdown，不要解释。'
  ].join('\n')
}
const TAG_SYSTEM_PROMPT = '所有标签必须使用简体中文。专有名词、角色名、作品名可以保留原文。'
const MAX_IMAGE_BYTES = 8 * 1024 * 1024
const REQUEST_TIMEOUT_MS = 90_000

export type ImageTaggingResult =
  | { ok: true; tags: string[]; model: string }
  | { ok: false; error: string }

function contentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((part) => {
    if (typeof part === 'string') return part
    if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
      return (part as { text: string }).text
    }
    return ''
  }).join('')
}

function extractModelText(payload: unknown, protocol: ResolvedModelProtocol): string {
  if (!payload || typeof payload !== 'object') return ''
  const value = payload as Record<string, unknown>
  if (protocol === 'anthropic') return contentText(value.content)
  if (protocol === 'openai-responses') {
    if (typeof value.output_text === 'string') return value.output_text
    if (!Array.isArray(value.output)) return ''
    return value.output.map((item) => {
      if (!item || typeof item !== 'object') return ''
      return contentText((item as { content?: unknown }).content)
    }).join('')
  }
  if (!Array.isArray(value.choices) || value.choices.length === 0) return ''
  const first = value.choices[0]
  if (!first || typeof first !== 'object') return ''
  const message = (first as { message?: unknown }).message
  if (!message || typeof message !== 'object') return ''
  return contentText((message as { content?: unknown }).content)
}

/** 用默认的云端或本地视觉模型从图片缩略图反推标签。 */
export async function inferImageTags(imagePath: string): Promise<ImageTaggingResult> {
  const info = await stat(imagePath).catch(() => null)
  if (!info?.isFile()) return { ok: false, error: '无法读取图片缩略图' }
  if (info.size > MAX_IMAGE_BYTES) return { ok: false, error: '图片缩略图过大，无法反推标签' }

  const tagWeight = getTagWeight()
  const tagPrompt = buildTagPrompt(tagWeight)
  const tagLimit = tagCountForWeight(tagWeight)
  const defaultModel = getDefaultLocalModel()
  if (defaultModel !== 'cloud') {
    const local = await inferLocalImageTags(imagePath, defaultModel, tagPrompt)
    if (!local.ok) return local
    const tags = parseLocalModelTags(local.text, tagLimit)
    if (tags.length === 0) return { ok: false, error: '模型没有返回可用标签' }
    return { ok: true, tags, model: local.model }
  }

  const cloud = getCloudModelConfigForInference()
  if (!cloud.ok) return cloud
  const config = cloud.config

  const imageBytes = await readFile(imagePath)
  const base64 = imageBytes.toString('base64')
  const dataUrl = `data:image/jpeg;base64,${base64}`
  const protocol: ResolvedModelProtocol = config.protocol === 'auto' ? 'openai-chat' : config.protocol
  const endpoint = modelEndpoint(
    config.baseUrl,
    protocol === 'anthropic' ? '/messages' : protocol === 'openai-responses' ? '/responses' : '/chat/completions'
  )
  if (!endpoint) return { ok: false, error: '模型接口地址无效' }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    ...(protocol === 'anthropic'
      ? { 'x-api-key': config.apiKey, 'anthropic-version': '2023-06-01' }
      : { Authorization: `Bearer ${config.apiKey}` })
  }
  const body = protocol === 'anthropic'
    ? {
        model: config.model,
        system: TAG_SYSTEM_PROMPT,
        max_tokens: 512,
        messages: [{
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: base64 } },
            { type: 'text', text: tagPrompt }
          ]
        }]
      }
    : protocol === 'openai-responses'
      ? {
          model: config.model,
          instructions: TAG_SYSTEM_PROMPT,
          input: [{
            role: 'user',
            content: [
              { type: 'input_text', text: tagPrompt },
              { type: 'input_image', image_url: dataUrl }
            ]
          }]
        }
      : {
          model: config.model,
          stream: false,
          messages: [
            { role: 'system', content: TAG_SYSTEM_PROMPT },
            {
              role: 'user',
              content: [
                { type: 'text', text: tagPrompt },
                { type: 'image_url', image_url: { url: dataUrl } }
              ]
            }
          ]
        }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal
    })
    if (!response.ok) {
      const errorBody = await response.text().catch(() => '')
      return { ok: false, error: modelHttpErrorMessage(response.status, errorBody) }
    }
    const payload = await response.json().catch(() => null)
    const text = extractModelText(payload, protocol)
    if (!text) return { ok: false, error: '模型没有返回文本' }
    const tags = parseInferredTags(text, tagLimit)
    if (tags.length === 0) return { ok: false, error: '模型没有返回可用标签' }
    return { ok: true, tags, model: config.model }
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      return { ok: false, error: '模型请求超时（90 秒）' }
    }
    const message = error instanceof Error ? error.message : ''
    if (/fetch failed|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT/i.test(message)) {
      return { ok: false, error: '无法连接模型接口，请检查网络' }
    }
    return { ok: false, error: message ? `模型请求失败：${message.slice(0, 200)}` : '模型请求失败' }
  } finally {
    clearTimeout(timer)
  }
}
