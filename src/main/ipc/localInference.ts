import { ipcMain, shell } from 'electron'
import { mkdir } from 'node:fs/promises'
import { send } from '../events'
import {
  cancelLocalInferenceInstall,
  getLocalInferenceView,
  installLocalInference
} from '../services/localInference'

export function registerLocalInferenceIpc(): void {
  ipcMain.handle('localInference:get', () => getLocalInferenceView())
  ipcMain.handle('localInference:install', () =>
    installLocalInference((progress) => send('localInference:progress', progress))
  )
  ipcMain.handle('localInference:cancel', () => cancelLocalInferenceInstall())
  ipcMain.handle('localInference:openDir', async () => {
    const view = await getLocalInferenceView()
    try {
      await mkdir(view.dir, { recursive: true })
      const error = await shell.openPath(view.dir)
      return error ? { ok: false, error } : { ok: true }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : '无法打开运行时目录' }
    }
  })
}
