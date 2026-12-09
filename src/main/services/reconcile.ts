/** 启动对账:扫描没产出时,按第二次 stat 的结果决定这一行的处理。 */
export type ReconcileMissAction = 'keep' | 'delete' | 'missing'

/**
 * - `keep`:stat 成功,文件仍在磁盘上,只是本次扫描没读到,行保持原样。
 * - `delete`:ENOENT,文件确实已不在,按外部删除清理。
 * - `missing`:其它 stat 失败(权限/占用/离线),只能保守地标缺失,不删记录。
 */
export function classifyReconcileMiss(error: { code?: string } | null): ReconcileMissAction {
  if (!error) return 'keep'
  return error.code === 'ENOENT' ? 'delete' : 'missing'
}
