import { describe, expect, it } from 'vitest'
import {
  hexToHsv,
  hexToRgb,
  hsvToHex,
  hsvToRgb,
  normalizeHex,
  rgbToHex,
  rgbToHsv
} from '../src/renderer/src/data/color-picker'

describe('取色器换算', () => {
  it('接受 3/6 位与带不带 # 的写法,统一成大写 #RRGGBB', () => {
    expect(normalizeHex('#6e85e1')).toBe('#6E85E1')
    expect(normalizeHex('6E85E1')).toBe('#6E85E1')
    expect(normalizeHex('#abc')).toBe('#AABBCC')
    expect(normalizeHex('  #fff  ')).toBe('#FFFFFF')
  })

  it('长度不对或含非十六进制字符时返回 null', () => {
    expect(normalizeHex('#12345')).toBeNull()
    expect(normalizeHex('')).toBeNull()
    expect(normalizeHex('#gggggg')).toBeNull()
    expect(normalizeHex('#1234567')).toBeNull()
  })

  it('hex 与 RGB 双向可逆', () => {
    expect(hexToRgb('#6E85E1')).toEqual({ r: 110, g: 133, b: 225 })
    expect(rgbToHex({ r: 110, g: 133, b: 225 })).toBe('#6E85E1')
    expect(hexToRgb('nope')).toBeNull()
  })

  it('图一的读数口径:H/S/V 都用 0-255(色相 0-360)', () => {
    expect(hexToHsv('#6E85E1')).toEqual({ h: 228, s: 130.33333333333331, v: 225 })
    expect(hsvToHex({ h: 228, s: 130, v: 225 })).toBe('#6E85E1')
  })

  it('hex → hsv → hex 往返不漂色阶', () => {
    for (const hex of ['#3CDDCE', '#6E85E1', '#FF8800', '#00FF00', '#123456', '#000000', '#FFFFFF']) {
      const back = hexToHsv(hex)
      expect(back).not.toBeNull()
      expect(hsvToHex(back!)).toBe(hex)
    }
  })

  it('灰度与黑色不产生色相偏移', () => {
    expect(rgbToHsv({ r: 0, g: 0, b: 0 })).toEqual({ h: 0, s: 0, v: 0 })
    expect(rgbToHsv({ r: 255, g: 255, b: 255 })).toEqual({ h: 0, s: 0, v: 255 })
    expect(rgbToHsv({ r: 128, g: 128, b: 128 })).toEqual({ h: 0, s: 0, v: 128 })
  })

  it('色相越界按 360 取模,饱和/明度越界夹到 0-255', () => {
    expect(hsvToHex({ h: 400, s: 255, v: 255 })).toBe(hsvToHex({ h: 40, s: 255, v: 255 }))
    expect(hsvToHex({ h: -20, s: 255, v: 255 })).toBe(hsvToHex({ h: 340, s: 255, v: 255 }))
    expect(hsvToRgb({ h: 0, s: 999, v: 999 })).toEqual({ r: 255, g: 0, b: 0 })
    expect(hsvToRgb({ h: 0, s: -50, v: 255 })).toEqual({ r: 255, g: 255, b: 255 })
  })

  it('六个色相区间都落在主色上', () => {
    expect(hsvToHex({ h: 0, s: 255, v: 255 })).toBe('#FF0000')
    expect(hsvToHex({ h: 60, s: 255, v: 255 })).toBe('#FFFF00')
    expect(hsvToHex({ h: 120, s: 255, v: 255 })).toBe('#00FF00')
    expect(hsvToHex({ h: 180, s: 255, v: 255 })).toBe('#00FFFF')
    expect(hsvToHex({ h: 240, s: 255, v: 255 })).toBe('#0000FF')
    expect(hsvToHex({ h: 300, s: 255, v: 255 })).toBe('#FF00FF')
  })
})
