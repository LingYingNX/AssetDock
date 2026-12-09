import { dialog, ipcMain, shell } from 'electron'
import type { LocalModelId } from '../../shared/localModels'
import { send } from '../events'
import {
  cancelLocalModelDownload,
  ensureLocalModelsDir,
  getLocalModelsView,
  setLocalDefault,
  setLocalModelsDir,
  setLocalSource,
  startLocalModelDownload
} from '../services/localModels'
import { win } from './context'

export function registerLocalModelsIpc(): void {
  ipcMain.handle('localModels:get', () => getLocalModelsView())
  ipcMain.handle('localModels:download', (_e, id: LocalModelId) =>
    startLocalModelDownload(id, (progress) => send('localModels:progress', progress))
  )
  ipcMain.handle('localModels:cancel', (_e, id: LocalModelId) => cancelLocalModelDownload(id))
  ipcMain.handle('localModels:setDefault', (_e, value: unknown) => setLocalDefault(value))
  ipcMain.handle('localModels:setSource', (_e, value: unknown) => setLocalSource(value))
  ipcMain.handle('localModels:pickDir', async () => {
    const w = win()
    if (!w) return { ok: false, error: '窗口不可用' }
    const result = await dialog.showOpenDialog(w, {
      properties: ['openDirectory', 'createDirectory']
    })
    if (result.canceled || !result.filePaths[0]) {
      return { ok: true, view: await getLocalModelsView(), canceled: true }
    }
    return setLocalModelsDir(result.filePaths[0])
  })
  ipcMain.handle('localModels:openDir', async () => {
    try {
      const dir = await ensureLocalModelsDir()
      const error = await shell.openPath(dir)
      return error ? { ok: false, error } : { ok: true }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : '无法打开模型目录' }
    }
  })
}
