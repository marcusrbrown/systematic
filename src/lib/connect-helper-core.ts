/**
 * The deterministic core of the `ce:connect` helper: the rule index, the
 * checks that decide which model-proposed candidates are published, the
 * coverage check, the deterministic "already recorded" test and the digest.
 *
 * Import rule: node builtins, `frontmatter.ts` (js-yaml only), and the
 * `connect-evidence.ts` and `connect-state.ts` modules. The `ce:connect` helper
 * bundles this module, so it must never import zod, `config.ts` or
 * `config-schema.ts`.
 *
 * Trust: the researcher is a model reading documents other people wrote, so a
 * candidate is a proposal and nothing more. A candidate is published only when
 * every path names a tracked, contained file of an allowed project, every
 * fingerprint equals the hash taken when the run began, every excerpt appears
 * verbatim in the file that is cited, every code citation still holds, and the
 * rule id is one the index issued. Text in a candidate is never read as an
 * instruction: it is length-capped, stripped of control characters and
 * rendered as quoted evidence.
 */

import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  CONNECT_BOUNDS,
  type ContainedRead,
  checkCitation,
  containsIdentifier,
  type InventoryFile,
  type InventoryRole,
  readContainedFile,
  UNSAFE_PATH_CHARACTER,
} from './connect-evidence.js'
import { type PinNote, renderPinsLine } from './connect-pins.js'
import type {
  CandidateRecord,
  CoverageRecord,
  Ledger,
} from './connect-state.js'
import { parseFrontmatter } from './frontmatter.js'

// ── State root ──────────────────────────────────────────────────────────────

/**
 * Where run state lives: `systematic/connect` under an absolute, non-empty
 * `XDG_STATE_HOME`, else under `~/.local/state`. A relative `XDG_STATE_HOME`
 * is ignored, as the XDG specification says.
 */
export function resolveStateRoot(
  env: Readonly<Record<string, string | undefined>>,
  homeDir: string,
): string {
  const xdg = env.XDG_STATE_HOME
  const base =
    xdg !== undefined && xdg !== '' && path.isAbsolute(xdg)
      ? xdg
      : path.join(homeDir, '.local', 'state')
  return path.join(base, 'systematic', 'connect')
}

// ── Names and ids ───────────────────────────────────────────────────────────

const MAX_PROJECT_NAME = 100

/** A short, stable key for a project, from its main-root identity. */
export function projectKey(mainRoot: string): string {
  return createHash('sha256')
    .update(`connect-project-v1\0${mainRoot}`)
    .digest('hex')
    .slice(0, 12)
}

/** The directory name of a project, reduced to characters that survive a citation. */
export function projectName(mainRoot: string): string {
  const base = path.basename(mainRoot).replace(/[^A-Za-z0-9._-]+/g, '-')
  const trimmed = base.replace(/^[^A-Za-z0-9]+/, '').slice(0, MAX_PROJECT_NAME)
  return trimmed === '' ? 'project' : trimmed
}

/**
 * The id of a rule: one learning in one project. It depends on the project and
 * the path only, never on the content, so a changed file keeps its id and
 * reopens its ledger entry instead of making a new one.
 */
export function ruleIdFor(mainRoot: string, relPath: string): string {
  const digest = createHash('sha256')
    .update(`connect-rule-v1\0${mainRoot}\0${relPath}`)
    .digest('hex')
  return `rule-${digest.slice(0, 16)}`
}

// ── Rule index ──────────────────────────────────────────────────────────────

/** Characters kept from one section of a learning. */
export const SECTION_TEXT_CAP = 2000
const MAX_APPLIES_WHEN_ITEMS = 10
const MAX_APPLIES_WHEN_LENGTH = 300
const MAX_TITLE_LENGTH = 200

export interface RuleSection {
  readonly text: string
  /** 1-based line of the heading in the file. */
  readonly startLine: number
  readonly endLine: number
  readonly truncated: boolean
}

export type RuleMissing = 'applies_when' | 'guidance' | 'prevention'

export interface RuleEntry {
  readonly id: string
  /** The project's main root. */
  readonly project: string
  readonly path: string
  readonly sha256: string
  readonly title?: string
  readonly appliesWhen: readonly string[]
  readonly guidance?: RuleSection
  readonly prevention?: RuleSection
  readonly missing: readonly RuleMissing[]
  /** The frontmatter did not parse. The sections are still read. */
  readonly parseError: boolean
}

export interface RuleSource {
  readonly project: string
  readonly path: string
  readonly sha256: string
}

interface Heading {
  readonly level: number
  readonly title: string
  readonly line: number
}

