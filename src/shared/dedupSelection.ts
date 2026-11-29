import type { DedupGroup } from './types'

export interface DedupCleanupPlan {
  selectedGroups: number
  targetIds: number[]
  bytes: number
}

/** 分组勾选后的清理目标；未勾选的分组整组跳过，保留项永不进入目标 */
export function planDedupCleanup(
  groups: DedupGroup[],
  keepers: number[],
  selected: boolean[]
): DedupCleanupPlan {
  const targets = new Map<number, number>()
  let selectedGroups = 0
  groups.forEach((group, index) => {
    if (selected[index] === false) return
    selectedGroups++
    const keeper = keepers[index]
    for (const candidate of group.candidates) {
      if (candidate.id === keeper) continue
      targets.set(candidate.id, candidate.sizeBytes)
    }
  })
  return {
    selectedGroups,
    targetIds: [...targets.keys()],
    bytes: [...targets.values()].reduce((sum, size) => sum + size, 0)
  }
}
