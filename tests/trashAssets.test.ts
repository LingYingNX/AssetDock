import { describe, expect, it } from 'vitest'
import { openMemoryDb } from '../src/main/services/db'
import { trashAssets, upsertScanned } from '../src/main/services/store'

const entry = (relPath: string, fingerprint: string, type: 'image' | 'document' = 'image') => ({
  relPath,
  name: relPath.replace(/\.[^.]+$/, ''),
  type,
  format: type === 'document' ? 'DOCX' : 'JPG',
  sizeBytes: 1,
  mtimeMs: 1,
  fingerprint
})

describe('trashAssets', () => {
  it('marks all matching rows in one call and reports missing ids', () => {
    const db = openMemoryDb()
    db.prepare('INSERT INTO libraries(id, name, path) VALUES (?, ?, ?)').run(1, 'one', 'C:/one')
    const [a, b] = upsertScanned(db, 1, [entry('a.jpg', 'fa'), entry('b.jpg', 'fb')])
    const progress: Array<[number, number]> = []

    const result = trashAssets(db, 1, [a.assetId, b.assetId, 999], '2026-11-29T00:00:00.000Z', (done, total) => {
      progress.push([done, total])
    })

    expect(result).toEqual({
      trashed: 2,
      failed: 1,
      fingerprints: ['fa', 'fb'],
      documentFingerprints: [],
      trashedIds: [a.assetId, b.assetId]
    })
    expect(progress.at(-1)).toEqual([3, 3])
    const rows = db.prepare('SELECT id, deleted_at FROM assets ORDER BY id').all() as { id: number; deleted_at: string | null }[]
    expect(rows.every((row) => row.deleted_at === '2026-11-29T00:00:00.000Z')).toBe(true)
    db.close()
  })

  it('counts already trashed rows as done without deleting their cache again', () => {
    const db = openMemoryDb()
    db.prepare('INSERT INTO libraries(id, name, path) VALUES (?, ?, ?)').run(1, 'one', 'C:/one')
    const [a] = upsertScanned(db, 1, [entry('a.jpg', 'fa')])
    db.prepare("UPDATE assets SET deleted_at = '2026-11-28T00:00:00.000Z' WHERE id = ?").run(a.assetId)

    const result = trashAssets(db, 1, [a.assetId], '2026-11-29T00:00:00.000Z')

    expect(result).toEqual({
      trashed: 1,
      failed: 0,
      fingerprints: [],
      documentFingerprints: [],
      trashedIds: []
    })
    db.close()
  })

  it('separates document fingerprints for preview cache cleanup', () => {
    const db = openMemoryDb()
    db.prepare('INSERT INTO libraries(id, name, path) VALUES (?, ?, ?)').run(1, 'one', 'C:/one')
    const [image, doc] = upsertScanned(db, 1, [
      entry('a.jpg', 'fa'),
      entry('b.docx', 'fb', 'document')
    ])

    expect(trashAssets(db, 1, [image.assetId, doc.assetId], '2026-11-29T00:00:00.000Z')).toEqual({
      trashed: 2,
      failed: 0,
      fingerprints: ['fa', 'fb'],
      documentFingerprints: ['fb'],
      trashedIds: [image.assetId, doc.assetId]
    })
    db.close()
  })
})