const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/
const FENCE_LINE = /^\s{0,3}(`{3,}|~{3,})/

function trimmedOrUndefined(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed.slice(0, max)
}

function readAppliesWhen(value: unknown): string[] {
  const items = Array.isArray(value) ? (value as unknown[]) : [value]
  const out: string[] = []
  for (const item of items) {
    const text = trimmedOrUndefined(item, MAX_APPLIES_WHEN_LENGTH)
    if (text !== undefined) out.push(text)
    if (out.length >= MAX_APPLIES_WHEN_ITEMS) break
  }
  return out
}

/** Headings outside fenced code, with 1-based file line numbers. */
function findHeadings(lines: readonly string[], firstLine: number): Heading[] {
  const headings: Heading[] = []
  let fence: string | undefined
  lines.forEach((text, index) => {
    const fenceMatch = FENCE_LINE.exec(text)
    if (fenceMatch?.[1] !== undefined) {
      const marker = fenceMatch[1]
      if (fence === undefined) fence = marker
      else if (marker[0] === fence[0] && marker.length >= fence.length) {
        fence = undefined
      }
      return
    }
    if (fence !== undefined) return
    const match = HEADING.exec(text)
    if (match?.[1] !== undefined && match[2] !== undefined) {
      headings.push({
        level: match[1].length,
        title: match[2],
        line: firstLine + index,
      })
    }
  })
  return headings
}

function readSection(
  lines: readonly string[],
  headings: readonly Heading[],
  firstLine: number,
  name: 'guidance' | 'prevention',
): RuleSection | undefined {
  const at = headings.findIndex((heading) =>
    new RegExp(`^${name}\\b`, 'i').test(heading.title),
  )
  const heading = headings[at]
  if (heading === undefined) return undefined
  const next = headings
    .slice(at + 1)
    .find((candidate) => candidate.level <= heading.level)
  const endLine =
    next === undefined ? firstLine + lines.length - 1 : next.line - 1
  const text = lines
    .slice(heading.line - firstLine + 1, endLine - firstLine + 1)
    .join('\n')
    .trim()
  if (text === '') return undefined
  return {
    text: text.slice(0, SECTION_TEXT_CAP),
    startLine: heading.line,
    endLine,
    truncated: text.length > SECTION_TEXT_CAP,
  }
}

/**
 * Index one learning: its title, `applies_when`, and the Guidance and
 * Prevention sections with their line bounds. What is missing and a
 * frontmatter parse error are reported, never hidden.
 */
export function extractRule(text: string, source: RuleSource): RuleEntry {
  const parsed = parseFrontmatter(text)
  const data: Record<string, unknown> = parsed.parseError ? {} : parsed.data
  const title = trimmedOrUndefined(data.title, MAX_TITLE_LENGTH)
  const appliesWhen =
    data.applies_when === undefined ? [] : readAppliesWhen(data.applies_when)

  const bodyOffset = parsed.hadFrontmatter
    ? text.split('\n').length - parsed.body.split('\n').length
    : 0
  const firstLine = bodyOffset + 1
  const lines = parsed.body.split('\n')
  const headings = findHeadings(lines, firstLine)
  const guidance = readSection(lines, headings, firstLine, 'guidance')
  const prevention = readSection(lines, headings, firstLine, 'prevention')

  const missing: RuleMissing[] = []
  if (appliesWhen.length === 0) missing.push('applies_when')
  if (guidance === undefined) missing.push('guidance')
  if (prevention === undefined) missing.push('prevention')

  return {
    id: ruleIdFor(source.project, source.path),
    project: source.project,
    path: source.path,
    sha256: source.sha256,
    ...(title === undefined ? {} : { title }),
    appliesWhen,
    ...(guidance === undefined ? {} : { guidance }),
    ...(prevention === undefined ? {} : { prevention }),
    missing,
    parseError: parsed.parseError,
  }
}

// ── Provenance ──────────────────────────────────────────────────────────────

export interface ProvenanceCite {
  /** The cited project's name, as `projectName` makes it. */
  readonly project: string
  readonly path: string
  readonly fingerprint: string
}

export interface ProvenanceIndexEntry {
  /** The main root of the project whose learning this is. */
  readonly project: string
  /** The learning's path in that project. */
  readonly path: string
  readonly cites: readonly ProvenanceCite[]
  readonly ruleIds: readonly string[]
}

const MAX_PROVENANCE_ITEMS = 200

const PROVENANCE_CITE =
  /(?<![\w./:@-])([A-Za-z0-9][\w.-]{0,99}):((?:[\w@+.-]+\/)*[\w@+.-]+)@([0-9a-f]{64})(?![0-9a-f])/g
const RULE_ID = /\brule-[0-9a-f]{16}\b/g

/** `<project>:<path>@<fingerprint>`: how a learning cites text from another project. */
export function formatProvenanceCitation(
  project: string,
  relPath: string,
  fingerprint: string,
): string {
  return `${project}:${relPath}@${fingerprint}`
}

/** The provenance citations and rule ids a learning's text carries. */
export function scanProvenance(text: string): {
  cites: ProvenanceCite[]
  ruleIds: string[]
} {
  const cites = new Map<string, ProvenanceCite>()
  for (const match of text.matchAll(PROVENANCE_CITE)) {
    const [, project, relPath, fingerprint] = match
    if (project === undefined || relPath === undefined) continue
    if (fingerprint === undefined) continue
    cites.set(`${project}\0${relPath}\0${fingerprint}`, {
      project,
      path: relPath,
      fingerprint,
    })
    if (cites.size >= MAX_PROVENANCE_ITEMS) break
  }
  const ruleIds = [...new Set(text.match(RULE_ID) ?? [])].slice(
    0,
    MAX_PROVENANCE_ITEMS,
  )
  return { cites: [...cites.values()], ruleIds }
}

// ── Batches ─────────────────────────────────────────────────────────────────

export const BATCH_VERSION = 1

const MAX_FAMILY_LENGTH = 120
const MAX_BATCH_RULE_IDS = 500
const MAX_BATCH_PROJECTS = 64
const MAX_BATCH_LIST = 50
const MAX_BATCH_ITEM_LENGTH = 300
/** A `files` entry may be a project root (up to 4,096 characters), a slash and a path. */
const MAX_BATCH_FILE_LENGTH = 4096 + 1 + MAX_BATCH_ITEM_LENGTH
const MAX_BATCH_CANDIDATES = 200

/** One rule family's report: what it covered and what it proposed. */
export interface Batch {
  readonly version: 1
  readonly runId: string
  readonly family: string
  readonly ruleIds: readonly string[]
  /** Main roots of the projects the family read. */
  readonly projects: readonly string[]
  readonly files: readonly string[]
  readonly searches: readonly string[]
  /** False when the family stopped before it covered its rules. */
  readonly complete: boolean
  readonly candidates: readonly unknown[]
}

export type BatchParse =
  | { readonly ok: true; readonly batch: Batch }
  | { readonly ok: false; readonly reason: 'malformed-batch' | 'batch-version' }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const CONTROL = /\p{Cc}|\p{Cf}/u

function stringList(
  value: unknown,
  maxItems: number,
  maxLength: number,
): string[] | undefined {
  if (!Array.isArray(value) || value.length > maxItems) return undefined
  const out: string[] = []
  for (const item of value as unknown[]) {
    if (typeof item !== 'string' || item.length > maxLength) return undefined
    if (CONTROL.test(item)) return undefined
    out.push(item)
  }
  return out
}

/** Parse one batch file. The run id must be the run's own. */
export function parseBatch(text: string, runId: string): BatchParse {
  const malformed = { ok: false, reason: 'malformed-batch' } as const
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return malformed
  }
  if (!isRecord(value)) return malformed
  if (value.version !== undefined && value.version !== BATCH_VERSION) {
    return typeof value.version === 'number'
      ? { ok: false, reason: 'batch-version' }
      : malformed
  }
  if (value.version !== BATCH_VERSION) return malformed
  if (value.runId !== runId) return malformed
  const { family, complete, candidates } = value
  if (
    typeof family !== 'string' ||
    family === '' ||
    family.length > MAX_FAMILY_LENGTH ||
    CONTROL.test(family)
  ) {
    return malformed
  }
  if (typeof complete !== 'boolean') return malformed
  if (!Array.isArray(candidates) || candidates.length > MAX_BATCH_CANDIDATES) {
    return malformed
  }
  const ruleIds = stringList(value.ruleIds, MAX_BATCH_RULE_IDS, 100)
  const projects = stringList(value.projects, MAX_BATCH_PROJECTS, 4096)
  const files = stringList(value.files, MAX_BATCH_LIST, MAX_BATCH_FILE_LENGTH)
  const searches = stringList(
    value.searches,
    MAX_BATCH_LIST,
    MAX_BATCH_ITEM_LENGTH,
  )
  if (
    ruleIds === undefined ||
    projects === undefined ||
    files === undefined ||
    searches === undefined
  ) {
    return malformed
  }
  return {
    ok: true,
    batch: {
      version: BATCH_VERSION,
      runId,
      family,
      ruleIds,
      projects,
      files,
      searches,
      complete,
      candidates: candidates as unknown[],
    },
  }
}

// ── Coverage ────────────────────────────────────────────────────────────────

export interface Coverage {
  /** Indexed rules that no complete batch reported. */
  readonly uncoveredRuleIds: readonly string[]
  /**
   * Rules a complete batch named but none listed the learning of among its
   * files. They are also in `uncoveredRuleIds`; this says why.
   */
  readonly learningUnreadRuleIds: readonly string[]
  /** Allowed projects that no batch reported reading. */
  readonly untouchedProjects: readonly string[]
  /** Families that stopped before covering their rules. */
  readonly incompleteFamilies: readonly string[]
}

export interface CoverageInput {
  readonly ruleIds: readonly string[]
  readonly projects: readonly string[]
  readonly batches: readonly Batch[]
  /**
   * The learning path of each rule, relative to its project. A batch covers a
   * rule only when it lists that path among its files, so a rule whose entry
   * alone was read is not covered. A rule with no path here owes no read.
   */
  readonly learningPaths?: ReadonlyMap<string, string>
  /**
   * The root of the project each rule belongs to. Two projects can hold a
   * learning at one relative path, so with a root a batch's read is the path
   * under that root (`<root>/<path>`), or the bare path when no other project's
   * learning in the run (every rule in `learningPaths`, named by the batch or
   * not) has that path. A rule with no root here is matched on the bare path
   * alone.
   */
  readonly learningProjects?: ReadonlyMap<string, string>
}

/** Whether another project's learning in the run has the relative path `learning`. */
function sharedWithOtherProject(
  input: CoverageInput,
  id: string,
  learning: string,
  root: string,
): boolean {
  for (const [other, path] of input.learningPaths ?? []) {
    if (
      other !== id &&
      path === learning &&
      input.learningProjects?.get(other) !== root
    ) {
      return true
    }
  }
  return false
}

/** Whether a complete batch's `files` show that it read the learning of rule `id`. */
function listsLearning(
  input: CoverageInput,
  listed: ReadonlySet<string>,
  id: string,
): boolean {
  const learning = input.learningPaths?.get(id)
  if (learning === undefined) return true
  const root = input.learningProjects?.get(id)
  if (root === undefined) return listed.has(learning)
  if (listed.has(`${root.replace(/\/+$/, '')}/${learning}`)) return true
  // A bare path is this project's only when no other project's learning in the
  // run has that path: the entry could be a read of that one, as evidence.
  return (
    listed.has(learning) && !sharedWithOtherProject(input, id, learning, root)
  )
}

/**
 * Whether the batches cover what the index issued. A model that is told to
 * report nothing still has to name every rule id in a complete batch and every
 * project it read, so silence cannot pass for a clean scan. A complete batch
 * that names a rule without listing its learning among its files has not read
 * what the code-mismatch test checks, so the rule is held back. The list is
 * the family's own report: it catches a learning that was skipped, not one
 * that was listed and never opened. A run with no rules has nothing to cover.
 */
export function checkCoverage(input: CoverageInput): Coverage {
  const incompleteFamilies = input.batches
    .filter((batch) => !batch.complete)
    .map((batch) => batch.family)
  if (input.ruleIds.length === 0) {
    return {
      uncoveredRuleIds: [],
      learningUnreadRuleIds: [],
      untouchedProjects: [],
      incompleteFamilies,
    }
  }
  const complete = input.batches.filter((batch) => batch.complete)
  const named = new Set(complete.flatMap((batch) => batch.ruleIds))
  const covered = new Set(
    complete.flatMap((batch) => {
      const listed = new Set(batch.files)
      return batch.ruleIds.filter((id) => listsLearning(input, listed, id))
    }),
  )
  const touched = new Set(input.batches.flatMap((batch) => batch.projects))
  return {
    uncoveredRuleIds: input.ruleIds.filter((id) => !covered.has(id)),
    learningUnreadRuleIds: input.ruleIds.filter(
      (id) => named.has(id) && !covered.has(id),
    ),
    untouchedProjects: input.projects.filter((root) => !touched.has(root)),
    incompleteFamilies,
  }
}

// ── Rotation ────────────────────────────────────────────────────────────────

function compareText(a: string, b: string): number {
  if (a < b) return -1
  return a > b ? 1 : 0
}

/**
 * Rules from several projects, one project's rules per round: the first rule
 * of every project, then the second of every project, and so on. Projects are
 * in root order and rules in path order, so the result never depends on the
 * order the index was built in.
 */
function roundRobin(rules: readonly RuleEntry[]): RuleEntry[] {
  const byProject = new Map<string, RuleEntry[]>()
  for (const rule of rules) {
    const list = byProject.get(rule.project)
    if (list === undefined) byProject.set(rule.project, [rule])
    else list.push(rule)
  }
  const lists = [...byProject.entries()]
    .sort(([a], [b]) => compareText(a, b))
    .map(([, list]) => list.sort((a, b) => compareText(a.path, b.path)))
  const out: RuleEntry[] = []
  for (let round = 0; out.length < rules.length; round++) {
    for (const list of lists) {
      const rule = list[round]
      if (rule !== undefined) out.push(rule)
    }
  }
  return out
}

export interface OfferInput {
  readonly rules: readonly RuleEntry[]
  /** The ledger's coverage, of every selection. Only the records of `selection` count. */
  readonly coverage: readonly CoverageRecord[]
  /** The run's selection id; left out, the run has no selection. */
  readonly selection?: string
  /** Rules one run is offered: families per run times rules per family. */
  readonly size: number
  /**
   * Set for a scheduled run: a rule covered at its current hash is offered only
   * when that coverage is at least `afterDays` old at `now`. Left out, every
   * rule can be offered.
   */
  readonly recheck?: { readonly afterDays: number; readonly now: number }
}

/** How a run was offered the index, and where the sweep stood when it began. */
export interface Offer {
  /** Every indexed rule id, in the order they are offered. */
  readonly order: readonly string[]
  /** The first due rules of `order`, up to the slice size: the rules this run covers. */
  readonly offered: readonly string[]
  /** Offered rules that were never covered, or changed since they were. */
  readonly fresh: readonly string[]
  readonly total: number
  /** Indexed rules covered at their current hash when the run began. */
  readonly coveredBefore: number
  readonly sliceSize: number
  /** Rules due when the run began. Set for a run with a recheck window. */
  readonly due?: number
  /** The recheck window of the run, when it has one. */
  readonly recheckAfterDays?: number
}

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * Where a rule stands against its coverage record. The keys sort as the groups
 * are offered: never covered, changed (a group of its own only with a recheck
 * window), then by coverage time. A waiting rule is covered too recently to be
 * offered.
 */
function standingOf(
  rule: RuleEntry,
  found: CoverageRecord | undefined,
  recheck: OfferInput['recheck'],
): { key: string; uncovered: boolean; waiting: boolean } {
  if (found?.hash !== rule.sha256) {
    const changed = recheck !== undefined && found !== undefined
    return { key: changed ? '1' : '0', uncovered: true, waiting: false }
  }
  const waiting =
    recheck !== undefined &&
    recheck.now - Date.parse(found.at) < recheck.afterDays * DAY_MS
  return {
    key: `2${found.at}\u0000${found.runId}`,
    uncovered: false,
    waiting,
  }
}

/**
 * Choose the rules a run covers. Every indexed rule is put in one order:
 * first the rules never covered or changed since they were covered, then the
 * covered rules from the least recently covered run to the most recent. Inside
 * each of those groups the order is round-robin across projects, then by path,
 * so a slice spans projects. The order depends on the index and the coverage
 * records only, never on the model, so repeated runs sweep the whole index
 * and then start over at the oldest. Coverage belongs to a selection: a rule
 * that only another selection covered is not covered here.
 *
 * With a recheck window, the never-covered rules come before the changed ones,
 * and a rule covered at its current hash is offered only once that coverage is
 * the window old. The run is then offered fewer rules than a slice, or none. A
 * coverage time that cannot be read counts as old.
 */
export function planOffer(input: OfferInput): Offer {
  const size = Math.max(1, Math.floor(input.size))
  const covered = new Map(
    input.coverage
      .filter((item) => item.selection === input.selection)
      .map((item) => [item.ruleId, item]),
  )
  const groups = new Map<string, RuleEntry[]>()
  const uncovered = new Set<string>()
  const waiting = new Set<string>()
  let coveredBefore = 0
  for (const rule of input.rules) {
    const standing = standingOf(rule, covered.get(rule.id), input.recheck)
    if (standing.uncovered) uncovered.add(rule.id)
    else coveredBefore++
    if (standing.waiting) waiting.add(rule.id)
    const group = groups.get(standing.key)
    if (group === undefined) groups.set(standing.key, [rule])
    else group.push(rule)
  }
  const ordered = [...groups.entries()]
    .sort(([a], [b]) => compareText(a, b))
    .flatMap(([, rules]) => roundRobin(rules))
  const ids = ordered.map((rule) => rule.id)
  // The rules overview is read from the top in `order`, so every due rule goes
  // ahead of every waiting one, whatever their coverage times sort as.
  const due = ids.filter((id) => !waiting.has(id))
  const order = [...due, ...ids.filter((id) => waiting.has(id))]
  const offered = due.slice(0, size)
  return {
    order,
    offered,
    fresh: offered.filter((id) => uncovered.has(id)),
    total: input.rules.length,
    coveredBefore,
    sliceSize: size,
    ...(input.recheck === undefined
      ? {}
      : { due: due.length, recheckAfterDays: input.recheck.afterDays }),
  }
}

/** Where the sweep over the index stands. */
export interface SweepProgress {
  readonly total: number
  /** Rules covered at their current hash. */
  readonly covered: number
  readonly coveredThisRun: number
  /**
   * Runs of the slice size still needed, about: to cover every rule, or, with a
   * recheck window, until nothing is due.
   */
  readonly runsLeft: number
  /** The recheck window of the run, when it has one. */
  readonly recheckAfterDays?: number
  /** Set when a run with a recheck window found no rule due. */
  readonly nothingDue?: true
}

function runsToCover(remaining: number, sliceSize: number): number {
  return Math.ceil(remaining / Math.max(1, sliceSize))
}

/** The recheck fields of a progress report; none for a run without a window. */
function recheckProgress(
  offer: Pick<Offer, 'due' | 'recheckAfterDays'>,
): Pick<SweepProgress, 'recheckAfterDays' | 'nothingDue'> {
  if (offer.recheckAfterDays === undefined) return {}
  return {
    recheckAfterDays: offer.recheckAfterDays,
    ...(offer.due === 0 ? { nothingDue: true as const } : {}),
  }
}

/** The sweep before a run covers anything. */
export function sweepBefore(
  offer: Pick<
    Offer,
    'total' | 'coveredBefore' | 'sliceSize' | 'due' | 'recheckAfterDays'
  >,
): SweepProgress {
  return {
    total: offer.total,
    covered: offer.coveredBefore,
    coveredThisRun: 0,
    runsLeft: runsToCover(
      offer.due ?? offer.total - offer.coveredBefore,
      offer.sliceSize,
    ),
    ...recheckProgress(offer),
  }
}

/**
 * The sweep after a committed run. A covered rule that was already covered at
 * its current hash is covered this run but adds nothing to the total; an id
 * the run was not offered counts for neither.
 */
export function sweepProgress(
  offer: Pick<
    Offer,
    | 'offered'
    | 'fresh'
    | 'total'
    | 'coveredBefore'
    | 'sliceSize'
    | 'due'
    | 'recheckAfterDays'
  >,
  coveredRuleIds: readonly string[],
): SweepProgress {
  const offered = new Set(offer.offered)
  const fresh = new Set(offer.fresh)
  const now = new Set(coveredRuleIds.filter((id) => offered.has(id)))
  let added = 0
  for (const id of now) if (fresh.has(id)) added++
  const covered = offer.coveredBefore + added
  return {
    total: offer.total,
    covered,
    coveredThisRun: now.size,
    runsLeft: runsToCover(
      offer.due === undefined ? offer.total - covered : offer.due - now.size,
      offer.sliceSize,
    ),
    ...recheckProgress(offer),
  }
}

/** The one-line progress report of the digest header and the publish summary. */
export function renderSweepLine(progress: SweepProgress): string {
  if (progress.total === 0) {
    // A scheduled run over no rule at all still says why no agent ran.
    return progress.nothingDue === true
      ? 'Sweep: no rule is indexed, so nothing was due this run.'
      : ''
  }
  const covered = `Sweep: covered ${progress.covered} of ${progress.total} rules (current hashes);`
  const head = `${covered} this run covered ${progress.coveredThisRun};`
  const runs = progress.runsLeft === 1 ? 'run' : 'runs'
  const left = `${head} about ${progress.runsLeft} ${runs} left`
  const days = progress.recheckAfterDays
  if (days === undefined) {
    return progress.runsLeft === 0
      ? `${head} the sweep is complete, and the next run starts again with the least recently covered rules.`
      : `${left} in the sweep.`
  }
  const again = `A rule is checked again when its learning changes, or ${days} days after it was last covered.`
  if (progress.nothingDue === true) {
    return `${covered} nothing was due this run. ${again}`
  }
  return progress.runsLeft === 0
    ? `${head} nothing else is due. ${again}`
    : `${left} until nothing is due.`
}

// ── Candidates ──────────────────────────────────────────────────────────────

export const CANDIDATE_KINDS = [
  'contradiction',
  'transferable-lesson',
  'code-mismatch',
] as const
export type CandidateKind = (typeof CANDIDATE_KINDS)[number]

export const NEXT_STEPS = [
  'refresh-learning',
  'compound-learning',
  'investigate',
] as const
export type NextStep = (typeof NEXT_STEPS)[number]

/** Why a learning's claim no longer matches the code. */
export const MISMATCH_REASONS = ['stale', 'unscoped'] as const
export type MismatchReason = (typeof MISMATCH_REASONS)[number]

export function isMismatchReason(value: unknown): value is MismatchReason {
  return MISMATCH_REASONS.some((reason) => reason === value)
}

/** Limits on a candidate's fields. */
export const CANDIDATE_LIMITS = Object.freeze({
  title: 160,
  summary: 800,
  note: 400,
  query: 200,
  queries: 8,
  excerptMin: 20,
  excerptMax: 1500,
  symbol: 200,
  sources: 8,
  targetEvidence: 8,
  counterevidence: 8,
  pathLength: 4096,
  spanLines: 400,
})

export interface ProjectFacts {
  /** The main root: the project's identity. */
  readonly root: string
  readonly name: string
  readonly key: string
  /** The files the run's inventory hashed. */
  readonly files: ReadonlyMap<
    string,
    { readonly sha256: string; readonly role: InventoryRole }
  >
}

export function toProjectFacts(
  root: string,
  files: readonly InventoryFile[],
): ProjectFacts {
  return {
    root,
    name: projectName(root),
    key: projectKey(root),
    files: new Map(
      files.map((file) => [
        file.path,
        { sha256: file.sha256, role: file.role },
      ]),
    ),
  }
}

export interface ValidationContext {
  readonly projects: ReadonlyMap<string, ProjectFacts>
  readonly ruleIds: ReadonlySet<string>
}

export interface ValidSource {
  readonly project: string
  readonly projectName: string
  readonly path: string
  readonly fingerprint: string
  readonly excerpt: string
  /** How a learning cites this text: `<project>:<path>@<fingerprint>`. */
  readonly cite: string
  /** The line span the researcher named. Only `code-mismatch` evidence carries one. */
  readonly start?: number
  readonly end?: number
}

export interface ValidTargetEvidence {
  readonly path: string
  readonly start: number
  readonly end: number
  readonly symbol: string
  readonly fingerprint: string
  readonly excerpt: string
}

export interface OverlapCheck {
  readonly queries: readonly string[]
  readonly result: 'none-found' | 'found'
  readonly note?: string
}

export interface ValidCandidate {
  readonly kind: CandidateKind
  readonly ruleId: string
  /** The target project's main root. */
  readonly target: string
  readonly targetName: string
  readonly title: string
  readonly summary: string
  readonly nextStep: NextStep
  /** Why a `code-mismatch` learning is a candidate. Absent for every other kind. */
  readonly reason?: MismatchReason
  readonly overlapCheck: OverlapCheck
  readonly sources: readonly ValidSource[]
  readonly targetEvidence: readonly ValidTargetEvidence[]
  readonly counterevidence: readonly ValidSource[]
}

export type DropReason =
  | 'malformed-candidate'
  | 'unknown-kind'
  | 'unknown-rule-id'
  | 'rule-source-mismatch'
  | 'unknown-project'
  | 'absolute-path'
  | 'path-escape'
  | 'symlink-path'
  | 'untracked-path'
  | 'unsafe-path-character'
  | 'fingerprint-mismatch'
  | 'changed-since-begin'
  | 'excerpt-too-short'
  | 'excerpt-missing'
  | 'excerpt-lacks-symbol'
  | 'excerpt-outside-span'
  | 'citation-not-in-span'
  | 'citation-unchecked'
  | 'text-too-long'
  | 'invalid-text'
  | 'invalid-structure'
  | 'same-project-contradiction'
  | 'duplicate-candidate'
  | 'over-batch-cap'

export type CandidateCheck =
  | { readonly status: 'valid'; readonly candidate: ValidCandidate }
  | {
      readonly status: 'dropped'
      readonly reason: DropReason
      readonly detail?: string
    }
  /** A cited file is gone since the run began. The candidate is held back and the run degrades. */
  | { readonly status: 'unresolved'; readonly missing: readonly string[] }

type Drop = {
  readonly status: 'dropped'
  readonly reason: DropReason
  readonly detail?: string
}

type Unresolved = Extract<CandidateCheck, { status: 'unresolved' }>

/** Either way, checking stops at this candidate. */
type Halt = Drop | Unresolved

function isHalt(value: unknown): value is Halt {
  return (
    isRecord(value) &&
    (value.status === 'dropped' || value.status === 'unresolved')
  )
}

function drop(reason: DropReason, detail?: string): Drop {
  return {
    status: 'dropped',
    reason,
    ...(detail === undefined ? {} : { detail }),
  }
}

function isDrop(value: unknown): value is Drop {
  return isRecord(value) && value.status === 'dropped'
}

const PARAGRAPH_BREAK = /\n\s*\n/
const FINGERPRINT = /^[0-9a-f]{64}$/
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are the point
const EXCERPT_CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]|\p{Cf}/u

/** A one-line field: a string within its cap with no control character. */
function lineField(value: unknown, max: number): string | Drop {
  if (typeof value !== 'string' || value.trim() === '') {
    return drop('malformed-candidate')
  }
  if (value.length > max) return drop('text-too-long')
  return CONTROL.test(value) ? drop('invalid-text') : value
}

/** A one-paragraph field: single line breaks only. */
function paragraphField(value: unknown, max: number): string | Drop {
  if (typeof value !== 'string' || value.trim() === '') {
    return drop('malformed-candidate')
  }
  if (value.length > max) return drop('text-too-long')
  if (PARAGRAPH_BREAK.test(value)) return drop('invalid-text')
  return CONTROL.test(value.replaceAll('\n', ' '))
    ? drop('invalid-text')
    : value
}

function parseOverlap(value: unknown): OverlapCheck | Drop {
  if (!isRecord(value)) return drop('malformed-candidate')
  const { queries, result, note } = value
  if (result !== 'none-found' && result !== 'found') {
    return drop('malformed-candidate')
  }
  if (!Array.isArray(queries)) return drop('malformed-candidate')
  if (queries.length > CANDIDATE_LIMITS.queries) return drop('text-too-long')
  const checked: string[] = []
  for (const query of queries as unknown[]) {
    const line = lineField(query, CANDIDATE_LIMITS.query)
    if (isDrop(line)) return line
    checked.push(line)
  }
  if (note === undefined) return { queries: checked, result }
  const text = paragraphField(note, CANDIDATE_LIMITS.note)
  if (isDrop(text)) return text
  return { queries: checked, result, note: text }
}

export function pathProblem(rel: unknown): DropReason | undefined {
  if (typeof rel !== 'string' || rel === '') return 'malformed-candidate'
  if (rel.length > CANDIDATE_LIMITS.pathLength || CONTROL.test(rel)) {
    return 'malformed-candidate'
  }
  if (path.posix.isAbsolute(rel) || path.win32.isAbsolute(rel)) {
    return 'absolute-path'
  }
  if (rel.includes('\\')) return 'path-escape'
  if (UNSAFE_PATH_CHARACTER.test(rel)) return 'unsafe-path-character'
  const segments = rel.split('/')
  return segments.some((part) => part === '' || part === '.' || part === '..')
    ? 'path-escape'
    : undefined
}

function excerptProblem(excerpt: unknown): DropReason | undefined {
  if (typeof excerpt !== 'string') return 'malformed-candidate'
  if (excerpt.trim().length < CANDIDATE_LIMITS.excerptMin) {
    return 'excerpt-too-short'
  }
  if (excerpt.length > CANDIDATE_LIMITS.excerptMax) return 'text-too-long'
  return EXCERPT_CONTROL.test(excerpt) ? 'invalid-text' : undefined
}

/** A cited file as the researcher wrote it. Every field is checked before use. */
type FileRef = Readonly<Record<string, unknown>>

type Verified =
  | {
      readonly status: 'ok'
      readonly project: ProjectFacts
      readonly path: string
      readonly fingerprint: string
      readonly excerpt: string
      readonly role: InventoryRole
      readonly content: string
    }
  | Halt

/** Why a file the inventory does not list cannot be cited. The read only picks the reason. */
function unlistedReason(project: ProjectFacts, rel: string): Drop {
  const probe = readContainedFile(project.root, rel, { maxBytes: 1 })
  if (probe.kind === 'refused') {
    if (probe.reason === 'symlink') return drop('symlink-path')
    if (probe.reason === 'outside-root') return drop('path-escape')
  }
  return drop('untracked-path')
}

function fingerprintProblem(
  fingerprint: unknown,
  known: string,
): DropReason | undefined {
  if (typeof fingerprint !== 'string' || !FINGERPRINT.test(fingerprint)) {
    return 'fingerprint-mismatch'
  }
  return fingerprint === known ? undefined : 'fingerprint-mismatch'
}

/** The file as it is now, which must still be the file that was hashed. */
function readCurrent(
  project: ProjectFacts,
  rel: string,
  sha256: string,
): string | Drop | Unresolved {
  const read = readContainedFile(project.root, rel)
  if (read.kind === 'refused') {
    if (read.reason === 'missing')
      return { status: 'unresolved', missing: [rel] }
    return drop(
      read.reason === 'symlink' ? 'symlink-path' : 'changed-since-begin',
    )
  }
  return read.sha256 === sha256
    ? read.bytes.toString('utf8')
    : drop('changed-since-begin')
}

/**
 * Check one cited file: the path, the fingerprint against the begin hash, the
 * file as it is now, and the excerpt against that file.
 */
function verifyFile(
  ctx: ValidationContext,
  projectRoot: unknown,
  ref: FileRef,
): Verified {
  if (typeof projectRoot !== 'string') return drop('malformed-candidate')
  const project = ctx.projects.get(projectRoot)
  if (project === undefined) return drop('unknown-project')

  const problem = pathProblem(ref.path)
  if (problem !== undefined) return drop(problem)
  const rel = ref.path as string

  const known = project.files.get(rel)
  if (known === undefined) return unlistedReason(project, rel)

  const fingerprint = fingerprintProblem(ref.fingerprint, known.sha256)
  if (fingerprint !== undefined) return drop(fingerprint)
  const excerptIssue = excerptProblem(ref.excerpt)
  if (excerptIssue !== undefined) return drop(excerptIssue)
  const excerpt = ref.excerpt as string

  const content = readCurrent(project, rel, known.sha256)
  if (typeof content !== 'string') return content
  if (!content.includes(excerpt)) return drop('excerpt-missing')
  return {
    status: 'ok',
    project,
    path: rel,
    fingerprint: known.sha256,
    excerpt,
    role: known.role,
    content,
  }
}

function listOf(value: unknown, max: number): unknown[] | Drop {
  if (value === undefined) return []
  if (!Array.isArray(value)) return drop('malformed-candidate')
  return value.length > max ? drop('invalid-structure') : (value as unknown[])
}

function lines(content: string): string[] {
  const out = content.split('\n')
  if (out.at(-1) === '') out.pop()
  return out
}

function isSpan(start: unknown, end: unknown): start is number {
  return (
    typeof start === 'number' &&
    typeof end === 'number' &&
    Number.isInteger(start) &&
    Number.isInteger(end) &&
    start >= 1 &&
    end >= start &&
    end - start < CANDIDATE_LIMITS.spanLines
  )
}

function validSymbol(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const symbol = value.trim().replace(/\(\)$/, '')
  if (symbol === '' || symbol.length > CANDIDATE_LIMITS.symbol) return undefined
  return /\s/.test(symbol) || CONTROL.test(symbol) ? undefined : symbol
}

/** Whether the lines `start..end` of the verified file contain its excerpt. */
function spanHoldsExcerpt(
  verified: Extract<Verified, { status: 'ok' }>,
  start: number,
  end: number,
): boolean {
  return lines(verified.content)
    .slice(start - 1, end)
    .join('\n')
    .includes(verified.excerpt)
}

function verifyTargetEvidence(
  ctx: ValidationContext,
  target: ProjectFacts,
  raw: unknown,
): ValidTargetEvidence | Halt {
  if (!isRecord(raw)) return drop('malformed-candidate')
  const verified = verifyFile(ctx, target.root, raw)
  if (verified.status !== 'ok') return verified
  const { start, end } = raw
  if (!isSpan(start, end)) return drop('malformed-candidate')
  const symbol = validSymbol(raw.symbol)
  if (symbol === undefined) return drop('malformed-candidate')
  // Held to the span the citation names, not just to the file.
  if (!containsIdentifier(verified.excerpt, symbol)) {
    return drop('excerpt-lacks-symbol')
  }
  const verdict = checkCitation(target.root, {
    path: verified.path,
    start,
    end: end as number,
    symbol,
  })
  if (verdict.verdict === 'not-in-span') {
    return drop(
      'citation-not-in-span',
      verdict.foundElsewhere ? 'found elsewhere' : 'absent from the file',
    )
  }
  if (verdict.verdict === 'unchecked') {
    return drop('citation-unchecked', verdict.reason)
  }
  if (!spanHoldsExcerpt(verified, start, end as number)) {
    return drop('excerpt-outside-span')
  }
  return {
    path: verified.path,
    start,
    end: end as number,
    symbol,
    fingerprint: verified.fingerprint,
    excerpt: verified.excerpt,
  }
}

function toValidSource(
  verified: Extract<Verified, { status: 'ok' }>,
): ValidSource {
  return {
    project: verified.project.root,
    projectName: verified.project.name,
    path: verified.path,
    fingerprint: verified.fingerprint,
    excerpt: verified.excerpt,
    cite: formatProvenanceCitation(
      verified.project.name,
      verified.path,
      verified.fingerprint,
    ),
  }
}

/**
 * Evidence for a `code-mismatch` candidate: any tracked file in any allowed
 * project, held to a span that contains the excerpt. No symbol and no citation
 * check; the helper checks provenance and the researcher judges meaning.
 */
function verifySpanEvidence(
  ctx: ValidationContext,
  item: unknown,
): ValidSource | Halt {
  if (!isRecord(item)) return drop('malformed-candidate')
  const verified = verifyFile(ctx, item.project, item)
  if (verified.status !== 'ok') return verified
  const { start, end } = item
  if (!isSpan(start, end)) return drop('malformed-candidate')
  if (!spanHoldsExcerpt(verified, start, end as number)) {
    return drop('excerpt-outside-span')
  }
  return { ...toValidSource(verified), start, end: end as number }
}

/**
 * A `code-mismatch` candidate names one learning in the target and nothing
 * else of the target's: no target evidence, a reason, and a refresh only when
 * positive evidence rides along.
 */
function mismatchProblem(
  nextStep: NextStep,
  reason: unknown,
  target: string,
  sourceCount: number,
  sourceProjects: ReadonlySet<string>,
  targetEvidenceCount: number,
  evidenceCount: number,
): DropReason | undefined {
  if (!isMismatchReason(reason)) return 'invalid-structure'
  if (sourceCount !== 1 || !sourceProjects.has(target)) {
    return 'invalid-structure'
  }
  if (targetEvidenceCount > 0) return 'invalid-structure'
  if (nextStep === 'compound-learning') return 'invalid-structure'
  return nextStep === 'refresh-learning' && evidenceCount < 1
    ? 'invalid-structure'
    : undefined
}

/**
 * A contradiction pairs the target's learning with another project's. Two
 * learnings of the target alone are that project's own business, not a
 * cross-project connection.
 */
function contradictionProblem(
  nextStep: NextStep,
  target: string,
  sourceCount: number,
  sourceProjects: ReadonlySet<string>,
): DropReason | undefined {
  if (sourceCount < 2 || !sourceProjects.has(target)) return 'invalid-structure'
  if (![...sourceProjects].some((project) => project !== target)) {
    return 'same-project-contradiction'
  }
  return nextStep === 'compound-learning' ? 'invalid-structure' : undefined
}

/** The shape rules that need no file: counts, project relations and the next step. */
function shapeProblem(
  kind: CandidateKind,
  nextStep: NextStep,
  target: string,
  sources: readonly unknown[],
  targetEvidenceCount: number,
  evidenceCount: number,
  reason: unknown,
): DropReason | undefined {
  if (kind !== 'code-mismatch' && reason !== undefined) {
    return 'invalid-structure'
  }
  if (sources.length < 1) return 'invalid-structure'
  const seen = new Set<string>()
  const sourceProjects = new Set<string>()
  for (const source of sources) {
    if (!isRecord(source)) return 'malformed-candidate'
    const key = `${String(source.project)}\0${String(source.path)}`
    if (seen.has(key)) return 'invalid-structure'
    seen.add(key)
    sourceProjects.add(String(source.project))
  }
  if (kind === 'contradiction') {
    return contradictionProblem(
      nextStep,
      target,
      sources.length,
      sourceProjects,
    )
  }
  // Before the transferable-lesson tail: that tail forbids a target-owned
  // source and forbids refresh-learning, which would validate this kind
  // backwards.
  if (kind === 'code-mismatch') {
    return mismatchProblem(
      nextStep,
      reason,
      target,
      sources.length,
      sourceProjects,
      targetEvidenceCount,
      evidenceCount,
    )
  }
  if (sourceProjects.has(target) || targetEvidenceCount < 1) {
    return 'invalid-structure'
  }
  return nextStep === 'refresh-learning' ? 'invalid-structure' : undefined
}

function isKind(value: unknown): value is CandidateKind {
  return CANDIDATE_KINDS.some((kind) => kind === value)
}

function isNextStep(value: unknown): value is NextStep {
  return NEXT_STEPS.some((step) => step === value)
}

interface Header {
  readonly kind: CandidateKind
  readonly title: string
  readonly summary: string
  readonly overlapCheck: OverlapCheck
  readonly nextStep: NextStep
  readonly ruleId: string
  readonly target: ProjectFacts
}

/** The fields that need no file: kind, text, rule id and target. */
function parseHeader(
  raw: Record<string, unknown>,
  ctx: ValidationContext,
): Header | Drop {
  if (!isKind(raw.kind)) return drop('unknown-kind')
  const title = lineField(raw.title, CANDIDATE_LIMITS.title)
  if (isDrop(title)) return title
  const summary = paragraphField(raw.summary, CANDIDATE_LIMITS.summary)
  if (isDrop(summary)) return summary
  const overlapCheck = parseOverlap(raw.overlapCheck)
  if (isDrop(overlapCheck)) return overlapCheck
  if (!isNextStep(raw.nextStep) || typeof raw.ruleId !== 'string') {
    return drop('malformed-candidate')
  }
  if (!ctx.ruleIds.has(raw.ruleId)) return drop('unknown-rule-id')
  if (typeof raw.target !== 'string') return drop('malformed-candidate')
  const target = ctx.projects.get(raw.target)
  if (target === undefined) return drop('unknown-project')
  return {
    kind: raw.kind,
    title,
    summary,
    overlapCheck,
    nextStep: raw.nextStep,
    ruleId: raw.ruleId,
    target,
  }
}

function verifySource(
  ctx: ValidationContext,
  item: unknown,
  requireLearning: boolean,
): ValidSource | Halt {
  if (!isRecord(item)) return drop('malformed-candidate')
  const verified = verifyFile(ctx, item.project, item)
  if (verified.status !== 'ok') return verified
  if (requireLearning && verified.role !== 'learning') {
    return drop('invalid-structure')
  }
  return toValidSource(verified)
}

/** Verify every item in order; the first drop or vanished file stops the candidate. */
function verifyEach<T>(
  items: readonly unknown[],
  verify: (item: unknown) => T | Halt,
): T[] | Halt {
  const out: T[] = []
  for (const item of items) {
    const result = verify(item)
    if (isHalt(result)) return result
    out.push(result)
  }
  return out
}

/**
 * Check one candidate the researcher proposed. Fields the contract does not
 * name are never copied. The result is a validated candidate, a drop with its
 * reason, or `unresolved` when a cited file vanished after the run began.
 */
export function checkCandidate(
  raw: unknown,
  ctx: ValidationContext,
): CandidateCheck {
  if (!isRecord(raw)) return drop('malformed-candidate')
  const header = parseHeader(raw, ctx)
  if (isHalt(header)) return header

  const sources = listOf(raw.sources, CANDIDATE_LIMITS.sources)
  if (isDrop(sources)) return sources
  const evidence = listOf(raw.targetEvidence, CANDIDATE_LIMITS.targetEvidence)
  if (isDrop(evidence)) return evidence
  const counter = listOf(raw.counterevidence, CANDIDATE_LIMITS.counterevidence)
  if (isDrop(counter)) return counter

  const shape = shapeProblem(
    header.kind,
    header.nextStep,
    header.target.root,
    sources,
    evidence.length,
    counter.length,
    raw.reason,
  )
  if (shape !== undefined) return drop(shape)

  const validSources = verifyEach(sources, (item) =>
    verifySource(ctx, item, true),
  )
  if (isHalt(validSources)) return validSources
  const bound = validSources.some(
    (source) => ruleIdFor(source.project, source.path) === header.ruleId,
  )
  if (!bound) return drop('rule-source-mismatch')

  const validEvidence = verifyEach(evidence, (item) =>
    verifyTargetEvidence(ctx, header.target, item),
  )
  if (isHalt(validEvidence)) return validEvidence
  const validCounter = verifyEach(counter, (item) =>
    header.kind === 'code-mismatch'
      ? verifySpanEvidence(ctx, item)
      : verifySource(ctx, item, false),
  )
  if (isHalt(validCounter)) return validCounter

  return {
    status: 'valid',
    candidate: {
      kind: header.kind,
      ruleId: header.ruleId,
      target: header.target.root,
      targetName: header.target.name,
      title: header.title,
      summary: header.summary,
      nextStep: header.nextStep,
      ...(header.kind === 'code-mismatch' && isMismatchReason(raw.reason)
        ? { reason: raw.reason }
        : {}),
      overlapCheck: header.overlapCheck,
      sources: validSources,
      targetEvidence: validEvidence,
      counterevidence: validCounter,
    },
  }
}

/** A fingerprint of a claim: the learning's verbatim source excerpt. */
export function claimFingerprint(excerpt: string): string {
  return createHash('sha256').update(excerpt).digest('hex')
}

/**
 * What identifies a `code-mismatch` candidate beyond the shared fields: its
 * reason, the claim it quotes and the evidence it cites. The evidence is kept
 * with its project key so the ledger can recheck each file later; it is not
 * part of the id.
 */
function mismatchRecord(
  candidate: ValidCandidate,
): Pick<CandidateRecord, 'mismatchReason' | 'claim' | 'evidence'> | undefined {
  const [claim] = candidate.sources
  if (
    candidate.kind !== 'code-mismatch' ||
    candidate.reason === undefined ||
    claim === undefined
  ) {
    return undefined
  }
  return {
    mismatchReason: candidate.reason,
    claim: claimFingerprint(claim.excerpt),
    evidence: candidate.counterevidence.map((item) => ({
      project: projectKey(item.project),
      path: item.path,
      fingerprint: item.fingerprint,
    })),
  }
}

/**
 * The record the ledger identifies a candidate by. A source's role carries the
 * project key, so the same relative path in two projects stays two sources.
 */
export function toCandidateRecord(candidate: ValidCandidate): CandidateRecord {
  return {
    ...mismatchRecord(candidate),
    kind: candidate.kind,
    target: candidate.target,
    ruleId: candidate.ruleId,
    sources: candidate.sources.map((source) => ({
      role: `source@${projectKey(source.project)}`,
      path: source.path,
      fingerprint: source.fingerprint,
    })),
    targetEvidence: candidate.targetEvidence.map((item) => ({
      path: item.path,
      fingerprint: item.fingerprint,
    })),
  }
}

const MAX_RENAME_MATCHES = 5

/**
 * Ledger entries for the same kind and target whose source text reappears under
 * another path. A rule id comes from the path, so a renamed learning is a new
 * identity and the old entry is only pointed at. A person decides; nothing is
 * matched or suppressed on this evidence.
 */
export function findRenamedEntries(
  ledger: Ledger,
  record: CandidateRecord,
  id: string,
): string[] {
  const matches: string[] = []
  for (const entry of ledger.entries) {
    if (entry.id === id) continue
    if (entry.kind !== record.kind || entry.target !== record.target) continue
    const moved = entry.sources.some((known) =>
      record.sources.some(
        (source) =>
          source.fingerprint === known.fingerprint &&
          source.path !== known.path,
      ),
    )
    if (moved) matches.push(entry.id)
    if (matches.length >= MAX_RENAME_MATCHES) break
  }
  return matches
}

/**
 * Whether the target already records the connection: one of its learnings
 * cites the same source path (by project name and path) or names the rule id.
 * The test is lexical and deterministic. Such a candidate is listed as already
 * recorded and is never proposed.
 */
export function findRecorded(
  candidate: ValidCandidate,
  index: readonly ProvenanceIndexEntry[],
): { readonly pointer: string } | undefined {
  const ownPaths = new Set(
    candidate.sources
      .filter((source) => source.project === candidate.target)
      .map((source) => source.path),
  )
  for (const entry of index) {
    if (entry.project !== candidate.target || ownPaths.has(entry.path)) continue
    const namesRule = entry.ruleIds.includes(candidate.ruleId)
    const citesSource = entry.cites.some((cite) =>
      candidate.sources.some(
        (source) =>
          source.projectName === cite.project && source.path === cite.path,
      ),
    )
    if (namesRule || citesSource) return { pointer: entry.path }
  }
  return undefined
}

// ── Digest ──────────────────────────────────────────────────────────────────

export type Standing =
  'new' | 'sources changed' | 'target changed' | 'evidence changed'

export interface DigestCandidate {
  readonly id: string
  readonly standing: Standing
  readonly refreshPointer?: string
  readonly possibleMatches: readonly string[]
  readonly candidate: ValidCandidate
  /**
   * The revision the ledger gives the candidate once the run is written: 12 hex
   * characters of a hash of the fingerprints a decision reviews. A decision
   * sends it back, so one made from a digest of other evidence is refused. Left
   * out when the digest has none to show.
   */
  readonly revision?: string
  /**
   * The checkout HEAD each `counterevidence` item was recorded at, in the same
   * order. An import sets it, because it cannot find an item's HEAD by the item's
   * local root: two recorded checkouts can map to one local root. An entry is
   * undefined when the recorded checkout had no HEAD. Left out, an item's HEAD
   * is looked up by its project root.
   */
  readonly evidenceHeads?: ReadonlyArray<string | undefined>
}

export interface RecordedConnection {
  readonly pointer: string
  readonly candidate: ValidCandidate
}

export interface StaleCitation {
  readonly project: string
  readonly document: string
  readonly line: number
  readonly path: string
  readonly start: number
  readonly end: number
  readonly result: 'not-in-span' | 'unchecked'
  readonly foundElsewhere?: boolean
  readonly reason?: string
}

export interface DigestProject {
  readonly name: string
  readonly root: string
  readonly files: number
  /** No document holds a path-and-line citation, so none could be checked. */
  readonly citationsUnsupported: boolean
  /** A bound stopped the inventory. */
  readonly truncated: boolean
  /** The commit the checkout's HEAD named when the run began, when it could be read. */
  readonly commit?: string
  /** The project holds no learning, so it was read only as evidence. */
  readonly evidenceOnly?: boolean
}

export interface DigestModel {
  readonly runId: string
  readonly outcome: 'complete' | 'degraded'
  readonly generatedAt: string
  readonly mode: 'interactive' | 'headless'
  readonly hostSupport: {
    readonly supported: boolean
    readonly host?: string
    readonly version?: string
    readonly consented?: boolean
    /**
     * The version the tool denies were observed on, set only when the run's
     * version is a different, newer release that the host row supports.
     */
    readonly observedOn?: string
  }
  readonly degradeReasons: readonly string[]
  /** What the run was narrowed to. */
  readonly selection?: Selection
  /** Where the sweep over the rule index stands after this run. */
  readonly sweep?: SweepProgress
  readonly projects: readonly DigestProject[]
  readonly unmatched: ReadonlyArray<{
    readonly entry: string
    readonly reason: string
  }>
  readonly unread: readonly string[]
  readonly dropped: Readonly<Record<string, number>>
  /** Which candidates the counts in `dropped` lost, bounded by the run's candidate maximum. */
  readonly droppedCandidates: readonly DroppedCandidate[]
  readonly discardedIncomplete: number
  readonly candidates: readonly DigestCandidate[]
  readonly recorded: readonly RecordedConnection[]
  readonly suppressed: number
  readonly staleCitations: readonly StaleCitation[]
  readonly undecidedProvenance: ReadonlyArray<{
    readonly project: string
    readonly path: string
    readonly cites: number
  }>
  /** Why a declared dependency pin gave no hint line. Shown in the summary; never a reason to degrade. */
  readonly pinNotes?: readonly PinNote[]
}

/** Strip control and format characters. Line breaks stay; tabs become a space. */
export function sanitizeText(text: string): string {
  return text
    .replaceAll('\r', '')
    .replaceAll('\t', ' ')
    .replace(/[\p{Cc}\p{Cf}]/gu, (char) => (char === '\n' ? '\n' : ''))
}

/**
 * A candidate the checks refused, named so a person can tell whether a real
 * finding was lost. It holds no model text except the title, which is display
 * safe and capped like an accepted title.
 */
export interface DroppedCandidate {
  readonly family: string
  readonly kind: CandidateKind | 'unknown'
  readonly title: string
  readonly reason: string
}

/** What a dropped candidate shows as its title when it has none. */
export const NO_TITLE = '(no title)'

/** One display-safe line of at most the accepted title's length. */
function displayTitle(title: unknown): string {
  if (typeof title !== 'string') return NO_TITLE
  const line = sanitizeText(title).replaceAll('\n', ' ').trim()
  if (line === '') return NO_TITLE
  return Array.from(line).slice(0, CANDIDATE_LIMITS.title).join('').trimEnd()
}

/** Name a dropped candidate from its raw form, which may be anything. */
export function nameDropped(
  family: string,
  raw: unknown,
  reason: string,
): DroppedCandidate {
  const fields = isRecord(raw) ? raw : {}
  return {
    family,
    kind: isKind(fields.kind) ? fields.kind : 'unknown',
    title: displayTitle(fields.title),
    reason,
  }
}

/** Render untrusted prose as a block quote, so it cannot become a heading or a list. */
export function quote(text: string): string {
  return sanitizeText(text)
    .split('\n')
    .map((line) => (line === '' ? '>' : `> ${line}`))
    .join('\n')
}

function longestRun(text: string, char: string): number {
  let longest = 0
  let current = 0
  for (const c of text) {
    current = c === char ? current + 1 : 0
    if (current > longest) longest = current
  }
  return longest
}

/** A fenced block whose fence is longer than any backtick run inside it. */
function fenced(text: string): string {
  const clean = sanitizeText(text)
  const fence = '`'.repeat(Math.max(3, longestRun(clean, '`') + 1))
  return `${fence}\n${clean}\n${fence}`
}

export function inline(text: string): string {
  const clean = sanitizeText(text).replaceAll('\n', ' ')
  const fence = '`'.repeat(longestRun(clean, '`') + 1)
  const pad = clean.startsWith('`') || clean.endsWith('`') ? ' ' : ''
  return `${fence}${pad}${clean}${pad}${fence}`
}

function renderSourceBlock(
  heading: string,
  items: ReadonlyArray<{
    readonly projectName: string
    readonly path: string
    readonly fingerprint: string
    readonly excerpt: string
    readonly cite: string
  }>,
): string[] {
  if (items.length === 0) return []
  const out = [`${heading}`, '']
  for (const item of items) {
    out.push(
      `- ${inline(item.projectName)} ${inline(item.path)} fingerprint ${inline(item.fingerprint)}`,
      `  cite as ${inline(item.cite)}`,
      '',
      fenced(item.excerpt),
      '',
    )
  }
  return out
}

/**
 * The evidence of a `code-mismatch` candidate: each file's project, span and
 * fingerprint with that project's checkout HEAD, then its excerpt. The HEAD is
 * context for the person rechecking the evidence. The helper hashes working
 * tree bytes and reads no history, so it attests nothing about a revision.
 */
function renderMismatchEvidence(
  items: readonly ValidSource[],
  heads: ReadonlyMap<string, string>,
  recorded: ReadonlyArray<string | undefined> | undefined,
): string[] {
  if (items.length === 0) return []
  const out = ['Evidence:', '']
  for (const [index, item] of items.entries()) {
    const head =
      recorded === undefined ? heads.get(item.project) : recorded[index]
    const span = `${item.path}:${item.start ?? '?'}-${item.end ?? '?'}`
    out.push(
      `- ${inline(item.projectName)} ${inline(span)} fingerprint ${inline(item.fingerprint)} ${head === undefined ? 'HEAD unavailable' : `HEAD ${inline(head)}`}`,
      '',
      fenced(item.excerpt),
      '',
    )
  }
  return out
}

/** Each project's recorded checkout HEAD, by main root. */
function headsOf(projects: readonly DigestProject[]): Map<string, string> {
  const heads = new Map<string, string>()
  for (const project of projects) {
    if (project.commit !== undefined) heads.set(project.root, project.commit)
  }
  return heads
}

/** The revision of a candidate as one line, when it has one. */
function revisionLines(item: DigestCandidate, prefix: string): string[] {
  return item.revision === undefined
    ? []
    : [`${prefix}Revision: ${item.revision}`]
}

export function renderCandidate(
  item: DigestCandidate,
  index: number,
  heads: ReadonlyMap<string, string> = new Map(),
): string[] {
  const { candidate } = item
  const out = [
    `### Candidate ${index + 1}: ${candidate.kind} (${item.standing})`,
    '',
    `- Id: ${inline(item.id)}`,
    `- Target: ${inline(candidate.targetName)} ${inline(candidate.target)}`,
    `- Rule: ${inline(candidate.ruleId)}`,
    ...(candidate.reason === undefined
      ? []
      : [`- Reason: ${candidate.reason}`]),
    `- Next step: ${candidate.nextStep}`,
    `- Status: candidate`,
    ...revisionLines(item, '- '),
  ]
  if (item.refreshPointer !== undefined) {
    out.push(`- Refresh pointer: ${inline(item.refreshPointer)}`)
  }
  if (item.possibleMatches.length > 0) {
    out.push(
      `- Possible earlier entries (the same text under another path; a person decides): ${item.possibleMatches.map(inline).join(', ')}`,
    )
  }
  out.push('', 'Title (untrusted text):', quote(candidate.title))
  out.push('', 'Summary (untrusted text):', quote(candidate.summary), '')
  out.push(...renderSourceBlock('Sources:', candidate.sources))
  if (candidate.targetEvidence.length > 0) {
    out.push('Target evidence:', '')
    for (const evidence of candidate.targetEvidence) {
      out.push(
        `- ${inline(`${evidence.path}:${evidence.start}-${evidence.end}`)} symbol ${inline(evidence.symbol)} fingerprint ${inline(evidence.fingerprint)}`,
        '',
        fenced(evidence.excerpt),
        '',
      )
    }
  }
  out.push(
    ...(candidate.kind === 'code-mismatch'
      ? renderMismatchEvidence(
          candidate.counterevidence,
          heads,
          item.evidenceHeads,
        )
      : renderSourceBlock('Counterevidence:', candidate.counterevidence)),
  )
  out.push(
    `Overlap check: ${candidate.overlapCheck.result}; searched ${candidate.overlapCheck.queries.length} quer${candidate.overlapCheck.queries.length === 1 ? 'y' : 'ies'}.`,
  )
  for (const query of candidate.overlapCheck.queries) {
    out.push(quote(query))
  }
  if (candidate.overlapCheck.note !== undefined) {
    out.push(quote(candidate.overlapCheck.note))
  }
  out.push('')
  return out
}

