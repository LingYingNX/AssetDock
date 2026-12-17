import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openMemoryLibDb } from '../src/main/services/libraryDb'
import {
  deletedAncestorsOf,
  folderChainFor,
  listDeletedFolders,
  listDeletedFoldersDetailed,
  markFolderDeleted,
  markFoldersDeleted,
  restoreFoldersVisible
} from '../src/main/services/store'

/**
 * 已删除文件夹的可见性语义：
 * - 撤销/恢复只摘该路径自己的墓碑，子目录独立墓碑保留；
 * - 父目录仍被墓碑隐藏时，`folderChainFor` 对子目录整段返回空，所以恢复子目录
 *   必须一并摘掉祖先墓碑并回报，不能静默恢复一个看不见的目录。
 */
describe('deleted folders', () => {
  let db: ReturnType<typeof openMemoryLibDb>
  beforeEach(() => { db = openMemoryLibDb() })
  afterEach(() => { db.close() })

  it('returns path and deleted_at for the recycle-bin list', () => {
    markFolderDeleted(db, 1, 'tree')
    markFoldersDeleted(db, 1, ['tree/child', 'other'])
    const entries = listDeletedFoldersDetailed(db, 1)
    expect(entries.map((entry) => entry.path)).toEqual(['other', 'tree', 'tree/child'])
    for (const entry of entries) {
      expect(entry.deletedAt).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
    }
    // 只返回路径的旧接口必须与 detailed 版本同源同序
    expect(listDeletedFolders(db, 1)).toEqual(entries.map((entry) => entry.path))
  })

  it('keeps an independently deleted child hidden when its parent is restored', () => {
    markFoldersDeleted(db, 1, ['tree', 'tree/child'])
    const result = restoreFoldersVisible(db, 1, ['tree'])

    expect(result).toEqual({ restored: 1, ancestors: [] })
    expect(listDeletedFolders(db, 1)).toEqual(['tree/child'])
    expect(folderChainFor('tree/a.png', listDeletedFolders(db, 1))).toEqual(['tree'])
    // 子目录自己的墓碑还在，它的素材仍然回到未分类
    expect(folderChainFor('tree/child/b.png', listDeletedFolders(db, 1))).toEqual([])
  })

  it('restores hidden ancestors so the requested folder becomes visible again', () => {
    markFoldersDeleted(db, 1, ['tree', 'tree/child'])
    const result = restoreFoldersVisible(db, 1, ['tree/child'])

    expect(result).toEqual({ restored: 1, ancestors: ['tree'] })
    expect(listDeletedFolders(db, 1)).toEqual([])
    expect(folderChainFor('tree/child/b.png', listDeletedFolders(db, 1))).toEqual(['tree', 'tree/child'])
  })

  it('reports nothing restored when the path has no tombstone', () => {
    expect(restoreFoldersVisible(db, 1, ['missing'])).toEqual({ restored: 0, ancestors: [] })
  })

  it('lists only true ancestor tombstones, not sibling prefixes', () => {
    const hidden = ['tree', 'treehouse']
    expect(deletedAncestorsOf('tree/child', hidden)).toEqual(['tree'])
    expect(deletedAncestorsOf('tree/child/deep', hidden)).toEqual(['tree'])
    expect(deletedAncestorsOf('treehouses/c', hidden)).toEqual([])
    expect(deletedAncestorsOf('root', hidden)).toEqual([])
  })
})
