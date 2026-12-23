# Tasks

- [x] 1.1 `folders.ts`:新增 `removeFileFreeLibraryFolder`（递归确认无文件 + 自底向上非递归 rmdir，遇文件中止）
- [x] 1.2 `folders:trash`:按“无素材行 + 无墓碑子目录 + 磁盘无文件”分流；永久删除清理文件夹样式/排序并失效目录缓存；返回 `permanentPaths`
- [x] 1.3 `preload` 与 store：`paths`/`permanentPaths` 合并清理，仅软删除进撤销栈；永久删除提示不带 Ctrl+Z
- [x] 2.1 `tests/folders.test.ts`:空目录树永久删除；含文件目录树拒绝删除且文件保留
- [x] 2.2 完整 `npm run test`(91 个文件全过)、`npm run typecheck`、`npm run build` 通过;
      隔离实例经 CDP 调用 `folders.create` / `folders.trash` / `folders.deleted` 实测:
      空文件夹(含空子目录)返回 `paths:[]`、`permanentPaths:["未命名"]`,磁盘目录删除、
      回收站列表为空;含 `keep.txt` 的文件夹返回 `paths:["未命名"]`、`permanentPaths:[]`,
      磁盘文件保留、回收站出现该目录
