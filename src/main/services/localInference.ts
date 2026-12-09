import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { constants } from 'node:fs'
import { access, mkdir, readdir, readFile, rm, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import type { LocalModelId } from '../../shared/localModels'
import { writeFileAtomically } from './cacheFiles'
import type {
  LocalInferenceActionResult,
  LocalInferenceCancelResult,
  LocalInferenceInstallPhase,
  LocalInferenceProgressPayload,
  LocalInferenceRuntimeView
} from '../../shared/localInference'
import { getLocalModelsDir, localModelDir, migrateLegacyModelsDir } from './localModels'

const MARKER = 'runtime.json'
const READY_TIMEOUT_MS = 5 * 60_000
const INFER_TIMEOUT_MS = 5 * 60_000
const TORCH_INDEX = 'https://download.pytorch.org/whl/cu124'

interface RuntimeMarker {
  version: 1
  torch: string
  transformers: string
  cuda: boolean
  device?: string
  sizeBytes: number
  installedAt: string
}

interface RuntimePaths {
  dir: string
  venv: string
  python: string
  marker: string
}

interface SystemPython {
  cmd: string
  args: string[]
}

let installActive = false
/** 安装启动中标志:installActive 要等读取状态后才赋值,双击时靠它同步挡住第二次调用。 */
let installStarting = false
let installProcess: ChildProcess | null = null
let installMessage = ''
let installError = ''

let worker: WorkerHandle | null = null
let inferenceQueue: Promise<unknown> = Promise.resolve()

interface WorkerHandle {
  modelId: LocalModelId
  modelDir: string
  child: ChildProcessWithoutNullStreams
  ready: Promise<void>
  pending: {
    resolve: (text: string) => void
    reject: (error: Error) => void
    timer: NodeJS.Timeout
  } | null
  stderr: string
  buffer: string
}

const WORKER_SCRIPT = `
import sys, os, json
os.environ.setdefault('HF_HUB_OFFLINE', '1')
os.environ.setdefault('TRANSFORMERS_OFFLINE', '1')
import torch
from PIL import Image
from transformers import AutoProcessor

def send(tag, payload):
    print(tag + json.dumps(payload), flush=True)

model_dir = sys.argv[1]
processor = AutoProcessor.from_pretrained(model_dir, local_files_only=True)
device = 'cuda' if torch.cuda.is_available() else 'cpu'
dtype = torch.float16 if device == 'cuda' else torch.float32
errors = []
model = None
try:
    from transformers import AutoModelForImageTextToText
    model = AutoModelForImageTextToText.from_pretrained(
        model_dir, torch_dtype=dtype, device_map='auto', local_files_only=True,
        attn_implementation='eager'
    )
except Exception as exc:
    errors.append(str(exc))
    try:
        from transformers import AutoModelForVision2Seq
        model = AutoModelForVision2Seq.from_pretrained(
            model_dir, torch_dtype=dtype, device_map='auto', local_files_only=True,
            attn_implementation='eager'
        )
    except Exception as exc2:
        send('@@ERROR@@', {'fatal': str(exc2) or str(exc)})
        sys.exit(1)
model.eval()
send('@@READY@@', {'device': device})

for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    try:
        req = json.loads(line)
        image = Image.open(req['image']).convert('RGB')
        messages = [{'role': 'user', 'content': [
            {'type': 'image'},
            {'type': 'text', 'text': req['prompt']}
        ]}]
        if hasattr(processor, 'apply_chat_template'):
            text = processor.apply_chat_template(messages, add_generation_prompt=True)
        else:
            text = '<|im_start|>user\\n<image>\\n' + req['prompt'] + '<|im_end|>\\n<|im_start|>assistant\\n'
        inputs = processor(text=text, images=[image], return_tensors='pt')
        inputs = {k: (v.to(model.device) if hasattr(v, 'to') else v) for k, v in inputs.items()}
        with torch.no_grad():
            out = model.generate(**inputs, max_new_tokens=160, do_sample=False)
        length = inputs['input_ids'].shape[1]
        result = processor.batch_decode(out[:, length:], skip_special_tokens=True)[0].strip()
        send('@@RESULT@@', {'text': result})
    except Exception as exc:
        send('@@ERROR@@', {'error': str(exc)})
`.trim()

const VERIFY_SCRIPT = [
  'import json, torch, transformers',
  'print(json.dumps({',
  '  "torch": torch.__version__,',
  '  "transformers": transformers.__version__,',
  '  "cuda": torch.cuda.is_available(),',
  '  "device": torch.cuda.get_device_name(0) if torch.cuda.is_available() else ""',
  '}))'
].join('\n')

function baseEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    PYTHONUTF8: '1',
    PYTHONUNBUFFERED: '1',
    PIP_DISABLE_PIP_VERSION_CHECK: '1',
    PIP_NO_INPUT: '1',
    PIP_NO_COLOR: '1',
    ...extra
  }
}

