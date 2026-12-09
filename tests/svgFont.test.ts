import { describe, expect, it } from 'vitest'
import sharp from 'sharp'
import { buildSvgFontSheet, parseSvgFont } from '../src/main/services/svgFont'

function fontSvg(glyphs: string): string {
  return `<?xml version="1.0"?>
<svg xmlns="http://www.w3.org/2000/svg">
  <defs>
    <font id="test" horiz-adv-x="1000">
      <font-face font-family="Test" units-per-em="1000" ascent="800" descent="200" />
      <missing-glyph horiz-adv-x="0" />
      ${glyphs}
    </font>
  </defs>
</svg>`
}

describe('SVG font preview', () => {
  it('parses font metrics and drawable glyphs', () => {
    const font = parseSvgFont(fontSvg(`
      <glyph glyph-name="square" unicode="&#x41;" horiz-adv-x="1000" d="M0 0H1000V1000H0Z" />
      <glyph glyph-name="dot" unicode="&#x42;" d="M400 400H600V600H400Z" />
    `))

    expect(font).not.toBeNull()
    expect(font?.unitsPerEm).toBe(1000)
    expect(font?.ascent).toBe(800)
    expect(font?.descent).toBe(200)
    expect(font?.glyphs.map((glyph) => glyph.name)).toEqual(['square', 'dot'])
    expect(font?.glyphs[1].advance).toBe(1000)
  })

  it('ignores a normal SVG without a font', () => {
    expect(parseSvgFont('<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>')).toBeNull()
  })

  it('rejects a font element with no drawable glyphs', () => {
    expect(parseSvgFont(fontSvg('<glyph glyph-name="space" unicode=" " />'))).toBeNull()
  })

  it('builds a renderable glyph grid with explicit dimensions', async () => {
    const font = parseSvgFont(fontSvg(`
      <glyph glyph-name="square" unicode="&#x41;" d="M0 0H1000V1000H0Z" />
      <glyph glyph-name="dot" unicode="&#x42;" d="M400 400H600V600H400Z" />
    `))
    const sheet = buildSvgFontSheet(font!)

    expect(sheet).toContain('width="896"')
    expect(sheet).toContain('height="672"')
    expect((sheet.match(/<path /g) ?? []).length).toBe(2)
    const meta = await sharp(Buffer.from(sheet)).png().metadata()
    expect(meta.width).toBe(896)
    expect(meta.height).toBe(672)
  })

  it('caps the sheet at the configured cell count', () => {
    const glyphs = Array.from({ length: 70 }, (_, index) =>
      `<glyph glyph-name="g${index}" d="M0 0H100V100H0Z" />`
    ).join('')
    const sheet = buildSvgFontSheet(parseSvgFont(fontSvg(glyphs))!, { columns: 8, rows: 8 })
    expect((sheet.match(/<path /g) ?? []).length).toBe(64)
  })
})
