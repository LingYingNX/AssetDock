import { describe, expect, it } from 'vitest'
import { APP_STATE_KEYS } from '../src/main/services/store'

describe('APP_STATE_KEYS dedup preferences', () => {
  it('允许去重面板的规则、视图与卡片宽度', () => {
    expect(APP_STATE_KEYS['dedup-rule']('balanced')).toBe(true)
    expect(APP_STATE_KEYS['dedup-view']('list')).toBe(true)
    expect(APP_STATE_KEYS['dedup-card-width']('224')).toBe(true)
  })

  it('拒绝越界或未知值', () => {
    expect(APP_STATE_KEYS['dedup-view']('table')).toBe(false)
    expect(APP_STATE_KEYS['dedup-card-width']('149')).toBe(false)
    expect(APP_STATE_KEYS['dedup-card-width']('320.5')).toBe(false)
    expect(APP_STATE_KEYS['dedup-card-width']('321')).toBe(false)
  })
})
