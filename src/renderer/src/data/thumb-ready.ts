/**
 * 缩略图完成通知：主进程每生成一张就发一次。
 *
 * 状态量会随库规模增长到几万条。若把它塞进全局 store，每来一张都要复制
 * 整个状态对象，缩略图预热期间 set 次数越多、对象越大，主线程就越卡。
 * 这里改用指纹索引的订阅表：只有正显示这张图的卡片会被唤醒。
 */
const ready = new Set<string>()
const listeners = new Map<string, Set<() => void>>()
const MAX_READY = 50000

export function isThumbReady(fingerprint: string): boolean {
  return fingerprint !== '' && ready.has(fingerprint)
}

export function markThumbReady(fingerprint: string): void {
  if (fingerprint === '' || ready.has(fingerprint)) return
  if (ready.size >= MAX_READY) ready.clear()
  ready.add(fingerprint)
  const waiting = listeners.get(fingerprint)
  if (!waiting) return
  for (const notify of waiting) notify()
}

export function subscribeThumbReady(fingerprint: string, notify: () => void): () => void {
  if (fingerprint === '') return () => {}
  let waiting = listeners.get(fingerprint)
  if (!waiting) listeners.set(fingerprint, (waiting = new Set()))
  waiting.add(notify)
  return () => {
    waiting.delete(notify)
    if (waiting.size === 0) listeners.delete(fingerprint)
  }
}
