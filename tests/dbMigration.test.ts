import { describe, expect, it } from 'vitest'
import { openSqlite } from '../src/main/services/sqlite'
import { migrateSchema } from '../src/main/services/db'

describe('database schema migration', () => {
  it('replays a version-1 database whose codec column was already added', () => {
    const db = openSqlite(':memory:')
    try {
      db.exec('CREATE TABLE assets (id INTEGER PRIMARY KEY, codec TEXT)')
      db.pragma('user_version = 1')

      expect(() => migrateSchema(db)).not.toThrow()
      const columns = (db.pragma('table_info(assets)') as { name: string }[]).map((column) => column.name)
      expect(columns).toContain('codec')
      expect(columns).toContain('fps')
      expect(columns).toContain('source_index_id')
      expect(columns).toContain('folder_path')
      expect(columns).toContain('page_count')
      expect(columns).toContain('sheet_count')
      expect(columns).toContain('slide_count')
      expect(columns).toContain('text_encoding')
      expect(columns).toContain('phash')
      expect(db.pragma('user_version', { simple: true })).toBe(10)
      /* 库内库迁移失败时 scopeFor 回退到全局库,软删除墓碑表必须在这里也存在 */
      expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'deleted_folders'").get()).toBeDefined()
    } finally {
      db.close()
    }
  })
})
