import { describe, expect, it } from 'vitest'
import { classifyReconcileMiss } from '../src/main/services/reconcile'

describe('startup reconcile classification', () => {
  it('keeps rows whose file is still on disk', () => {
    expect(classifyReconcileMiss(null)).toBe('keep')
  })

  it('deletes only rows whose file is confirmed gone', () => {
    expect(classifyReconcileMiss({ code: 'ENOENT' })).toBe('delete')
  })

  it('marks missing instead of deleting on permission or lock errors', () => {
    expect(classifyReconcileMiss({ code: 'EACCES' })).toBe('missing')
    expect(classifyReconcileMiss({ code: 'EPERM' })).toBe('missing')
    expect(classifyReconcileMiss({ code: 'EBUSY' })).toBe('missing')
    expect(classifyReconcileMiss({})).toBe('missing')
  })
})
