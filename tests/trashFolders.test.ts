import { describe, expect, it } from 'vitest'
import { deletedFolderIso, sortDeletedFolders } from '../src/renderer/src/data/trash-folders'

describe('trash folder list', () => {
  it('parses SQLite datetime as UTC instead of local time', () => {
    expect(deletedFolderIso('2026-12-17 08:30:00')).toBe('2026-12-17T08:30:00Z')
    // 已带 T 的变体也按同一格式归一
    expect(deletedFolderIso('2026-12-17T08:30:00')).toBe('2026-12-17T08:30:00Z')
    expect(deletedFolderIso('not a date')).toBeNull()
    expect(deletedFolderIso('')).toBeNull()
  })

  it('sorts folders by path so the list is stable between reloads', () => {
    const sorted = sortDeletedFolders([{ path: 'tree/child' }, { path: 'alpha' }, { path: 'tree' }])
    expect(sorted.map((entry) => entry.path)).toEqual(['alpha', 'tree', 'tree/child'])
  })
})
