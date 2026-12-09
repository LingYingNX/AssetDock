import { describe, expect, it } from 'vitest'
import {
  isLocalModelId,
  isLocalModelSource,
  localModelSourceHost,
  LOCAL_MODEL_DEFINITIONS
} from '../src/shared/localModels'

describe('local model definitions', () => {
  it('keeps the three requested models with stable revisions and unique files', () => {
    expect(LOCAL_MODEL_DEFINITIONS.map((model) => model.id)).toEqual([
      'smolvlm-anime-caption',
      'qwen3-vl-2b',
      'qwen3-vl-4b'
    ])
    for (const model of LOCAL_MODEL_DEFINITIONS) {
      expect(isLocalModelId(model.id)).toBe(true)
      expect(model.repo).toContain('/')
      expect(model.revision).toMatch(/^[a-f0-9]{40}$/)
      const paths = model.files.map((file) => file.path)
      expect(new Set(paths).size).toBe(paths.length)
      expect(paths.every((path) => !path.startsWith('/') && !path.split('/').includes('..'))).toBe(true)
      expect(model.sizeBytes).toBe(model.files.reduce((sum, file) => sum + file.size, 0))
    }
  })

  it('matches the confirmed HuggingFace runtime sizes', () => {
    expect(LOCAL_MODEL_DEFINITIONS.map((model) => model.sizeBytes)).toEqual([
      1019378347,
      4266640306,
      8887284080
    ])
  })
})

describe('local model helpers', () => {
  it('rejects prototype keys and unknown sources', () => {
    expect(isLocalModelId('toString')).toBe(false)
    expect(isLocalModelId('qwen3-vl-2b')).toBe(true)
    expect(isLocalModelId('qwen3.5-4b')).toBe(false)
    expect(isLocalModelSource('huggingface')).toBe(true)
    expect(isLocalModelSource('hf-mirror')).toBe(true)
    expect(isLocalModelSource('toString')).toBe(false)
  })

  it('maps download sources to hosts', () => {
    expect(localModelSourceHost('huggingface')).toBe('https://huggingface.co')
    expect(localModelSourceHost('hf-mirror')).toBe('https://hf-mirror.com')
  })
})