function runtimePaths(modelsDir: string): RuntimePaths {
  const root = resolve(modelsDir)
  const dir = resolve(join(root, '.runtime'))
  const rel = relative(root, dir)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new Error('推理运行时目录无效')
  const venv = join(dir, 'venv')
  return {
    dir,
    venv,
    python: join(venv, 'Scripts', 'python.exe'),
    marker: join(dir, MARKER)
  }
}

async function currentPaths(): Promise<RuntimePaths> {
  await migrateLegacyModelsDir()
  return runtimePaths(getLocalModelsDir())
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path, constants.F_OK)
    return true
  } catch {
    return false
  }
}

function killTree(child: ChildProcess): void {
  if (child.pid == null) return
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore'
      })
      return
    } catch {
      // fall through to child.kill
    }
  }
  try {
    child.kill('SIGKILL')
  } catch {
    // already exited
  }
}

function runCapture(cmd: string, args: string[], timeoutMs = 15_000): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(cmd, args, { windowsHide: true, env: baseEnv() })
    let stdout = ''
    let stderr = ''
    let settled = false
    const finish = (error: Error | null): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error) reject(error)
      else resolvePromise(stdout)
    }
    const timer = setTimeout(() => {
      killTree(child)
      finish(new Error('命令执行超时'))
    }, timeoutMs)
    child.stdout.on('data', (data) => { stdout += data.toString() })
    child.stderr.on('data', (data) => { stderr += data.toString() })
    child.on('error', (error) => finish(error))
    child.on('close', (code) => {
      if (code === 0) finish(null)
      else finish(new Error(stderr.trim() || `退出码 ${code ?? '未知'}`))
    })
  })
}

async function findSystemPython(): Promise<SystemPython | null> {
  const candidates: SystemPython[] = []
  if (process.env.MEDIAHUB_PYTHON) candidates.push({ cmd: process.env.MEDIAHUB_PYTHON, args: [] })
  candidates.push({ cmd: 'py', args: ['-3'] })
  candidates.push({ cmd: 'python', args: [] })
  const windir = process.env.WINDIR ?? 'C:\\Windows'
  candidates.push({ cmd: join(windir, 'py.exe'), args: ['-3'] })
  const localAppData = process.env.LOCALAPPDATA
  if (localAppData) {
    for (const version of ['Python312', 'Python311', 'Python310']) {
      candidates.push({ cmd: join(localAppData, 'Programs', 'Python', version, 'python.exe'), args: [] })
    }
  }
  for (const candidate of candidates) {
    try {
      const version = await runCapture(
        candidate.cmd,
        [...candidate.args, '-c', 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}")'],
        10_000
      )
      const [major, minor] = version.trim().split('.').map(Number)
      if (major === 3 && minor >= 10 && minor <= 12) return candidate
    } catch {
      // try next candidate
    }
  }
  return null
}

function parseMarker(raw: string): RuntimeMarker | null {
  try {
    const value = JSON.parse(raw) as Partial<RuntimeMarker>
    if (value.version !== 1) return null
    if (typeof value.torch !== 'string' || typeof value.transformers !== 'string') return null
    if (typeof value.cuda !== 'boolean' || typeof value.sizeBytes !== 'number') return null
    return {
      version: 1,
      torch: value.torch,
      transformers: value.transformers,
      cuda: value.cuda,
      device: typeof value.device === 'string' ? value.device : undefined,
      sizeBytes: value.sizeBytes,
      installedAt: typeof value.installedAt === 'string' ? value.installedAt : new Date().toISOString()
    }
  } catch {
    return null
  }
}

async function dirSize(dir: string): Promise<number> {
  let total = 0
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return 0
  }
  for (const entry of entries) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) total += await dirSize(path)
    else if (entry.isFile()) total += (await stat(path).catch(() => null))?.size ?? 0
  }
  return total
}

function viewError(message: string, dir: string): LocalInferenceRuntimeView {
  return { status: 'error', dir, sizeBytes: 0, cuda: false, message }
}

