export type LocalInferenceInstallPhase =
  | 'venv'
  | 'pip'
  | 'torch'
  | 'packages'
  | 'verify'
  | 'done'
  | 'error'

export interface LocalInferenceProgressPayload {
  phase: LocalInferenceInstallPhase
  message: string
  percent?: number
}

export type LocalInferenceRuntimeStatus = 'missing' | 'installing' | 'installed' | 'error'

export interface LocalInferenceRuntimeView {
  status: LocalInferenceRuntimeStatus
  dir: string
  sizeBytes: number
  cuda: boolean
  torch?: string
  transformers?: string
  device?: string
  message?: string
}

export type LocalInferenceActionResult =
  | { ok: true; view: LocalInferenceRuntimeView }
  | { ok: false; error: string }

export interface LocalInferenceCancelResult {
  ok: boolean
  error?: string
}
