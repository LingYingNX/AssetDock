## 1. 主进程批量清理

- [x] 1.1 批量删除库内文件：根路径只解析一次，32 个一批并发，越界/目录拒绝，缺失视为成功
- [x] 1.2 清空回收站/彻底删除推送 `assets:purge-progress`（已完成/总数/操作名）
- [x] 1.3 只对文档清理预览目录，缩略图引用检查改为分批一次查询

## 2. 渲染层进度与局部更新

- [x] 2.1 复用悬浮进度浮层显示回收站清理进度，按帧合并，迟到事件忽略
- [x] 2.2 成功清空/彻底删除后从当前素材集合移除已清理项并同步缓存；失败或部分失败回读

## 3. 验证

- [x] 3.1 扩展 `tests/libraryConsistency.test.ts`、`tests/uiStore.test.ts`，覆盖批量删除进度、局部移除与进度清理
- [x] 3.2 运行 `npm run test -- tests/libraryConsistency.test.ts tests/uiStore.test.ts tests/thumbsDb.test.ts`
- [x] 3.3 运行 `npm run typecheck`
- [x] 3.4 运行 `npm run build`
