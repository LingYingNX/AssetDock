# Proposal

## Why

回收站已经是删除的缓冲层，用户再次执行「彻底删除」时却只清掉数据库记录，磁盘原文件仍在库文件夹里。界面显示已删除、磁盘却还在，与「彻底删除」的预期不符。用户要求回收站内再次删除直接删除磁盘原文件，并且这个入口不再弹确认框。

## What Changes

- `assets:purge` 与 `assets:emptyTrash` 先删除库根内的磁盘原文件，删除成功（或文件本就不存在）后才清除数据库行、缩略图与文档预览缓存。
- 文件删除失败的行保留数据库记录，避免文件留在盘上却被墓碑挡住、界面再也看不到；界面提示失败条数并回读。
- 回收站的「彻底删除」不再二次确认；「清空回收站」保留确认，文案改为会删除磁盘原文件。
- 清理只经 `removeFileWithinRoot`，越界路径与目录一律不删。

## Capabilities

### Modified Capabilities

- `asset-store`: 回收站彻底删除与清空回收站的磁盘文件语义、确认规则和失败保留规则。

## Impact

- 主进程：`src/main/services/libResolve.ts`、`src/main/ipc/assets.ts`
- 预加载桥：`src/preload/index.ts`
- 渲染层：`src/renderer/src/store/ui.ts`、`src/renderer/src/components/Grid.tsx`
- 测试：`tests/libraryConsistency.test.ts`、`tests/uiStore.test.ts`
