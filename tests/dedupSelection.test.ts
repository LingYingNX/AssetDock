import { describe, expect, it } from 'vitest'
import { planDedupCleanup } from '../src/shared/dedupSelection'
import type { DedupGroup } from '../src/shared/types'

const group = (ids: number[]): DedupGroup => ({
  candidates: ids.map((id) => ({
    id,
    relPath: `图/${id}.jpg`,
    name: `${id}.jpg`,
    width: 100,
    height: 100,
    sizeBytes: id * 10,
    fingerprint: `fp${id}`
  }))
})

describe('planDedupCleanup', () => {
  const groups = [group([1, 2, 3]), group([4, 5])]

  it('全选时清理每组除保留项外的全部素材', () => {
    expect(planDedupCleanup(groups, [1, 4], [true, true])).toEqual({
      selectedGroups: 2,
      targetIds: [2, 3, 5],
      bytes: 100
    })
  })

  it('取消勾选的分组不产生清理目标', () => {
    expect(planDedupCleanup(groups, [1, 4], [false, true])).toEqual({
      selectedGroups: 1,
      targetIds: [5],
      bytes: 50
    })
  })

  it('全不选时目标为空', () => {
    expect(planDedupCleanup(groups, [1, 4], [false, false])).toEqual({
      selectedGroups: 0,
      targetIds: [],
      bytes: 0
    })
  })
})
