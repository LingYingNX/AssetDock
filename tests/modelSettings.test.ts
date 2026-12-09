import { describe, expect, it } from 'vitest'
import {
  isModelProtocol,
  modelEndpoint,
  modelHttpErrorMessage,
  normalizeModelBaseUrl,
  normalizeModelList,
  normalizeTagWeight,
  tagCountForWeight
} from '../src/shared/modelSettings'

describe('normalizeModelBaseUrl', () => {
  it('keeps http(s) bases and removes trailing slashes', () => {
    expect(normalizeModelBaseUrl(' https://api.openai.com/v1/ ')).toBe('https://api.openai.com/v1')
    expect(normalizeModelBaseUrl('http://127.0.0.1:11434/v1/')).toBe('http://127.0.0.1:11434/v1')
    expect(normalizeModelBaseUrl('https://example.com/')).toBe('https://example.com')
  })

  it('rejects unsupported protocols, credentials and query strings', () => {
    expect(normalizeModelBaseUrl('file:///C:/keys.txt')).toBeNull()
    expect(normalizeModelBaseUrl('ftp://example.com/v1')).toBeNull()
    expect(normalizeModelBaseUrl('https://user:pass@example.com/v1')).toBeNull()
    expect(normalizeModelBaseUrl('https://example.com/v1?key=1')).toBeNull()
    expect(normalizeModelBaseUrl('')).toBeNull()
  })
})

describe('modelEndpoint', () => {
  it('appends OpenAI compatible paths to the normalized base', () => {
    expect(modelEndpoint('https://api.openai.com/v1/', '/models')).toBe('https://api.openai.com/v1/models')
    expect(modelEndpoint('https://api.openai.com/v1/', '/chat/completions')).toBe('https://api.openai.com/v1/chat/completions')
    expect(modelEndpoint('https://api.openai.com/v1/', '/responses')).toBe('https://api.openai.com/v1/responses')
    expect(modelEndpoint('https://api.anthropic.com/v1/', '/messages')).toBe('https://api.anthropic.com/v1/messages')
    expect(modelEndpoint('not a url', '/models')).toBeNull()
  })
})

describe('protocol helpers', () => {
  it('only accepts declared protocol values', () => {
    expect(isModelProtocol('auto')).toBe(true)
    expect(isModelProtocol('openai-chat')).toBe(true)
    expect(isModelProtocol('openai-responses')).toBe(true)
    expect(isModelProtocol('anthropic')).toBe(true)
    expect(isModelProtocol('toString')).toBe(false)
    expect(isModelProtocol('openai')).toBe(false)
  })

  it('normalizes model lists by trimming, deduplicating and capping entries', () => {
    expect(normalizeModelList([' b ', 'a', 'b', '', 3, 'a'])).toEqual(['b', 'a'])
    expect(normalizeModelList(Array.from({ length: 600 }, (_, index) => `m${index}`))).toHaveLength(500)
    expect(normalizeModelList('not-an-array')).toEqual([])
  })
})

describe('modelHttpErrorMessage', () => {
  it('extracts OpenAI style error messages', () => {
    expect(modelHttpErrorMessage(401, JSON.stringify({ error: { message: 'Invalid API key' } })))
      .toBe('鉴权失败（HTTP 401）：Invalid API key')
    expect(modelHttpErrorMessage(400, JSON.stringify({ message: 'model not found' })))
      .toBe('连接失败（HTTP 400）：model not found')
  })

  it('falls back to plain text and status alone', () => {
    expect(modelHttpErrorMessage(404, 'Not Found')).toBe('接口地址或模型不存在（HTTP 404）：Not Found')
    expect(modelHttpErrorMessage(429, '')).toBe('请求过于频繁（HTTP 429）')
  })
})

describe('tag weight', () => {
  it('clamps weight to the supported range and keeps one decimal', () => {
    expect(normalizeTagWeight(undefined)).toBe(1)
    expect(normalizeTagWeight(0.2)).toBe(1)
    expect(normalizeTagWeight(9)).toBe(3)
    expect(normalizeTagWeight(1.24)).toBe(1.2)
  })

  it('returns fewer tags as the weight rises', () => {
    expect(tagCountForWeight(1)).toBe(12)
    expect(tagCountForWeight(1.5)).toBe(8)
    expect(tagCountForWeight(2)).toBe(6)
    expect(tagCountForWeight(3)).toBe(4)
    expect(tagCountForWeight(Number.NaN)).toBe(12)
  })
})