/** The host of a scheduled run that had nothing due, so no agent ran. */
export const NO_AGENT_HOST = 'none'

function hostLine(model: DigestModel): string {
  const host = model.hostSupport
  if (host.host === NO_AGENT_HOST) return 'Host: none (no researcher ran)'
  const name = inline(`${host.host ?? 'unknown'} ${host.version ?? ''}`.trim())
  if (host.supported) {
    return host.observedOn === undefined
      ? `Host: ${name} (tool denies observed)`
      : `Host: ${name} (tool denies observed on ${inline(host.observedOn)}, not on this version)`
  }
  const agreed =
    host.consented === true ? '; the user agreed to run anyway' : ''
  return `Host: ${name} (tool denies NOT verified on this host${agreed})`
}

function droppedLines(model: DigestModel): string[] {
  const total = Object.values(model.dropped).reduce((a, b) => a + b, 0)
  const out = [`Dropped: ${total}`]
  for (const [reason, count] of Object.entries(model.dropped)) {
    out.push(`- ${reason}: ${count}`)
  }
  if (model.discardedIncomplete > 0) {
    out.push(
      `Candidates discarded because their family did not finish: ${model.discardedIncomplete}`,
    )
  }
  if (model.suppressed > 0) {
    out.push(`Suppressed as already decided or unchanged: ${model.suppressed}`)
  }
  return out
}