export async function getLocalInferenceView(): Promise<LocalInferenceRuntimeView> {
  const paths = await currentPaths()
  if (installActive) {
    return {
      status: 'installing',
      dir: paths.dir,
      sizeBytes: 0,
      cuda: false,
      message: installMessage || '正在安装本地推理运行时…'
    }
  }
  if (installError) return viewError(installError, paths.dir)
  const raw = await readFile(paths.marker, 'utf8').catch(() => null)
  const marker = raw ? parseMarker(raw) : null
  if (marker && await fileExists(paths.python)) {
    return {
      status: 'installed',
      dir: paths.dir,
      sizeBytes: marker.sizeBytes,
      cuda: marker.cuda,
      torch: marker.torch,
      transformers: marker.transformers,
      device: marker.device
    }
  }
  return { status: 'missing', dir: paths.dir, sizeBytes: 0, cuda: false }
}

function parsePercent(text: string): number | undefined {
  const matches = [...text.matchAll(/(\d{1,3})%/g)]
  if (matches.length === 0) return undefined
  const value = Number(matches[matches.length - 1][1])
  return Number.isFinite(value) ? Math.min(100, value) : undefined
}

function runInstallStep(
  cmd: string,
  args: string[],
  phase: LocalInferenceInstallPhase,
  message: string,
  onProgress: (progress: LocalInferenceProgressPayload) => void,
  tmpDir: string,
  readPercent = false
): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(cmd, args, {
      windowsHide: true,
      env: baseEnv({
        TMP: tmpDir,
        TEMP: tmpDir,
        PIP_CACHE_DIR: join(tmpDir, 'pip-cache')
      })
    })
    installProcess = child
    let stdout = ''
    let stderr = ''
    let lastEmit = 0
    const emit = (text: string): void => {
      if (!readPercent) return
      const now = Date.now()
      if (now - lastEmit < 250) return
      lastEmit = now
      const percent = parsePercent(text)
      if (percent == null) return
      onProgress({ phase, message: `${message} · ${percent}%`, percent })
    }
    child.stdout.on('data', (data) => {
      const text = data.toString()
      stdout += text
      emit(text)
    })
    child.stderr.on('data', (data) => {
      const text = data.toString()
      stderr += text
      if (stderr.length > 20_000) stderr = stderr.slice(-20_000)
      emit(text)
    })
    child.on('error', (error) => {
      installProcess = null
      reject(error)
    })
    child.on('close', (code) => {
      installProcess = null
      if (code === 0) resolvePromise(stdout)
      else reject(new Error(stderr.trim().split(/\r?\n/).slice(-3).join('\n') || `退出码 ${code ?? '未知'}`))
    })
  })
}

