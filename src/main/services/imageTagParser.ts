import { TAG_COUNT_MAX } from '../../shared/modelSettings'

const DEFAULT_TAG_LIMIT = TAG_COUNT_MAX
const MAX_TAG_LENGTH = 30

const CAPTION_STOP_WORDS = new Set(
  `a an the and or but with without of in on at to for from by as is are was were be been being
   it its this that these those there their they he she his her him has have had do does did not no
   into over under around between each other such can could would should may might will just also
   more most very much some any all one two three four five six seven eight nine ten across against
   along among before after during through up down out off than then so if while both few many own
   same only about above below image featuring featured depicts depicted showcase showcasing appears
   overall effect focus focused creating creates includes including different various specific
   color colors colored scheme schemes contrasting adult age build
   centered arranged divided prominent thus therefore which where when who whom whose what how
   shown appear seems likely primary mainly`.split(/\s+/).filter(Boolean)
)

function cleanTag(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value
    .replace(/^\s*(?:[-*•·]|\d+[.)、])\s*/u, '')
    .replace(/^[\s"'`#]+/u, '')
    .replace(/[\s"'`。，,、;；]+$/u, '')
    .trim()
    .slice(0, MAX_TAG_LENGTH)
}

function tagLimit(value: number | undefined): number {
  if (!Number.isFinite(value)) return DEFAULT_TAG_LIMIT
  return Math.max(1, Math.min(DEFAULT_TAG_LIMIT, Math.floor(value as number)))
}

export function parseInferredTags(text: string, limit = DEFAULT_TAG_LIMIT): string[] {
  if (!text.trim()) return []
  const maxTags = tagLimit(limit)
  const trimmed = text.trim()
  const candidates: unknown[] = []
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```$/i, '')
    .trim()

  const pushParsed = (parsed: unknown): void => {
    if (Array.isArray(parsed)) {
      candidates.push(...parsed)
      return
    }
    if (!parsed || typeof parsed !== 'object') return
    const tags = (parsed as { tags?: unknown }).tags
    if (Array.isArray(tags)) candidates.push(...tags)
    else if (typeof tags === 'string') candidates.push(...tags.split(/[,，、\n;；]+/))
  }

  try {
    const parsed = JSON.parse(unfenced) as unknown
    if (typeof parsed === 'string') candidates.push(...parsed.split(/[,，、\n;；]+/))
    else pushParsed(parsed)
  } catch {
    const start = unfenced.indexOf('[')
    const end = unfenced.lastIndexOf(']')
    let sawArray = false
    if (start >= 0 && end > start) {
      try {
        pushParsed(JSON.parse(unfenced.slice(start, end + 1)) as unknown)
        sawArray = true
      } catch {
        /* fall through to separator split */
      }
    }
    /* 已经解析出 JSON 数组时不要按分隔符再切:空数组或全空项代表「没有标签」,
       否则会把 "结果如下：[]" 整段文字当成标签加进去。 */
    if (!sawArray && candidates.length === 0) {
      candidates.push(...unfenced.split(/[,，、\n;；]+/))
    }
  }

  const tags: string[] = []
  const seen = new Set<string>()
  for (const candidate of candidates) {
    const tag = cleanTag(candidate)
    if (!tag) continue
    const key = tag.toLocaleLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    tags.push(tag)
    if (tags.length >= maxTags) break
  }
  return tags
}

/**
 * SmolVLM 这类描述模型会稳定输出 <DESCRIPTION> 长句而不是标签。
 * 从描述里抽高频单词和相邻双词短语,避免把整段句子按 30 字硬截成标签。
 */
export function parseCaptionTags(text: string, limit = DEFAULT_TAG_LIMIT): string[] {
  const maxTags = tagLimit(limit)
  const cleaned = text
    .replace(/<\/?(?:DESCRIPTION|DETAILS)>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[^A-Za-z0-9\s-]/g, ' ')
    .toLowerCase()
  const tokens = cleaned
    .split(/\s+/)
    .map((word) => word.replace(/^-+|-+$/g, ''))
    .filter((word) => word.length >= 3 && !CAPTION_STOP_WORDS.has(word) && !/^\d+$/.test(word))
  if (tokens.length === 0) return []

  const counts = new Map<string, number>()
  const firstAt = new Map<string, number>()
  tokens.forEach((word, index) => {
    counts.set(word, (counts.get(word) ?? 0) + 1)
    if (!firstAt.has(word)) firstAt.set(word, index)
  })

  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || (firstAt.get(a[0]) ?? 0) - (firstAt.get(b[0]) ?? 0))
    .slice(0, maxTags)
    .map(([word]) => word.slice(0, MAX_TAG_LENGTH))
}

/** 本地模型:能直接给标签就用标签解析,否则按描述抽关键词。 */
export function parseLocalModelTags(text: string, limit = DEFAULT_TAG_LIMIT): string[] {
  if (!text.trim()) return []
  const maxTags = tagLimit(limit)
  const captionLike = /<\/?(?:DESCRIPTION|DETAILS)>/i.test(text) || text.trim().split(/\s+/).length > 30
  if (!captionLike) {
    const tags = parseInferredTags(text, maxTags)
    if (tags.length >= 2) return tags
  }
  const captionTags = parseCaptionTags(text, maxTags)
  return captionTags.length > 0 ? captionTags : parseInferredTags(text, maxTags)
}
