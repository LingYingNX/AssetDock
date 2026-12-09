export type LocalModelId = 'smolvlm-anime-caption' | 'qwen3-vl-2b' | 'qwen3-vl-4b'
export type LocalModelStatus = 'missing' | 'partial' | 'downloading' | 'installed' | 'error'
export type LocalModelSource = 'huggingface' | 'hf-mirror'
export type LocalModelsDefault = 'cloud' | LocalModelId

export interface LocalModelFile {
  path: string
  size: number
}

export interface LocalModelDefinition {
  id: LocalModelId
  name: string
  description: string
  repo: string
  revision: string
  files: LocalModelFile[]
  sizeBytes: number
}

export interface LocalModelInfo {
  id: LocalModelId
  name: string
  description: string
  repo: string
  sizeBytes: number
  status: LocalModelStatus
  downloadedBytes: number
  speedBytesPerSecond: number
  error?: string
}

export interface LocalModelsView {
  dir: string
  defaultModel: LocalModelsDefault
  source: LocalModelSource
  freeBytes: number
  models: LocalModelInfo[]
}

export interface LocalModelProgressPayload {
  id: LocalModelId
  status: LocalModelStatus
  downloadedBytes: number
  totalBytes: number
  speedBytesPerSecond: number
  file?: string
  error?: string
}

export type LocalModelActionResult = { ok: true } | { ok: false; error: string }
export type LocalModelsViewResult =
  | { ok: true; view: LocalModelsView; canceled?: boolean }
  | { ok: false; error: string }

export const LOCAL_MODEL_SOURCES: { value: LocalModelSource; label: string; host: string }[] = [
  { value: 'huggingface', label: 'HuggingFace 官方', host: 'https://huggingface.co' },
  { value: 'hf-mirror', label: 'hf-mirror 镜像', host: 'https://hf-mirror.com' }
]

export function isLocalModelId(value: unknown): value is LocalModelId {
  return value === 'smolvlm-anime-caption' || value === 'qwen3-vl-2b' || value === 'qwen3-vl-4b'
}

export function isLocalModelSource(value: unknown): value is LocalModelSource {
  return value === 'huggingface' || value === 'hf-mirror'
}

export function localModelSourceHost(source: LocalModelSource): string {
  return LOCAL_MODEL_SOURCES.find((item) => item.value === source)?.host ?? LOCAL_MODEL_SOURCES[0].host
}

function withSize(def: Omit<LocalModelDefinition, 'sizeBytes'>): LocalModelDefinition {
  return {
    ...def,
    sizeBytes: def.files.reduce((sum, file) => sum + file.size, 0)
  }
}

/* HuggingFace commit 固定到当前版本，避免上游更新后文件清单与尺寸漂移。
   只列运行时需要的文件：README、示例脚本、训练状态和展示图不下载。 */
export const LOCAL_MODEL_DEFINITIONS: LocalModelDefinition[] = [
  withSize({
    id: 'smolvlm-anime-caption',
    name: 'SmolVLM-500M-anime-caption-v0.2',
    description: '轻量动漫图片描述模型，适合快速反推标签。',
    repo: 'Andres77872/SmolVLM-500M-anime-caption-v0.2',
    revision: '30b5f2f137ed28c7c9ab14b4b95f1367cc3440fc',
    files: [
      { path: 'added_tokens.json', size: 1053 },
      { path: 'chat_template.json', size: 424 },
      { path: 'config.json', size: 7335 },
      { path: 'generation_config.json', size: 132 },
      { path: 'model.safetensors', size: 1015025832 },
      { path: 'preprocessor_config.json', size: 486 },
      { path: 'processor_config.json', size: 68 },
      { path: 'special_tokens_map.json', size: 1069 },
      { path: 'tokenizer.json', size: 3530226 },
      { path: 'tokenizer_config.json', size: 11060 },
      { path: 'vocab.json', size: 800662 }
    ]
  }),
  withSize({
    id: 'qwen3-vl-2b',
    name: 'Qwen3-VL-2B-Instruct',
    description: '2B 级通用多模态模型，中文反推与画面理解更均衡，适合 8GB 显存。',
    repo: 'Qwen/Qwen3-VL-2B-Instruct',
    revision: '89644892e4d85e24eaac8bacfd4f463576704203',
    files: [
      { path: 'chat_template.json', size: 5502 },
      { path: 'config.json', size: 1505 },
      { path: 'generation_config.json', size: 269 },
      { path: 'merges.txt', size: 1671839 },
      { path: 'model.safetensors', size: 4255140312 },
      { path: 'preprocessor_config.json', size: 390 },
      { path: 'tokenizer.json', size: 7032403 },
      { path: 'tokenizer_config.json', size: 10868 },
      { path: 'video_preprocessor_config.json', size: 385 },
      { path: 'vocab.json', size: 2776833 }
    ]
  }),
  withSize({
    id: 'qwen3-vl-4b',
    name: 'Qwen3-VL-4B-Instruct',
    description: '4B 级高质量多模态模型，细节更完整；8GB 显存会部分 CPU offload。',
    repo: 'Qwen/Qwen3-VL-4B-Instruct',
    revision: 'ebb281ec70b05090aa6165b016eac8ec08e71b17',
    files: [
      { path: 'chat_template.json', size: 5502 },
      { path: 'config.json', size: 1505 },
      { path: 'generation_config.json', size: 269 },
      { path: 'merges.txt', size: 1671839 },
      { path: 'model-00001-of-00002.safetensors', size: 4967229296 },
      { path: 'model-00002-of-00002.safetensors', size: 3908490048 },
      { path: 'model.safetensors.index.json', size: 64742 },
      { path: 'preprocessor_config.json', size: 390 },
      { path: 'tokenizer.json', size: 7032403 },
      { path: 'tokenizer_config.json', size: 10868 },
      { path: 'video_preprocessor_config.json', size: 385 },
      { path: 'vocab.json', size: 2776833 }
    ]
  })
]

export function localModelById(id: LocalModelId): LocalModelDefinition | null {
  return LOCAL_MODEL_DEFINITIONS.find((model) => model.id === id) ?? null
}