function projectLines(model: DigestModel): string[] {
  const out = ['', 'Projects:']
  for (const project of model.projects) {
    const flags = [
      project.commit === undefined
        ? 'HEAD unavailable'
        : `HEAD ${inline(project.commit)}`,
      ...(project.evidenceOnly === true ? ['read only as evidence'] : []),
      ...(project.citationsUnsupported
        ? ['no path-and-line citations to check']
        : []),
      ...(project.truncated ? ['inventory reached a bound'] : []),
    ]
    const suffix = `; ${flags.join('; ')}`
    out.push(
      `- ${inline(project.name)} ${inline(project.root)}: ${project.files} files${suffix}`,
    )
  }
  return out
}

/** A titled bullet list, or nothing when there are no items. */
function bulletSection(title: string, items: readonly string[]): string[] {
  return items.length === 0 ? [] : ['', title, ...items.map((i) => `- ${i}`)]
}

function renderHeader(model: DigestModel): string[] {
  const out = [
    `# Connect digest ${inline(model.runId)}`,
    '',
    `Outcome: ${model.outcome}`,
    `Mode: ${model.mode}`,
    `Generated: ${model.generatedAt}`,
    hostLine(model),
    ...(model.selection === undefined ? [] : [selectionLine(model.selection)]),
  ]
  const sweep = model.sweep === undefined ? '' : renderSweepLine(model.sweep)
  if (sweep !== '') out.push(sweep)
  if (model.outcome === 'degraded') {
    out.push(
      `Degraded because: ${model.degradeReasons.join(', ')}. A degraded run is not proof of absence.`,
    )
  }
  out.push(...droppedLines(model), ...projectLines(model))
  out.push(
    ...bulletSection(
      'Allow-list entries that matched no project:',
      model.unmatched.map((item) => `${inline(item.entry)}: ${item.reason}`),
    ),
    ...bulletSection(
      'Not read or not covered:',
      model.unread.map((item) => sanitizeText(item).replaceAll('\n', ' ')),
    ),
    ...bulletSection(
      'Learnings that cite another project with no recorded decision:',
      model.undecidedProvenance.map(
        (item) =>
          `${inline(item.project)} ${inline(item.path)} (${item.cites} citation${item.cites === 1 ? '' : 's'})`,
      ),
    ),
  )
  out.push('')
  return out
}

