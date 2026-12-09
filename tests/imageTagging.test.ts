import { describe, expect, it } from 'vitest'
import {
  parseCaptionTags,
  parseInferredTags,
  parseLocalModelTags
} from '../src/main/services/imageTagParser'

describe('parseInferredTags', () => {
  it('parses JSON arrays and removes duplicates', () => {
    expect(parseInferredTags('["动漫", "少女", "动漫", " 蓝色头发 "]')).toEqual(['动漫', '少女', '蓝色头发'])
  })

  it('parses fenced JSON and object tags', () => {
    expect(parseInferredTags('```json\n["夜景", "霓虹"]\n```')).toEqual(['夜景', '霓虹'])
    expect(parseInferredTags('{"tags":["portrait","soft light"]}')).toEqual(['portrait', 'soft light'])
  })

  it('finds an array inside surrounding prose', () => {
    expect(parseInferredTags('结果如下：["anime","girl"]，希望有帮助')).toEqual(['anime', 'girl'])
  })

  it('falls back to separators and bullet lists', () => {
    expect(parseInferredTags('动漫，少女、蓝色头发\n柔光')).toEqual(['动漫', '少女', '蓝色头发', '柔光'])
    expect(parseInferredTags('- 动漫\n- 少女\n- 4K')).toEqual(['动漫', '少女', '4K'])
  })

  it('keeps numeric tags such as 4K and 3D', () => {
    expect(parseInferredTags('4K, 3D, 1. 动漫')).toEqual(['4K', '3D', '动漫'])
  })

  it('caps the list at 12 tags and trims long tags', () => {
    const tags = parseInferredTags(JSON.stringify(Array.from({ length: 20 }, (_, index) => `标签${index}`)))
    expect(tags).toHaveLength(12)
    expect(parseInferredTags(JSON.stringify(['x'.repeat(60)]))[0]).toHaveLength(30)
  })

  it('honors a tighter tag limit', () => {
    expect(parseInferredTags('["a","b","c","d","e"]', 3)).toEqual(['a', 'b', 'c'])
  })

  it('ignores empty or non-string entries', () => {
    expect(parseInferredTags('["", 3, null, "ok"]')).toEqual(['ok'])
    expect(parseInferredTags('')).toEqual([])
  })

  it('treats an embedded empty array as no tags instead of turning prose into a tag', () => {
    expect(parseInferredTags('结果如下：[]')).toEqual([])
    expect(parseInferredTags('结果如下：[null, ""]')).toEqual([])
  })
})

describe('local caption tagging', () => {
  const caption = `<DESCRIPTION>
A digital illustration featuring a character with a blue and gray color scheme. The character is in a dynamic pose against a dark background.
</DESCRIPTION>
<DETAILS>
The character has blue and gray colors and a slender build.
</DETAILS>`

  it('extracts keywords from a caption instead of truncating whole sentences', () => {
    const tags = parseCaptionTags(caption)
    expect(tags).toContain('character')
    expect(tags).toContain('blue')
    expect(tags).toContain('digital')
    expect(tags).not.toContain('<DESCRIPTION>')
    expect(tags.every((tag) => tag.length <= 30)).toBe(true)
    expect(tags.length).toBeLessThanOrEqual(12)
  })

  it('honors a tighter caption keyword limit', () => {
    expect(parseCaptionTags(caption, 3).length).toBeLessThanOrEqual(3)
    expect(parseLocalModelTags(caption, 4).length).toBeLessThanOrEqual(4)
  })

  it('uses JSON tags when the local model already returns a short tag list', () => {
    expect(parseLocalModelTags('["动漫","少女","蓝色头发"]')).toEqual(['动漫', '少女', '蓝色头发'])
  })
})
