import { ipcMain } from 'electron'
import type { ModelListInput, ModelSettingsInput, ModelTestInput } from '../../shared/modelSettings'
import {
  clearModelApiKey,
  getModelSettings,
  listModelSettings,
  saveModelSettings,
  setTagWeight,
  testModelConnection
} from '../services/modelSettings'

export function registerModelSettingsIpc(): void {
  ipcMain.handle('modelSettings:get', () => getModelSettings())
  ipcMain.handle('modelSettings:save', (_e, input: ModelSettingsInput) => {
    if (!input || typeof input !== 'object') return { ok: false, error: '参数无效' }
    return saveModelSettings(input)
  })
  ipcMain.handle('modelSettings:clearKey', () => clearModelApiKey())
  ipcMain.handle('modelSettings:setTagWeight', (_e, value: unknown) => setTagWeight(value))
  ipcMain.handle('modelSettings:listModels', (_e, input: ModelListInput) => {
    if (!input || typeof input !== 'object') return { ok: false, message: '参数无效' }
    return listModelSettings(input)
  })
  ipcMain.handle('modelSettings:test', (_e, input: ModelTestInput) => {
    if (!input || typeof input !== 'object') return { ok: false, message: '参数无效' }
    return testModelConnection(input)
  })
}