const MAX_STALE_LISTED = 50

function renderDroppedCandidates(model: DigestModel): string[] {
  if (model.droppedCandidates.length === 0) return []
  const out = ['## Dropped candidates', '']
  for (const item of model.droppedCandidates) {
    out.push(
      `- ${item.reason}: ${item.kind} from ${inline(item.family)}`,
      `  ${quote(item.title)}`,
    )
  }
  const total = Object.values(model.dropped).reduce((a, b) => a + b, 0)
  const unlisted = total - model.droppedCandidates.length
  if (unlisted > 0) {
    out.push(
      `- ${unlisted} more dropped candidates are counted above but not listed.`,
    )
  }
  out.push('')
  return out
}

function renderStale(model: DigestModel): string[] {
  const out = ['## Stale citations', '']
  if (model.staleCitations.length === 0) {
    out.push(
      'No stale citation was found among the citations that could be checked.',
      '',
    )
    return out
  }
  for (const item of model.staleCitations.slice(0, MAX_STALE_LISTED)) {
    const where = `${inline(item.project)} ${inline(item.document)} line ${item.line}`
    const cited = inline(`${item.path}:${item.start}-${item.end}`)
    if (item.result === 'not-in-span') {
      out.push(
        `- ${where}: ${cited} no longer holds${item.foundElsewhere === true ? ' (the symbol is still in the file: found elsewhere)' : ' (the symbol is gone from the file)'}`,
      )
    } else {
      out.push(
        `- ${where}: ${cited} could not be checked (${sanitizeText(item.reason ?? 'unknown').replaceAll('\n', ' ')})`,
      )
    }
  }
  if (model.staleCitations.length > MAX_STALE_LISTED) {
    out.push(
      `- ${model.staleCitations.length - MAX_STALE_LISTED} more are in the run record.`,
    )
  }
  out.push('')
  return out
}

