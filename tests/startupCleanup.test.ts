import { describe, expect, it } from 'vitest'
import { openMemoryDb } from '../src/main/services/db'
import { addTag, deleteLiveAssetsByIds, upsertScanned } from '../src/main/services/store'

const entry = (relPath: string, fingerprint: string) => ({
  relPath,
  name: relPath.replace(/\.[^.]+$/, ''),
  type: 'image' as const,
  format: 'JPG',
  sizeBytes: 1,
  mtimeMs: 1,
  fingerprint
})

describe('startup cleanup', () => {
  it('deletes live rows and their tag links but keeps recycle-bin rows', () => {
    const db = openMemoryDb()
    db.prepare('INSERT INTO libraries(id, name, path) VALUES (?, ?, ?)').run(1, 'one', 'C:/one')
    const [live, trashed] = upsertScanned(db, 1, [
      entry('live.jpg', 'live'),
      entry('trashed.jpg', 'trashed')
    ])
    addTag(db, 1, live.assetId, 'live-tag')
    addTag(db, 1, trashed.assetId, 'trash-tag')
    db.prepare("UPDATE assets SET deleted_at = '2026-11-30T00:00:00.000Z' WHERE id = ?").run(trashed.assetId)

    expect(deleteLiveAssetsByIds(db, 1, [live.assetId, trashed.assetId, 999])).toBe(1)
    expect(db.prepare('SELECT id FROM assets').all()).toEqual([{ id: trashed.assetId }])
    expect(db.prepare('SELECT COUNT(*) AS count FROM asset_tags WHERE asset_id = ?').get(live.assetId)).toEqual({ count: 0 })
    expect(db.prepare('SELECT COUNT(*) AS count FROM asset_tags WHERE asset_id = ?').get(trashed.assetId)).toEqual({ count: 1 })
    expect(db.prepare('SELECT COUNT(*) AS count FROM tags').get()).toEqual({ count: 2 })
    db.close()
  })
})
