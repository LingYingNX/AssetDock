# Design

## Context

`folders:trash` 目前只写 `deleted_folders` 墓碑，磁盘与素材行原地保留；回收站「已删除的文件夹」与 Ctrl+Z 都依赖墓碑。空文件夹没有素材可回退，用户不希望它们进入回收站。

## Goals / Non-Goals

**Goals:**

- 0 文件文件夹删除即永久删除，不出现在回收站、不进撤销栈。
- 不误删任何文件：目录树里出现文件/符号链接就回退软删除。

**Non-Goals:**

- 不改回收站里已存在的空文件夹条目（仍可恢复）。
- 不改含文件文件夹的软删除、恢复与撤销语义。

## Decisions

### 1. 永久删除的判定

`folders:trash` 对每个路径同时要求：

- 该路径下没有未删除素材行（`assets` 按 `rel_path` 前缀计数为 0）。
- 没有该路径或其子目录的 `deleted_folders` 墓碑（否则恢复链会断）。
- 磁盘目录树里没有任何文件：`folders.ts` 的 `treeHasNoFiles` 递归检查，符号链接按文件处理；读不到目录按非空处理。

三项都满足才调用 `removeFileFreeLibraryFolder` 永久删除。

### 2. 只删除空目录，不吞文件

删除用自底向上的非递归 `rmdir`：每个子目录先递归处理，任一层出现文件就返回 `false` 并中止。即使判定后到删除前有文件写进来，`rmdir` 也会因目录非空失败，不会删除文件。失败时回退到软删除。

### 3. 派生状态清理

永久删除后重新 `listLibraryFolders`，用剩余物理目录 `pruneFolderStyles` 并重算 `folder_orders`，再 `invalidateFolderList`；不写墓碑。

### 4. 渲染层分流

`folders:trash` 返回 `{ paths, permanentPaths }`；store 用两者合并清理本地目录/素材目录链，只对 `paths` 追加 `folderUndoStack`，永久删除提示「已永久删除空文件夹」且不显示 Ctrl+Z。

## Risks

- 删除与文件创建存在毫秒级竞态：只做 `rmdir`，出现文件即失败回退软删除，不会发生文件丢失。
- 永久删除不可恢复；判定要求目录树完全无文件且无墓碑子目录，符合用户对“空文件夹”的预期。