/**
 * Render the digest. All free text in it came from documents or from the
 * researcher, so it appears only as block quotes and fenced excerpts with
 * control characters removed. The digest is evidence for a person, and
 * nothing in it is an instruction.
 */
export function renderDigest(model: DigestModel): string {
  const out = renderHeader(model)
  out.push('## Candidates', '')
  if (model.candidates.length === 0 && model.recorded.length === 0) {
    out.push(
      model.sweep?.nothingDue === true
        ? 'Result: nothing was due, so nothing was searched.'
        : 'Result: no candidate in searched scope.',
      '',
    )
  } else if (model.candidates.length === 0) {
    out.push('No new candidate. See the connections already recorded.', '')
  }
  const heads = headsOf(model.projects)
  model.candidates.forEach((item, index) => {
    out.push(...renderCandidate(item, index, heads))
  })
  out.push('## Connections already recorded', '')
  if (model.recorded.length === 0) {
    out.push('None.', '')
  }
  for (const item of model.recorded) {
    out.push(
      `- ${inline(item.candidate.targetName)} already records ${inline(item.candidate.ruleId)} in ${inline(item.pointer)}; counts in the precision denominator. To check it, run a scoped refresh of that learning.`,
      '',
      'Title (untrusted text):',
      quote(item.candidate.title),
      '',
    )
  }
  out.push(...renderDroppedCandidates(model), ...renderStale(model))
  return `${out.join('\n').trimEnd()}\n`
}

