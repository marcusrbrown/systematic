/**
 * What a diagnostic is, apart from how a host shows it: the line to write, how
 * much it matters and which problem it is about. See "Diagnostics" in the
 * `AGENTS.md` beside this file. Imports nothing from a host.
 */
import path from 'node:path'

/**
 * - `fixable`: the person can change something to stop it.
 * - `degraded`: a feature stopped working for a reason the person did not choose.
 * - `none`: any other diagnostic.
 */
export type DiagnosticClass = 'fixable' | 'degraded' | 'none'

/** Which problem a diagnostic is about. Never rendered text or error text. */
export interface DiagnosticIdentity {
  /** A stable name for the diagnostic, independent of its wording. */
  readonly kind: string
  /** The setting or name involved. */
  readonly subject: string
  /** The real path of the config file that declared it, when there is one. */
  readonly file?: string
}

/** What an emit site says about a line it writes. */
export interface DiagnosticNotice {
  readonly noticeClass: DiagnosticClass
  readonly identity: DiagnosticIdentity
  /**
   * Short text for a toast, given only when the line cut to a toast's length
   * would lose the name involved or the remedy. The printed line is unaffected.
   */
  readonly toast?: string
}

/** A diagnostic as a sink holds it: the full line and its notice. */
export interface Diagnostic extends DiagnosticNotice {
  readonly line: string
}

export type DiagnosticReporter = (
  line: string,
  notice: DiagnosticNotice,
) => void

export function diagnosticNotice(
  noticeClass: DiagnosticClass,
  kind: string,
  subject: string,
  file?: string,
  toast?: string,
): DiagnosticNotice {
  return {
    noticeClass,
    identity: { kind, subject, ...(file !== undefined && { file }) },
    ...(toast !== undefined && { toast }),
  }
}

/**
 * Hand a line to `report`, or `print` it when there is no reporter. A reporter
 * that throws is dropped: reporting never fails the work that raised the line.
 */
export function emitDiagnostic(
  report: DiagnosticReporter | undefined,
  print: (line: string) => void,
  line: string,
  notice: DiagnosticNotice,
): void {
  if (report === undefined) {
    print(line)
    return
  }
  try {
    report(line, notice)
  } catch {
    // Dropped, and never reported through the same reporter.
  }
}

/** What makes two diagnostics the same problem, for one project directory. */
export function diagnosticKey(
  identity: DiagnosticIdentity,
  projectDirectory: string,
): string {
  return JSON.stringify([
    identity.kind,
    identity.subject,
    identity.file ?? null,
    path.resolve(projectDirectory),
  ])
}

/** The most distinct problems one process remembers. */
export const MAX_CLAIMED_DIAGNOSTICS = 500

/**
 * The claims live on `globalThis` under a registered symbol, because a module
 * loaded twice holds two copies of any module-level value.
 */
const CLAIMS_KEY = Symbol.for('systematic.diagnostics.claimed')

function claimedKeys(): Set<string> {
  const existing: unknown = Reflect.get(globalThis, CLAIMS_KEY)
  if (existing instanceof Set) return existing
  const created = new Set<string>()
  Reflect.set(globalThis, CLAIMS_KEY, created)
  return created
}

/**
 * True the first time this process asks about a problem in a project
 * directory. Once `MAX_CLAIMED_DIAGNOSTICS` problems are remembered, a new one
 * is never claimed.
 */
export function claimDiagnostic(
  identity: DiagnosticIdentity,
  projectDirectory: string,
): boolean {
  const claimed = claimedKeys()
  const key = diagnosticKey(identity, projectDirectory)
  if (claimed.has(key) || claimed.size >= MAX_CLAIMED_DIAGNOSTICS) return false
  claimed.add(key)
  return true
}

/** Let a problem be claimed again: what it was claimed for never happened. */
export function releaseDiagnostic(
  identity: DiagnosticIdentity,
  projectDirectory: string,
): void {
  claimedKeys().delete(diagnosticKey(identity, projectDirectory))
}

/** Forget every claim. For tests. */
export function resetDiagnosticClaims(): void {
  Reflect.deleteProperty(globalThis, CLAIMS_KEY)
}
