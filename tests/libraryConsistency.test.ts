import { access, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openMemoryDb } from '../src/main/services/db'
import { isPathWithinRoot, realPathWithinRoot, removeFileWithinRoot, removeFilesWithinRoot } from '../src/main/services/libResolve'
import { closeAllLibHandles, ensureLibraryStorage, openLibDb } from '../src/main/services/libraryDb'
import { addTag, assetById, listAssetPage, listAssets, removeTag, renameAssetFolder, updateAsset, upsertScanned } from '../src/main/services/store'

const entry = (relPath: string, fingerprint: string, mtimeMs = 1) => ({
  relPath, name: relPath.slice(0, relPath.lastIndexOf('.')), type: 'image' as const, format: 'JPG', sizeBytes: 1, mtimeMs, fingerprint
})

describe('library consistency', () => {
  it('keeps same relative paths isolated by library', () => {
    const db = openMemoryDb()
    db.prepare('INSERT INTO libraries(id, name, path) VALUES (?, ?, ?)').run(1, 'one', 'C:/one')
    db.prepare('INSERT INTO libraries(id, name, path) VALUES (?, ?, ?)').run(2, 'two', 'C:/two')
    upsertScanned(db, 1, [entry('sub/a.jpg', 'one')])
    upsertScanned(db, 2, [entry('sub/a.jpg', 'two')])
    expect(listAssets(db, 1)[0].fingerprint).toBe('one')
    expect(listAssets(db, 2)[0].fingerprint).toBe('two')
    db.close()
  })

  it('pages asset rows in imported order', () => {
    const db = openMemoryDb()
    db.prepare('INSERT INTO libraries(id, name, path) VALUES (?, ?, ?)').run(1, 'one', 'C:/one')
    upsertScanned(db, 1, [entry('a.jpg', 'a'), entry('b.jpg', 'b'), entry('c.jpg', 'c')])
    const first = listAssetPage(db, 1, {})
    expect(first.assets).toHaveLength(3)
    expect(first.next).toBeUndefined()
    expect(first.assets.map((row) => row.rel_path)).toEqual(['c.jpg', 'b.jpg', 'a.jpg'])
    db.close()
  })

  it('returns a cursor when more than one page exists', () => {
    const db = openMemoryDb()
    db.prepare('INSERT INTO libraries(id, name, path) VALUES (?, ?, ?)').run(1, 'one', 'C:/one')
    upsertScanned(db, 1, Array.from({ length: 513 }, (_, i) => entry(`${String(i).padStart(4, '0')}.jpg`, `fp-${i}`)))
    const first = listAssetPage(db, 1, {})
    expect(first.assets).toHaveLength(512)
    expect(first.next).toBeDefined()
    const second = listAssetPage(db, 1, { before: first.next })
    expect(second.assets).toHaveLength(1)
    expect(second.next).toBeUndefined()
    db.close()
  })

  it('refreshes scanned metadata without losing user metadata', () => {
    const db = openMemoryDb()
    db.prepare('INSERT INTO libraries(id, name, path) VALUES (?, ?, ?)').run(1, 'one', 'C:/one')
    const [first] = upsertScanned(db, 1, [entry('a.jpg', 'first')])
    addTag(db, 1, first.assetId, 'nature')
    updateAsset(db, 1, first.assetId, { note: 'keep me', rating: 5, source_url: 'https://example.test/ref' })
    upsertScanned(db, 1, [entry('a.jpg', 'second', 2)])
    expect(assetById(db, 1, first.assetId)).toMatchObject({ fingerprint: 'second', mtime_ms: 2, note: 'keep me', rating: 5, tags: [{ name: 'nature', color: expect.any(String) }] })
    db.close()
  })

  it('updates every local descendant when a library folder is renamed', () => {
    const db = openMemoryDb()
    db.prepare('INSERT INTO libraries(id, name, path) VALUES (?, ?, ?)').run(1, 'one', 'C:/one')
    upsertScanned(db, 1, [entry('sub/a.jpg', 'a'), entry('sub/child/b.jpg', 'b')])
    renameAssetFolder(db, 1, 'sub', 'renamed')
    expect(listAssets(db, 1).map((asset) => asset.rel_path).sort()).toEqual(['renamed/a.jpg', 'renamed/child/b.jpg'])
    db.close()
  })

  it('rejects id-based edits from another fallback library', () => {
    const db = openMemoryDb()
    db.prepare('INSERT INTO libraries(id, name, path) VALUES (?, ?, ?)').run(1, 'one', 'C:/one')
    db.prepare('INSERT INTO libraries(id, name, path) VALUES (?, ?, ?)').run(2, 'two', 'C:/two')
    const [a] = upsertScanned(db, 1, [entry('same.jpg', 'one')])
    const [b] = upsertScanned(db, 2, [entry('same.jpg', 'two')])
    addTag(db, 2, b.assetId, 'owned-by-two')

    expect(updateAsset(db, 1, b.assetId, { rating: 5, note: 'wrong' })).toBe(false)
    expect(addTag(db, 1, b.assetId, 'wrong-tag')).toBe(false)
    expect(removeTag(db, 1, b.assetId, 'owned-by-two')).toBe(false)
    expect(assetById(db, 2, b.assetId)).toMatchObject({ rating: 0, note: '', tags: [{ name: 'owned-by-two' }] })
    expect(assetById(db, 1, a.assetId)?.rating).toBe(0)
    db.close()
  })

  it('rejects sibling and Junction paths outside a library root', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'mediahub-path-'))
    const root = join(parent, 'Media')
    const sibling = join(parent, 'Media-backup')
    const outside = join(parent, 'outside')
    try {
      await mkdir(root)
      await mkdir(sibling)
      await mkdir(outside)
      await writeFile(join(root, 'inside.jpg'), 'inside')
      await writeFile(join(sibling, 'sibling.jpg'), 'sibling')
      await writeFile(join(outside, 'outside.jpg'), 'outside')
      await symlink(outside, join(root, 'escape'), 'junction')
      expect(isPathWithinRoot(root, join(root, 'inside.jpg'))).toBe(true)
      expect(isPathWithinRoot(root, join(sibling, 'sibling.jpg'))).toBe(false)
      expect(await realPathWithinRoot(root, join(root, 'escape', 'outside.jpg'))).toBeNull()
    } finally {
      await rm(parent, { recursive: true, force: true })
    }
  })

  it('deletes library files but never outside paths', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'mediahub-remove-'))
    const root = join(parent, 'Media')
    const outside = join(parent, 'outside')
    try {
      await mkdir(root)
      await mkdir(outside)
      await writeFile(join(root, 'inside.jpg'), 'inside')
      await writeFile(join(outside, 'outside.jpg'), 'outside')
      await symlink(outside, join(root, 'escape'), 'junction')

      expect(await removeFileWithinRoot(root, join(root, 'inside.jpg'))).toBe(true)
      await expect(access(join(root, 'inside.jpg'))).rejects.toThrow()
      expect(await removeFileWithinRoot(root, join(root, 'missing.jpg'))).toBe(true)
      expect(await removeFileWithinRoot(join(parent, 'gone'), join(parent, 'gone', 'a.jpg'))).toBe(false)
      expect(await removeFileWithinRoot(root, join(root, 'escape', 'outside.jpg'))).toBe(false)
      await expect(access(join(outside, 'outside.jpg'))).resolves.toBeUndefined()
    } finally {
      await rm(parent, { recursive: true, force: true })
    }
  })

  it('removes an in-library symlink without deleting the file it points to', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'mediahub-remove-link-'))
    const root = join(parent, 'Media')
    try {
      await mkdir(root)
      await writeFile(join(root, 'real.jpg'), 'real')
      try {
        await symlink(join(root, 'real.jpg'), join(root, 'alias.jpg'), 'file')
      } catch {
        return // Windows 上无权限创建符号链接时跳过
      }

      expect(await removeFileWithinRoot(root, join(root, 'alias.jpg'))).toBe(true)
      await expect(access(join(root, 'alias.jpg'))).rejects.toThrow()
      await expect(access(join(root, 'real.jpg'))).resolves.toBeUndefined()
    } finally {
      await rm(parent, { recursive: true, force: true })
    }
  })

  it('deletes a batch with progress and skips out-of-root paths', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'mediahub-remove-batch-'))
    const root = join(parent, 'Media')
    const outside = join(parent, 'outside.jpg')
    try {
      await mkdir(root)
      await writeFile(outside, 'outside')
      const files = Array.from({ length: 70 }, (_, i) => join(root, `${i}.jpg`))
      await Promise.all(files.map((file) => writeFile(file, 'x')))
      const progress: number[] = []

      const results = await removeFilesWithinRoot(root, [...files, outside, join(root, 'missing.jpg')], (done) => progress.push(done))

      expect(results.slice(0, 70).every(Boolean)).toBe(true)
      expect(results.slice(70)).toEqual([false, true])
      expect(progress).toEqual([32, 64, 72])
      await expect(access(outside)).resolves.toBeUndefined()
    } finally {
      await rm(parent, { recursive: true, force: true })
    }
  })

  it('creates portable storage without a thumbnail cache', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'mediahub-storage-'))
    const root = join(parent, 'library')
    const db = openMemoryDb()
    try {
      db.prepare('INSERT INTO libraries(id, name, path) VALUES (?, ?, ?)').run(1, 'library', root)
      expect(ensureLibraryStorage(db, { id: 1, name: 'library', path: root })).toBe(true)
      const libDb = openLibDb(root)
      libDb.close()
      await expect(access(join(root, '.mediahub', 'thumbs'))).rejects.toThrow()
    } finally {
      closeAllLibHandles()
      db.close()
      await rm(parent, { recursive: true, force: true })
    }
  })
})