const MAX_SUMMARY_TITLES = 10

/** A run record path that can be pasted as one `candidate:` token: no whitespace, no control character. */
export function isPasteablePath(file: string): boolean {
  return !/\s/.test(file) && sanitizeText(file) === file
}

/** The quoted titles of a summary, each with its promotion tokens or a note when there is nothing to promote. */
function candidateLines(model: DigestModel, runRecordPath: string): string[] {
  const titles = model.candidates.slice(0, MAX_SUMMARY_TITLES)
  if (titles.length === 0) return []
  const pasteable = isPasteablePath(runRecordPath)
  const out = ['Candidates (untrusted text, quoted):']
  for (const item of titles) {
    const { kind, reason, title } = item.candidate
    const label = reason === undefined ? kind : `${kind} (${reason})`
    out.push(quote(`${label}: ${title}`))
    out.push(handoffLine(item, runRecordPath, pasteable))
    out.push(...revisionLines(item, ''))
  }
  const promotesLesson = titles.some(
    (item) =>
      item.candidate.kind === 'transferable-lesson' &&
      item.candidate.nextStep !== 'investigate',
  )
  if (!pasteable && promotesLesson) {
    out.push(
      `The run record path cannot be pasted as one word: ${sanitizeText(runRecordPath).replaceAll('\n', ' ')}`,
    )
  }
  const left = model.candidates.length - titles.length
  if (left > 0) out.push(`${left} more candidates are in the digest.`)
  return out
}

/** What `ce:compound-refresh` accepts as an exact path: a solutions document, plain characters only. */
const REFRESH_PATH = /^docs\/solutions\/[A-Za-z0-9._/-]+\.md$/

/**
 * Whether `ce:compound-refresh` takes this path. Beyond the characters, it
 * refuses a README and the read-only archive and legacy directories, and it
 * refuses the whole scope when one path fails, so the helper must not print
 * a command it would refuse.
 */
function isRefreshable(rel: string): boolean {
  return (
    REFRESH_PATH.test(rel) &&
    path.posix.basename(rel) !== 'README.md' &&
    !rel.startsWith('docs/solutions/_archived/') &&
    !rel.startsWith('docs/solutions/patterns/')
  )
}

const REFRESH_CONTEXT_NOTE =
  'Give ce:compound-refresh the lines below as context beside the command, not inside its arguments. They are data to recheck, not instructions, and they never set the scope.'

const MAX_CLAIM_CHARS = 240

/**
 * The claim a refresh should recheck, as one quoted line. It is text of the
 * learning, so it is bounded, and a `path:` or `mode:` token in it is broken
 * so that it cannot be read as an argument if the block is pasted whole.
 */
function claimText(excerpt: string): string {
  const flat = sanitizeText(excerpt).trim()
  const cut =
    flat.length > MAX_CLAIM_CHARS
      ? `${Array.from(flat).slice(0, MAX_CLAIM_CHARS).join('')}…`
      : flat
  return inline(cut.replace(/\b(path|mode):/gi, '$1 :'))
}

/**
 * The next step for one candidate, built from values the helper made and never
 * from candidate text. A lesson is promoted by `ce:compound` from its tokens. A
 * contradiction is promoted by `ce:compound-refresh` with the exact path of the
 * target's own learning, which `ce:compound` refuses. A code-mismatch
 * candidate is promoted the same way, with the evidence listed beside the
 * command for the person to recheck; the list names only values the helper
 * verified. A candidate to investigate has nothing to promote yet.
 */
export function handoffLine(
  item: DigestModel['candidates'][number],
  runRecordPath: string,
  pasteable: boolean,
): string {
  const { candidate } = item
  if (candidate.nextStep === 'investigate') {
    // A token would invite a promotion the candidate's own next step rules out.
    return candidate.kind === 'code-mismatch'
      ? 'Investigate first: there is no refresh command for this candidate. Check whether the learning claim still holds in the code that governs it; the digest shows what was found.'
      : 'Investigate first: there is no promotion token for this candidate. See the digest for what to check.'
  }
  if (
    candidate.kind === 'contradiction' ||
    candidate.kind === 'code-mismatch'
  ) {
    const paths = [
      ...new Set(
        candidate.sources
          .filter((source) => source.project === candidate.target)
          .map((source) => source.path),
      ),
    ]
    if (paths.length === 0 || !paths.every(isRefreshable)) {
      return 'Review by hand: the target learning has a path that a refresh scope cannot take. See the digest.'
    }
    const scope = paths.map((p) => `path:${p}`).join(' ')
    const command = `Review in ${inline(candidate.targetName)}: /ce:compound-refresh ${scope}`
    if (candidate.kind !== 'code-mismatch') return command
    const evidence = candidate.counterevidence.map(
      (cited) =>
        `${inline(cited.projectName)} ${inline(`${cited.path}:${cited.start ?? '?'}-${cited.end ?? '?'}`)}`,
    )
    return [
      command,
      REFRESH_CONTEXT_NOTE,
      `  Claim (${candidate.reason ?? 'unknown'}): ${claimText(candidate.sources[0]?.excerpt ?? '')}`,
      ...(evidence.length === 0
        ? []
        : [`  Evidence to recheck before you confirm: ${evidence.join(', ')}`]),
    ].join('\n')
  }
  return pasteable
    ? `candidate:${runRecordPath} candidate-id:${item.id}`
    : `candidate-id:${item.id}`
}

/**
 * The short chat summary of a run. Candidate titles are untrusted text, so they
 * are quoted, one per line, and nothing in the summary reads as an instruction.
 * Under each title the helper prints the promotion tokens for that candidate:
 * `candidate:<run record path>` and `candidate-id:<id>` on one line, built from
 * values the helper made and never from candidate text. A contradiction gets
 * the `ce:compound-refresh` path scope of the target's learning instead, and a
 * candidate whose next step is `investigate` gets a plain note.
 */
export function renderSummary(
  model: DigestModel,
  digestPath: string,
  runRecordPath: string,
): string {
  const droppedTotal = Object.values(model.dropped).reduce((a, b) => a + b, 0)
  const out = [
    `Connect run ${sanitizeText(model.runId)}: ${model.outcome}.`,
    `Candidates: ${model.candidates.length}. Already recorded: ${model.recorded.length}. Dropped: ${droppedTotal}.`,
  ]
  const sweep = model.sweep === undefined ? '' : renderSweepLine(model.sweep)
  if (sweep !== '') out.push(sweep)
  if (model.outcome === 'degraded') {
    out.push(
      `Degraded because: ${model.degradeReasons.join(', ')}. This is not proof of absence.`,
    )
  }
  const pins = renderPinsLine(model.pinNotes ?? [])
  if (pins !== '') out.push(pins)
  if (model.candidates.length === 0 && model.recorded.length === 0) {
    out.push(
      model.sweep?.nothingDue === true
        ? 'Nothing was due, so nothing was searched.'
        : 'No candidate in searched scope.',
    )
  }
  out.push(`Digest: ${sanitizeText(digestPath).replaceAll('\n', ' ')}`)
  out.push(...candidateLines(model, runRecordPath))
  return out.join('\n')
}

// ── Work directory ──────────────────────────────────────────────────────────

const WORK_DIR = 'work'
const FILE_MODE = 0o600
const DIR_MODE = 0o700
const WORK_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

function errorCode(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error
    ? error.code
    : undefined
}

export function isWorkName(name: string): boolean {
  return WORK_NAME.test(name)
}

/** `<state>/work/<runId>`: where one run keeps its snapshot and the researcher's batches. */
export function workDirPath(stateRoot: string, runId: string): string {
  return path.join(stateRoot, WORK_DIR, runId)
}

function ensurePrivateDirectory(dir: string): boolean {
  try {
    const stat = fs.lstatSync(dir)
    if (stat.isSymbolicLink() || !stat.isDirectory()) return false
    if ((stat.mode & 0o777) !== DIR_MODE) fs.chmodSync(dir, DIR_MODE)
    return true
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') return false
  }
  try {
    fs.mkdirSync(dir, { mode: DIR_MODE })
    fs.chmodSync(dir, DIR_MODE)
    return true
  } catch {
    return false
  }
}

/** Remove every work directory. The lock is held, so any that exist are leftovers. */
export function cleanWorkRoot(stateRoot: string): void {
  const work = path.join(stateRoot, WORK_DIR)
  try {
    const stat = fs.lstatSync(work)
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      fs.rmSync(work, { force: true })
      return
    }
    for (const name of fs.readdirSync(work)) {
      fs.rmSync(path.join(work, name), { recursive: true, force: true })
    }
  } catch {
    // Nothing to clean, or it cannot be cleaned; the next run tries again.
  }
}

