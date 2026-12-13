import path from 'node:path'

export const ROOT_DIR = path.resolve(import.meta.dirname, '../..')

export const SCRIPT_PATH = path.join(
  ROOT_DIR,
  'skills/pr-attachments/scripts/pr-attachments.mjs',
)

export const CANARY = 'SECRET-CANARY-5be21f08'

export const SHA = 'a'.repeat(40)

// ── Helper module, loaded in-process ───────────────────────────────────────

export interface UrlResult {
  readonly url: string
  readonly status: string
  readonly http_status: number | null
  readonly attempts: number
  readonly retryable: boolean
}

export interface VerifyReport {
  readonly schema_version: number
  readonly operation: string
  readonly result: string
  readonly checked: number
  readonly passed: number
  readonly waited_s: number
  readonly retryable: boolean
  readonly resume_at?: number
  readonly results: readonly UrlResult[]
  readonly failed: readonly UrlResult[]
  readonly error?: string
  readonly usage?: string
}

export interface Probe {
  reads: number
  cancels: number
}

// ── The same code against a real HTTP server, under real node ──────────────

export interface Stub {
  readonly origin: string
  readonly hits: Map<string, number>
  readonly close: () => Promise<void>
}
