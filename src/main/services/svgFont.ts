/**
 * 字体 SVG 不是可显示的图形:根节点没有宽高,字形全在 <font><glyph d> 里。
 * 这里把前几十个字形排成网格,给缩略图和灯箱一个能看出内容的预览。
 */

export interface SvgFontGlyph {
  name: string
  d: string
  advance: number
}

export interface SvgFont {
  unitsPerEm: number
  ascent: number
  descent: number
  glyphs: SvgFontGlyph[]
}

const MAX_PREVIEW_GLYPHS = 64

function attribute(tag: string, name: string): string | null {
  const match = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(tag)
  return match?.[1] ?? match?.[2] ?? null
}

function positiveNumber(value: string | null, fallback: number): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

function escapeXmlAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
}

export function parseSvgFont(xml: string): SvgFont | null {
  if (!/<font\b(?![\w-])/i.test(xml)) return null
  const fontTag = /<font\b(?![\w-])([^>]*)>/i.exec(xml)?.[1] ?? ''
  const faceTag = /<font-face\b([^>]*)\/?>/i.exec(xml)?.[1] ?? ''
  const unitsPerEm = positiveNumber(attribute(faceTag, 'units-per-em'), 1000)
  const ascent = positiveNumber(attribute(faceTag, 'ascent'), unitsPerEm * 0.8)
  const descent = Math.abs(Number(attribute(faceTag, 'descent')) || 0)
  const defaultAdvance = positiveNumber(attribute(fontTag, 'horiz-adv-x'), unitsPerEm)
  const glyphs: SvgFontGlyph[] = []
  let glyphCount = 0
  const pattern = /<glyph\b([^>]*)\/?>/gi
  for (let match = pattern.exec(xml); match; match = pattern.exec(xml)) {
    const d = attribute(match[1], 'd')?.trim()
    if (!d) continue
    glyphCount++
    if (glyphs.length >= MAX_PREVIEW_GLYPHS) continue
    glyphs.push({
      name: attribute(match[1], 'glyph-name') ?? '',
      d,
      advance: positiveNumber(attribute(match[1], 'horiz-adv-x'), defaultAdvance)
    })
  }
  return glyphCount > 0 ? { unitsPerEm, ascent, descent, glyphs } : null
}

export function buildSvgFontSheet(
  font: SvgFont,
  options: { columns?: number; rows?: number; cellSize?: number } = {}
): string {
  const columns = Math.max(1, Math.floor(options.columns ?? 8))
  const rows = Math.max(1, Math.floor(options.rows ?? 6))
  const cellSize = Math.max(24, Math.floor(options.cellSize ?? 112))
  const width = columns * cellSize
  const height = rows * cellSize
  const glyphs = font.glyphs.slice(0, columns * rows)
  if (glyphs.length === 0) return ''

  const emHeight = font.ascent + font.descent
  const radius = Math.max(2, Math.round(cellSize * 0.125))
  const cells = glyphs.map((glyph, index) => {
    const scale = (cellSize * 0.82) / Math.max(font.unitsPerEm, glyph.advance)
    const baseline = (cellSize - emHeight * scale) / 2 + font.ascent * scale
    const column = index % columns
    const row = Math.floor(index / columns)
    const x = column * cellSize + (cellSize - glyph.advance * scale) / 2
    const y = row * cellSize + baseline
    return `<rect x="${column * cellSize + 4}" y="${row * cellSize + 4}" width="${cellSize - 8}" height="${cellSize - 8}" rx="${radius}" fill="#fff"/>` +
      `<path d="${escapeXmlAttribute(glyph.d)}" transform="translate(${x.toFixed(2)} ${y.toFixed(2)}) scale(${scale.toFixed(4)} ${(-scale).toFixed(4)})" fill="#2c3444"/>`
  })

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    `<rect width="${width}" height="${height}" fill="#eef2f7"/>${cells.join('')}</svg>`
}