export async function installLocalInference(
  onProgress: (progress: LocalInferenceProgressPayload) => void
): Promise<LocalInferenceActionResult> {
  if (installActive || installStarting) return { ok: false, error: '正在安装本地推理运行时' }
  installStarting = true
  installError = ''
  installMessage = '准备安装本地推理运行时…'
  let tmpDir: string | null = null
  try {
    const existing = await getLocalInferenceView()
    if (existing.status === 'installed') return { ok: true, view: existing }
    const paths = await currentPaths()
    installActive = true
    tmpDir = join(paths.dir, 'tmp')
    const report = (progress: LocalInferenceProgressPayload): void => {
      installMessage = progress.message
      onProgress(progress)
    }

    await mkdir(paths.dir, { recursive: true })
    await rm(tmpDir, { recursive: true, force: true })
    await mkdir(tmpDir, { recursive: true })

    /* 上次失败留下的 venv 里已有 torch 等大包:能复用就复用,pip 只补缺失的包,
       否则一次网络中断就要从头再下 5GB。venv 损坏(无 pip)时才重建。 */
    let reuseVenv = await fileExists(paths.python)
    if (reuseVenv) {
      reuseVenv = await runCapture(paths.python, ['-m', 'pip', '--version'], 20_000)
        .then(() => true, () => false)
    }
    if (!reuseVenv) {
      await rm(paths.venv, { recursive: true, force: true })
      const python = await findSystemPython()
      if (!python) {
        const message = '未找到 Python 3；请先安装 Python 3.10–3.12 并加入 PATH'
        installError = installMessage = message
        report({ phase: 'error', message })
        return { ok: false, error: message }
      }
      report({ phase: 'venv', message: '创建 Python 运行环境…' })
      await runInstallStep(python.cmd, [...python.args, '-m', 'venv', paths.venv], 'venv', '创建 Python 运行环境…', report, tmpDir)
    } else {
      report({ phase: 'venv', message: '复用已有的 Python 运行环境…' })
    }

    report({ phase: 'pip', message: '更新 pip…' })
    await runInstallStep(paths.python, ['-m', 'pip', 'install', '--upgrade', 'pip'], 'pip', '更新 pip…', report, tmpDir)

    report({ phase: 'torch', message: '下载 PyTorch CUDA（约 4–5GB）…' })
    await runInstallStep(
      paths.python,
      ['-m', 'pip', 'install', '--no-cache-dir', 'torch', 'torchvision', '--index-url', TORCH_INDEX],
      'torch',
      '下载 PyTorch CUDA（约 4–5GB）…',
      report,
      tmpDir,
      true
    )

    report({ phase: 'packages', message: '安装 transformers 与图像处理依赖…' })
    await runInstallStep(
      paths.python,
      ['-m', 'pip', 'install', '--no-cache-dir', 'transformers', 'accelerate', 'safetensors', 'pillow'],
      'packages',
      '安装 transformers 与图像处理依赖…',
      report,
      tmpDir,
      true
    )

    report({ phase: 'verify', message: '验证 CUDA…' })
    const verifyOut = await runCapture(paths.python, ['-c', VERIFY_SCRIPT], 120_000)
    const line = verifyOut.split(/\r?\n/).reverse().find((item) => item.trim().startsWith('{'))
    if (!line) throw new Error('运行时验证失败：没有返回版本信息')
    const info = JSON.parse(line) as {
      torch?: unknown
      transformers?: unknown
      cuda?: unknown
      device?: unknown
    }
    if (typeof info.torch !== 'string' || typeof info.transformers !== 'string') {
      throw new Error('运行时验证失败：版本信息无效')
    }
    const marker: RuntimeMarker = {
      version: 1,
      torch: info.torch,
      transformers: info.transformers,
      cuda: info.cuda === true,
      device: typeof info.device === 'string' ? info.device : undefined,
      sizeBytes: await dirSize(paths.venv),
      installedAt: new Date().toISOString()
    }
    await writeFileAtomically(paths.marker, JSON.stringify(marker, null, 2))
    installMessage = ''
    report({
      phase: 'done',
      message: marker.cuda
        ? `CUDA 运行时安装完成${marker.device ? `（${marker.device}）` : ''}`
        : '运行时安装完成，但 CUDA 不可用，将使用 CPU'
    })
    installActive = false
    installMessage = ''
    return { ok: true, view: await getLocalInferenceView() }
  } catch (error) {
    const message = installError === '已取消安装'
      ? installError
      : error instanceof Error ? error.message : '安装本地推理运行时失败'
    installError = installMessage = message
    onProgress({ phase: 'error', message })
    return { ok: false, error: message }
  } finally {
    if (tmpDir) await rm(tmpDir, { recursive: true, force: true }).catch(() => {})
    installActive = false
    installStarting = false
    installProcess = null
  }
}

export function cancelLocalInferenceInstall(): LocalInferenceCancelResult {
  if (!installProcess) return { ok: false, error: '没有正在进行的安装' }
  installError = '已取消安装'
  killTree(installProcess)
  return { ok: true }
}

export function stopLocalInference(): void {
  if (!worker) return
  const current = worker
  worker = null
  if (current.pending) {
    clearTimeout(current.pending.timer)
    current.pending.reject(new Error('本地推理已停止'))
    current.pending = null
  }
  killTree(current.child)
}

