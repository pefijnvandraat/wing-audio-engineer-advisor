/**
 * Client for the Music Universe 3D separation backend (FastAPI + Demucs).
 * All endpoints live under /api and are proxied by Vite in development.
 */

export type JobStatus = 'queued' | 'processing' | 'completed' | 'failed' | 'cancelled'

export interface StemDto {
  name: string
  kind: string
  label: string
  url: string
}

export interface FoldedStemDto {
  name: string
  into: string
  reason: string
}

export interface TrackDto {
  id: string
  filename: string
  title: string
  status: JobStatus
  progress: number
  stage: string
  model: string
  duration: number | null
  sample_rate: number | null
  stems: StemDto[]
  folded: FoldedStemDto[]
  error: string | null
  cached: boolean
  created_at: string
  processing_seconds: number | null
}

export interface ModelDto {
  id: string
  label: string
  stems: string[]
  description: string
}

export interface HealthDto {
  status: string
  device: string
  device_name: string
  demucs_available: boolean
  ffmpeg_available: boolean
  models: ModelDto[]
  default_model: string
  max_upload_mb: number
  supported_extensions: string[]
  /** Missing on services older than the live modes. */
  live_ai?: LiveAiHealth
  bridge?: BridgeHealth
}

export interface LiveAiHealth {
  available: boolean
  model: string
  model_label: string
  reason: string | null
}

export interface BridgeHealth {
  available: boolean
  reason: string | null
  simulated: boolean
  asio: boolean
  host_apis: string[]
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

const API_BASE = '/api'

async function readError(response: Response): Promise<ApiError> {
  let message = `The separation service answered with an error (${response.status}).`
  try {
    const body = (await response.json()) as { detail?: unknown }
    if (typeof body.detail === 'string') message = body.detail
  } catch {
    // Non-JSON error body: keep the generic message.
  }
  return new ApiError(message, response.status)
}

async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, { signal })
  if (!response.ok) throw await readError(response)
  return (await response.json()) as T
}

/** Returns null when the backend cannot be reached within the timeout. */
export async function getHealth(timeoutMs = 3000): Promise<HealthDto | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(`${API_BASE}/health`, { signal: controller.signal })
    if (!response.ok) return null
    const body = (await response.json()) as HealthDto
    return body.status === 'ok' ? body : null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

export function getTrack(id: string, signal?: AbortSignal): Promise<TrackDto> {
  return getJson<TrackDto>(`/tracks/${encodeURIComponent(id)}`, signal)
}

export function listTracks(signal?: AbortSignal): Promise<TrackDto[]> {
  return getJson<TrackDto[]>('/tracks', signal)
}

export async function cancelTrack(id: string): Promise<void> {
  await fetch(`${API_BASE}/tracks/${encodeURIComponent(id)}/cancel`, { method: 'POST' })
}

/** Uploads a file (with upload progress) and returns the created or cached track. */
export function uploadTrack(
  file: File,
  model: string,
  onProgress: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<TrackDto> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    const form = new FormData()
    form.append('file', file, file.name)
    form.append('model', model)
    xhr.open('POST', `${API_BASE}/tracks`)
    xhr.responseType = 'json'
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total)
    }
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(xhr.response as TrackDto)
      } else {
        const detail = (xhr.response as { detail?: unknown } | null)?.detail
        const message =
          typeof detail === 'string' ? detail : `Upload failed (the service answered ${xhr.status}).`
        reject(new ApiError(message, xhr.status))
      }
    }
    xhr.onerror = () => reject(new ApiError('Upload failed: the separation service could not be reached.', 0))
    xhr.onabort = () => reject(new DOMException('Upload cancelled', 'AbortError'))
    signal?.addEventListener('abort', () => xhr.abort(), { once: true })
    xhr.send(form)
  })
}

/** Downloads a stem with progress reporting. */
export async function downloadStem(
  url: string,
  onProgress: (loaded: number, total: number) => void,
  signal?: AbortSignal,
): Promise<ArrayBuffer> {
  const response = await fetch(url, { signal })
  if (!response.ok) throw await readError(response)
  const total = Number(response.headers.get('Content-Length') ?? 0)
  if (!response.body) {
    const buffer = await response.arrayBuffer()
    onProgress(buffer.byteLength, buffer.byteLength)
    return buffer
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let loaded = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    loaded += value.byteLength
    onProgress(loaded, total || loaded)
  }
  const out = new Uint8Array(loaded)
  let offset = 0
  for (const c of chunks) {
    out.set(c, offset)
    offset += c.byteLength
  }
  return out.buffer
}
