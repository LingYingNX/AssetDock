# Proposal

## Why

清空回收站没有进度反馈，大库上看起来像卡住。当前实现逐条 `await` 删除磁盘原文件，每删一个都重新解析一次库根真实路径；删除后还对每一行（包括图片、视频）尝试清理文档预览目录。清空成功后渲染层又分页重读整个素材库，2 万项素材要几十次 IPC 往返。用户感知的慢主要来自这三段，不是索引写入本身。

## What Changes

- 主进程按 32 个一批并发删除库内文件，库根真实路径只解析一次，并通过 `assets:purge-progress` 推送已完成/总数。
- 只对 `type = 'document'` 的已清理项删除文档预览目录，文档预览删除也分批并发。
- 缩略图“是否仍被存活素材引用”改为分批一次查询，不再每个指纹查一次数据库。
- 清空回收站/彻底删除成功后，渲染层直接从当前素材集合移除已清理项并同步缓存，不再全量分页重读；部分失败或请求失败仍回读。
- 复用现有悬浮进度浮层显示「正在清空回收站 / 正在彻底删除」，进度事件合帧，迟到的进度不会把已撤下的条重新挂回来。

## Capabilities

### Modified Capabilities

- `renderer-responsiveness`: 增加回收站清理的进度反馈与大库局部更新要求。

## Impact

- 主进程：`src/main/services/libResolve.ts`、`src/main/services/thumbs.ts`、`src/main/ipc/assets.ts`
- 共享事件：`src/shared/types.ts`
- 渲染层：`src/renderer/src/App.tsx`、`src/renderer/src/store/ui.ts`、`src/renderer/src/components/ThumbProgress.tsx`
- 测试：`tests/libraryConsistency.test.ts`、`tests/uiStore.test.ts`、`tests/thumbsDb.test.ts`