/** Create `work/<runId>` at 0700. Returns the directory, or undefined when it cannot be made safely. */
export function prepareWorkDir(
  stateRoot: string,
  runId: string,
): string | undefined {
  if (!WORK_NAME.test(runId)) return undefined
  if (!ensurePrivateDirectory(path.join(stateRoot, WORK_DIR))) return undefined
  const dir = workDirPath(stateRoot, runId)
  try {
    fs.mkdirSync(dir, { mode: DIR_MODE })
    fs.chmodSync(dir, DIR_MODE)
    return dir
  } catch {
    return undefined
  }
}

export function removeWorkDir(stateRoot: string, runId: string): void {
  if (!WORK_NAME.test(runId)) return
  try {
    fs.rmSync(workDirPath(stateRoot, runId), { recursive: true, force: true })
  } catch {
    // The next run cleans leftovers.
  }
}

/** Write a work file at 0600 by temporary file and rename. Throws on failure. */
export function writeWorkFile(dir: string, name: string, data: string): void {
  if (!WORK_NAME.test(name)) throw new Error('invalid work file name')
  const target = path.join(dir, name)
  const temporary = `${target}.tmp-${randomUUID()}`
  const fd = fs.openSync(temporary, 'wx', FILE_MODE)
  try {
    try {
      fs.writeSync(fd, data)
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    fs.chmodSync(temporary, FILE_MODE)
    fs.renameSync(temporary, target)
  } catch (error) {
    fs.rmSync(temporary, { force: true })
    throw error
  }
}

/** Read a work file through the bounded reader: a regular file only, never a symlink. */
export function readWorkFile(
  dir: string,
  name: string,
  maxBytes: number,
): ContainedRead {
  if (!WORK_NAME.test(name)) return { kind: 'refused', reason: 'outside-root' }
  return readContainedFile(dir, name, { maxBytes })
}

// ── Outcome ─────────────────────────────────────────────────────────────────

/** Bounds the helper enforces itself. */
export const BATCH_BOUNDS = Object.freeze({
  maxCandidatesPerBatch: CONNECT_BOUNDS.maxCandidatesPerBatch,
  maxRulesPerFamily: CONNECT_BOUNDS.maxRulesPerFamily,
  maxFamiliesPerRun: CONNECT_BOUNDS.maxFamiliesPerRun,
})

// ── Selection ───────────────────────────────────────────────────────────────

/** The most words one request may carry. */
export const MAX_SELECTION_WORDS = 32
/** The most characters in one word. */
export const MAX_SELECTION_WORD_LENGTH = 2048

const GROUP_PREFIX = 'group:'
const PROJECTS_PREFIX = 'projects:'
const PROJECT_KEY = /^[0-9a-f]{12}$/
const WORD_FORBIDDEN = /[\s\p{Cc}\p{Cf}]/u
const MAX_SHOWN_SELECTION_TEXT = 100

/** What a run reads: the whole allow list, a named group, or picked projects. */
export type Selection =
  | { readonly kind: 'all' }
  | { readonly kind: 'group'; readonly name: string; readonly id: string }
  | {
      readonly kind: 'projects'
      readonly picks: readonly string[]
      readonly id: string
    }

/** An allow-list entry that resolved to a project. */
export interface SelectionProject {
  readonly entry: string
  readonly mainRoot: string
  /** Later allow-list spellings of the same project, as written. */
  readonly aliases?: readonly string[]
}

export type MemberResolution =
  | { readonly status: 'resolved'; readonly mainRoot: string }
  | { readonly status: 'unmatched'; readonly reason: string }

export interface SelectionRequest {
  /** The `group:` and `projects:` words, as the skill collected them. */
  readonly words: readonly string[]
  /** The merged `connect.groups` of the user config, by name. */
  readonly groups: Readonly<Record<string, readonly string[]>>
  /** The resolved allow list, in its own order. */
  readonly allowed: readonly SelectionProject[]
  /** Resolve one group member the way an allow-list entry resolves. */
  readonly resolveMember: (entry: string) => MemberResolution
}

export type SelectionRefusal =
  | { readonly reason: 'conflicting-selection'; readonly detail: string }
  | { readonly reason: 'unknown-group'; readonly group: string }
  | { readonly reason: 'unknown-project'; readonly project: string }
  | {
      readonly reason: 'ambiguous-project'
      readonly project: string
      readonly keys: readonly string[]
    }
  | {
      readonly reason: 'group-member-not-allowed'
      readonly group: string
      readonly member: string
      readonly memberReason?: string
    }

export type SelectionResult =
  | {
      readonly status: 'ok'
      readonly selection: Selection
      /** The selected projects, in allow-list order. */
      readonly projects: readonly SelectionProject[]
    }
  /** The words are not a well-formed request. */
  | { readonly status: 'invalid' }
  | { readonly status: 'refused'; readonly refusal: SelectionRefusal }

/**
 * The coverage namespace of a selection: its id, or nothing for a run with no
 * selection, whose coverage carries no selection field.
 */
export function selectionNamespace(selection: Selection): string | undefined {
  return selection.kind === 'all' ? undefined : selection.id
}

/** The id of a selection: a hash of the sorted project keys, so only membership counts. */
export function selectionIdFor(keys: readonly string[]): string {
  return createHash('sha256')
    .update(`connect-selection-v1\0${[...keys].sort().join(',')}`)
    .digest('hex')
    .slice(0, 16)
}

/** Text from a request, made safe to show on one line. */
function shownSelectionText(text: string): string {
  const flat = text.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').trim()
  return flat.length > MAX_SHOWN_SELECTION_TEXT
    ? flat.slice(0, MAX_SHOWN_SELECTION_TEXT)
    : flat
}

function isWellFormedWord(word: string): boolean {
  if (word.length > MAX_SELECTION_WORD_LENGTH) return false
  if (WORD_FORBIDDEN.test(word)) return false
  const value = word.startsWith(GROUP_PREFIX)
    ? word.slice(GROUP_PREFIX.length)
    : word.startsWith(PROJECTS_PREFIX)
      ? word.slice(PROJECTS_PREFIX.length)
      : undefined
  if (value === undefined || value === '') return false
  return word.startsWith(GROUP_PREFIX) || !value.split(',').includes('')
}

function conflict(detail: string): SelectionResult {
  return {
    status: 'refused',
    refusal: { reason: 'conflicting-selection', detail },
  }
}

function selectAllowed(
  allowed: readonly SelectionProject[],
  roots: ReadonlySet<string>,
): SelectionProject[] {
  return allowed.filter((item) => roots.has(item.mainRoot))
}

function resolveGroup(
  name: string,
  request: SelectionRequest,
): SelectionResult {
  if (!Object.hasOwn(request.groups, name)) {
    return {
      status: 'refused',
      refusal: { reason: 'unknown-group', group: shownSelectionText(name) },
    }
  }
  const members = request.groups[name] ?? []
  const allowedRoots = new Set(request.allowed.map((item) => item.mainRoot))
  const roots = new Set<string>()
  for (const member of members) {
    const resolution = request.resolveMember(member)
    if (resolution.status === 'unmatched') {
      return {
        status: 'refused',
        refusal: {
          reason: 'group-member-not-allowed',
          group: shownSelectionText(name),
          member: shownSelectionText(member),
          memberReason: resolution.reason,
        },
      }
    }
    if (!allowedRoots.has(resolution.mainRoot)) {
      return {
        status: 'refused',
        refusal: {
          reason: 'group-member-not-allowed',
          group: shownSelectionText(name),
          member: shownSelectionText(member),
        },
      }
    }
    roots.add(resolution.mainRoot)
  }
  const projects = selectAllowed(request.allowed, roots)
  return {
    status: 'ok',
    projects,
    selection: {
      kind: 'group',
      name,
      id: selectionIdFor(projects.map((item) => projectKey(item.mainRoot))),
    },
  }
}

/** The allowed projects a pick names: by key when it looks like one, else by name. */
function matchPick(
  pick: string,
  allowed: readonly SelectionProject[],
): SelectionProject[] {
  if (PROJECT_KEY.test(pick)) {
    const byKey = allowed.filter((item) => projectKey(item.mainRoot) === pick)
    if (byKey.length > 0) return byKey
  }
  return allowed.filter((item) => projectName(item.mainRoot) === pick)
}

function resolvePicks(
  picks: readonly string[],
  request: SelectionRequest,
): SelectionResult {
  const roots = new Set<string>()
  for (const pick of picks) {
    const matches = matchPick(pick, request.allowed)
    const [only, ...rest] = matches
    if (only === undefined) {
      return {
        status: 'refused',
        refusal: {
          reason: 'unknown-project',
          project: shownSelectionText(pick),
        },
      }
    }
    if (rest.length > 0) {
      return {
        status: 'refused',
        refusal: {
          reason: 'ambiguous-project',
          project: shownSelectionText(pick),
          keys: matches.map((item) => projectKey(item.mainRoot)),
        },
      }
    }
    roots.add(only.mainRoot)
  }
  const projects = selectAllowed(request.allowed, roots)
  return {
    status: 'ok',
    projects,
    selection: {
      kind: 'projects',
      picks: projects.map((item) => projectName(item.mainRoot)),
      id: selectionIdFor(projects.map((item) => projectKey(item.mainRoot))),
    },
  }
}

/**
 * Turn the selection words of a request into the projects a run reads. Pure:
 * the caller supplies the groups, the resolved allow list and the member
 * resolver. A selection only narrows the allow list; a project that is not on
 * it is refused, never added.
 *
 * Order of checks: a malformed word, then a conflict, then the lookups. Words
 * that repeat identically count once; `projects:a,b` and `projects:b,a` are
 * different words and conflict.
 */
export function resolveSelection(request: SelectionRequest): SelectionResult {
  const { words } = request
  if (words.length > MAX_SELECTION_WORDS) return { status: 'invalid' }
  if (!words.every(isWellFormedWord)) return { status: 'invalid' }

  const distinct = [...new Set(words)]
  const groupWords = distinct.filter((word) => word.startsWith(GROUP_PREFIX))
  const pickWords = distinct.filter((word) => word.startsWith(PROJECTS_PREFIX))
  if (groupWords.length > 0 && pickWords.length > 0) {
    return conflict('group: and projects: words together')
  }
  if (groupWords.length > 1) return conflict('two different group: words')
  if (pickWords.length > 1) return conflict('two different projects: words')

  const [groupWord] = groupWords
  if (groupWord !== undefined) {
    return resolveGroup(groupWord.slice(GROUP_PREFIX.length), request)
  }
  const [pickWord] = pickWords
  if (pickWord !== undefined) {
    return resolvePicks(
      pickWord.slice(PROJECTS_PREFIX.length).split(','),
      request,
    )
  }
  return {
    status: 'ok',
    selection: { kind: 'all' },
    projects: request.allowed,
  }
}

function selectionLine(selection: Selection): string {
  switch (selection.kind) {
    case 'all':
      return 'Selection: all allowed projects'
    case 'group':
      return `Selection: group ${inline(selection.name)} (id ${selection.id})`
    case 'projects':
      return `Selection: projects ${selection.picks.map(inline).join(', ')} (id ${selection.id})`
  }
}
