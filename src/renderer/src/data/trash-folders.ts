/**
 * 回收站「已删除的文件夹」的纯视图逻辑。
 * 删除时间来自 SQLite 的 `datetime('now')`，是 UTC 文本（`YYYY-MM-DD HH:MM:SS`），
 * 直接交给 Date 会被当成本地时间，东八区会差 8 小时。
 */
export function deletedFolderIso(raw: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(String(raw ?? '').trim())
  if (!match) return null
  return `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}Z`
}

/**
 * 同一路径被删两次只会留一条墓碑（主键去重），但父目录和子目录各自删除时
 * 会出现两条记录。列表里两条都保留：它们各自独立恢复，子目录恢复时父级墓碑
 * 是否一并摘除由主进程决定并回传。
 */
export function sortDeletedFolders<T extends { path: string }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => a.path.localeCompare(b.path, 'zh-CN'))
}
