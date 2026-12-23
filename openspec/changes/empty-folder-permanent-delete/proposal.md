# Proposal

## Why

导航栏删除文件夹目前一律软删除：写 `deleted_folders` 墓碑，文件夹留在磁盘并出现在回收站「已删除的文件夹」。用户经常删除 0 文件的空文件夹（截图里一长串「未命名」），这些空壳没有可恢复的内容，堆在回收站里只是噪声。用户要求：文件为 0 的文件夹删除时直接永久删除，不进回收站。

## What Changes

- 删除文件夹时先判断：磁盘目录树里没有任何文件、没有未删除素材行、且没有已删除子目录 → 直接从磁盘永久删除目录树。
- 永久删除不写 `deleted_folders` 墓碑、不进 Ctrl+Z 撤销栈，并清掉该路径的文件夹样式与排序。
- 其它情况（含文件、素材行、已删除子目录、读不到目录）保持现有软删除语义。
- 回收站提示与删除提示区分「已永久删除空文件夹」与可撤销的软删除。

## Capabilities

### Modified Capabilities

- `menus-shortcuts`:文件夹删除按内容分流——空文件夹永久删除，其余仍软删除。

## Impact

- `src/main/services/folders.ts`:新增 `removeFileFreeLibraryFolder`（递归确认无文件 + 自底向上非递归 rmdir，遇文件立即中止）。
- `src/main/ipc/assets.ts`:`folders:trash` 分流并返回 `permanentPaths`，永久删除后清理文件夹样式/排序缓存。
- `src/preload/index.ts`、`src/renderer/src/store/ui.ts`:返回类型、状态清理、撤销栈与提示适配。
- 无数据库结构改动；`tests/folders.test.ts` 覆盖空树删除与含文件拒绝。
