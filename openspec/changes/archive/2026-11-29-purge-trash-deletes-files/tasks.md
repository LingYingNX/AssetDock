## 1. 磁盘删除与失败保留

- [x] 1.1 在 `libResolve` 增加库内文件删除：越界/目录拒绝，文件不存在视为成功
- [x] 1.2 `assets:purge` / `assets:emptyTrash` 先删磁盘原文件，再清数据库行、缩略图与文档预览；删不掉的行保留记录并返回失败数

## 2. 回收站交互

- [x] 2.1 回收站「彻底删除」去掉确认框
- [x] 2.2 清空回收站确认文案与按钮文案改为会删除磁盘文件

## 3. 测试与校验

- [x] 3.1 `tests/libraryConsistency.test.ts` 覆盖库内删除、缺失文件、Junction 越界不删
- [x] 3.2 `tests/uiStore.test.ts` 覆盖彻底删除不确认、清空确认取消不请求、确认文案
- [x] 3.3 运行 `npm run test -- tests/libraryConsistency.test.ts tests/uiStore.test.ts`
- [x] 3.4 运行 `npm run typecheck`