async function ensureWorker(modelId: LocalModelId, modelDir: string): Promise<WorkerHandle> {
  if (worker && worker.modelId === modelId && worker.modelDir === modelDir && !worker.child.killed) {
    await worker.ready
    return worker
  }
  stopLocalInference()
  const paths = await currentPaths()
  if (!(await fileExists(paths.python))) throw new Error('本地推理运行时未安装')
  const child = spawn(paths.python, ['-c', WORKER_SCRIPT, modelDir], {
    windowsHide: true,
    env: baseEnv({
      HF_HUB_OFFLINE: '1',
      TRANSFORMERS_OFFLINE: '1',
      TOKENIZERS_PARALLELISM: 'false'
    })
  })
  const handle: WorkerHandle = {
    modelId,
    modelDir,
    child,
    ready: Promise.resolve(),
    pending: null,
    stderr: '',
    buffer: ''
  }
  worker = handle
  let readyResolve: (() => void) | null = null
  let readyReject: ((error: Error) => void) | null = null
  handle.ready = new Promise<void>((resolvePromise, reject) => {
    readyResolve = resolvePromise
    readyReject = reject
  })
  const readyTimer = setTimeout(() => {
    readyReject?.(new Error('本地模型加载超时'))
    stopLocalInference()
  }, READY_TIMEOUT_MS)

  const settle = (error: Error | null): void => {
    clearTimeout(readyTimer)
    if (error) readyReject?.(error)
    else readyResolve?.()
    readyResolve = null
    readyReject = null
  }

  const onLine = (line: string): void => {
    if (line.startsWith('@@READY@@')) {
      settle(null)
      return
    }
    if (line.startsWith('@@ERROR@@')) {
      let message = '本地模型加载失败'
      try {
        const payload = JSON.parse(line.slice('@@ERROR@@'.length)) as { fatal?: unknown; error?: unknown }
        if (typeof payload.fatal === 'string') message = payload.fatal
        else if (typeof payload.error === 'string') message = payload.error
      } catch {
        // keep default
      }
      if (readyResolve) settle(new Error(message))
      if (handle.pending) {
        const pending = handle.pending
        handle.pending = null
        clearTimeout(pending.timer)
        pending.reject(new Error(message))
      }
      return
    }
    if (line.startsWith('@@RESULT@@')) {
      const pending = handle.pending
      if (!pending) return
      handle.pending = null
      clearTimeout(pending.timer)
      try {
        const payload = JSON.parse(line.slice('@@RESULT@@'.length)) as { text?: unknown }
        if (typeof payload.text === 'string') pending.resolve(payload.text)
        else pending.reject(new Error('本地模型没有返回文本'))
      } catch {
        pending.reject(new Error('本地模型返回格式无效'))
      }
    }
  }

  child.stdout.on('data', (data) => {
    handle.buffer += data.toString()
    let index = handle.buffer.indexOf('\n')
    while (index >= 0) {
      const line = handle.buffer.slice(0, index).replace(/\r$/, '')
      handle.buffer = handle.buffer.slice(index + 1)
      onLine(line)
      index = handle.buffer.indexOf('\n')
    }
  })
  child.stderr.on('data', (data) => {
    handle.stderr = (handle.stderr + data.toString()).slice(-12_000)
  })
  child.on('error', (error) => {
    settle(error)
  })
  child.on('close', (code) => {
    if (worker === handle) worker = null
    clearTimeout(readyTimer)
    const message = handle.stderr.trim().split(/\r?\n/).slice(-3).join('\n') || `本地推理进程退出（${code ?? '未知'}）`
    if (readyReject) settle(new Error(message))
    if (handle.pending) {
      const pending = handle.pending
      handle.pending = null
      clearTimeout(pending.timer)
      pending.reject(new Error(message))
    }
  })
  await handle.ready
  return handle
}

function requestWorker(handle: WorkerHandle, image: string, prompt: string): Promise<string> {
  if (handle.pending) return Promise.reject(new Error('上一张图片仍在推理'))
  return new Promise((resolvePromise, reject) => {
    const timer = setTimeout(() => {
      if (handle.pending) {
        handle.pending = null
        reject(new Error('本地模型推理超时'))
        stopLocalInference()
      }
    }, INFER_TIMEOUT_MS)
    handle.pending = { resolve: resolvePromise, reject, timer }
    handle.child.stdin.write(`${JSON.stringify({ image, prompt })}\n`, (error) => {
      if (!error) return
      const pending = handle.pending
      handle.pending = null
      if (pending) {
        clearTimeout(pending.timer)
        pending.reject(error)
      }
    })
  })
}

async function runLocalImageTags(
  imagePath: string,
  modelId: LocalModelId,
  prompt: string
): Promise<{ ok: true; text: string; model: LocalModelId } | { ok: false; error: string }> {
  const runtime = await getLocalInferenceView()
  if (runtime.status !== 'installed') {
    return { ok: false, error: '本地推理运行时未安装；请在模型设置里下载 CUDA 推理运行时' }
  }
  const modelDir = await localModelDir(modelId)
  if (!modelDir) return { ok: false, error: '本地模型未下载完成；请先在模型设置里下载模型' }
  try {
    const handle = await ensureWorker(modelId, modelDir)
    const text = await requestWorker(handle, imagePath, prompt)
    if (!text) return { ok: false, error: '本地模型没有返回文本' }
    return { ok: true, text, model: modelId }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : '本地模型推理失败' }
  }
}

export function inferLocalImageTags(
  imagePath: string,
  modelId: LocalModelId,
  prompt: string
): Promise<{ ok: true; text: string; model: LocalModelId } | { ok: false; error: string }> {
  const run = inferenceQueue.then(() => runLocalImageTags(imagePath, modelId, prompt))
  inferenceQueue = run.catch(() => {})
  return run
}

export function stopLocalInferenceOnQuit(): void {
  stopLocalInference()
  if (installProcess) killTree(installProcess)
}
