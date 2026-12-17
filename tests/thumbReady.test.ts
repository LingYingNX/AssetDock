import { describe, expect, it, vi } from 'vitest'

const load = async (): Promise<typeof import('../src/renderer/src/data/thumb-ready')> => {
  vi.resetModules()
  return import('../src/renderer/src/data/thumb-ready')
}

describe('thumb-ready notifications', () => {
  it('notifies only the subscribers of the finished fingerprint', async () => {
    const { markThumbReady, subscribeThumbReady } = await load()
    const first = vi.fn()
    const second = vi.fn()
    subscribeThumbReady('a', first)
    subscribeThumbReady('b', second)

    markThumbReady('a')

    expect(first).toHaveBeenCalledTimes(1)
    expect(second).not.toHaveBeenCalled()
  })

  it('stops notifying after unsubscribe', async () => {
    const { markThumbReady, subscribeThumbReady } = await load()
    const notify = vi.fn()
    const stop = subscribeThumbReady('a', notify)

    stop()
    markThumbReady('a')

    expect(notify).not.toHaveBeenCalled()
  })

  it('keeps the ready flag and does not fire twice for the same fingerprint', async () => {
    const { isThumbReady, markThumbReady, subscribeThumbReady } = await load()
    const notify = vi.fn()
    subscribeThumbReady('a', notify)

    markThumbReady('a')
    markThumbReady('a')

    expect(isThumbReady('a')).toBe(true)
    expect(notify).toHaveBeenCalledTimes(1)
  })
})
