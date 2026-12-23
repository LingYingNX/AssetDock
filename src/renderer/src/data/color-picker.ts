/**
 * 颜色构造取色器的纯换算。h 用 0-360 度,s/v 用 0-255,
 * 与面板读数(图一 H 228 / S 130 / V 225)保持同一量纲。
 */
export interface Hsv {
  h: number
  s: number
  v: number
}

export interface Rgb {
  r: number
  g: number
  b: number
}

const clamp = (n: number, min: number, max: number): number => Math.min(max, Math.max(min, n))

/** 接受 #abc / abc / #aabbcc / aabbcc,统一成 #RRGGBB;其它长度与非法字符返回 null */
export function normalizeHex(input: string): string | null {
  const raw = input.trim().replace(/^#/, '')
  if (!/^[0-9a-fA-F]+$/.test(raw)) return null
  if (raw.length === 3) {
    return `#${raw
      .split('')
      .map((c) => c + c)
      .join('')
      .toUpperCase()}`
  }
  return raw.length === 6 ? `#${raw.toUpperCase()}` : null
}

export function hexToRgb(hex: string): Rgb | null {
  const norm = normalizeHex(hex)
  if (!norm) return null
  return {
    r: parseInt(norm.slice(1, 3), 16),
    g: parseInt(norm.slice(3, 5), 16),
    b: parseInt(norm.slice(5, 7), 16)
  }
}

export function rgbToHex({ r, g, b }: Rgb): string {
  const hex = (v: number): string =>
    Math.round(clamp(v, 0, 255))
      .toString(16)
      .padStart(2, '0')
      .toUpperCase()
  return `#${hex(r)}${hex(g)}${hex(b)}`
}

/**
 * 返回未取整的 h/s/v:取整只用于面板读数。
 * 若这里就取整,hex → hsv → hex 往返会漂 1 个色阶(实测 #3CDDCE 变 #3CDDCD),
 * 手输或回显 hex 时预览与读数会和输入对不上。
 */
export function rgbToHsv({ r, g, b }: Rgb): Hsv {
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const d = max - min
  let h = 0
  if (d > 0) {
    if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60
    else if (max === gn) h = ((bn - rn) / d + 2) * 60
    else h = ((rn - gn) / d + 4) * 60
  }
  return { h, s: max === 0 ? 0 : (d / max) * 255, v: max * 255 }
}

export function hsvToRgb({ h, s, v }: Hsv): Rgb {
  const hue = ((h % 360) + 360) % 360
  const sat = clamp(s, 0, 255) / 255
  const val = clamp(v, 0, 255) / 255
  const c = val * sat
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1))
  const m = val - c
  let r = 0
  let g = 0
  let b = 0
  if (hue < 60) [r, g, b] = [c, x, 0]
  else if (hue < 120) [r, g, b] = [x, c, 0]
  else if (hue < 180) [r, g, b] = [0, c, x]
  else if (hue < 240) [r, g, b] = [0, x, c]
  else if (hue < 300) [r, g, b] = [x, 0, c]
  else [r, g, b] = [c, 0, x]
  return { r: Math.round((r + m) * 255), g: Math.round((g + m) * 255), b: Math.round((b + m) * 255) }
}

export function hsvToHex(hsv: Hsv): string {
  return rgbToHex(hsvToRgb(hsv))
}

export function hexToHsv(hex: string): Hsv | null {
  const rgb = hexToRgb(hex)
  return rgb ? rgbToHsv(rgb) : null
}
