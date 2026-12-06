#!/usr/bin/env bun
/**
 * The release-notes candidate hand-off for the two-phase narration run in
 * `.github/workflows/fro-bot.yaml`. The agent job writes a candidate body; a
 * later job on a fresh runner checks it and edits the release. This script
 * holds the checks both sides share.
 *
 * Subcommands:
 *   stage --workspace <dir> --out <dir>
 *     Runs in the agent job after the agent step. Checks that
 *     `.context/release-notes/candidate.md` under the workspace is a regular,
 *     non-empty file under the size cap with no symlink anywhere on its path,
 *     then copies it to `<out>/release-notes-candidate.md`. Only that copy is
 *     uploaded: `.context/` is a hidden path, which upload-artifact skips.
 *
 * `validate` and `apply` join this file in the apply job.
 *
 * `stage` never fails the agent job. A missing or rejected candidate sets
 * `exists=false` with the reason; the apply job decides what that means. Every
 * message names a rule only and never echoes candidate content.
 *
 * Environment:
 *   GITHUB_OUTPUT   when set, `exists`, `reason` (rejections) and `path`
 *                   (on success) are appended to it
 *
 * Exit codes:
 *   0  `stage` finished (whether or not a candidate was staged)
 *   2  bad usage
 */
import fs from 'node:fs'
import path from 'node:path'

/**
 * The largest candidate, in characters (UTF-16 code units, as `String#length`
 * counts them). Matches fro-bot/agent; `validate` reuses it.
 */
export const MAX_CANDIDATE_CHARS = 20_000

/** Where the agent writes the candidate, relative to the workspace root. */
export const CANDIDATE_RELATIVE_PATH = '.context/release-notes/candidate.md'

/** The name of the one file the agent job uploads. */
export const STAGED_FILE_NAME = 'release-notes-candidate.md'

/** Why a candidate was not staged. `absent` is not a rejection. */
export type StageRule =
  | 'absent'
  | 'symlink'
  | 'not-a-regular-file'
  | 'outside-workspace'
  | 'empty'
  | 'oversize'
  | 'unreadable'

export type StageResult =
  | { readonly exists: true; readonly path: string }
  | { readonly exists: false; readonly rule: StageRule }

export interface StageOptions {
  readonly workspace: string
  readonly outDir: string
}

/**
 * UTF-8 takes at most 4 bytes per character, so a file larger than this
 * cannot fit the cap and need not be read to say so.
 */
const MAX_CANDIDATE_BYTES = MAX_CANDIDATE_CHARS * 4

function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error
}

type ComponentCheck = StageRule | 'ok'

/**
 * Check each component of the candidate path from the workspace root down with
 * `lstat`, so a link is caught wherever it sits. The workspace root itself is
 * not checked: the runner decides where it lives.
 */
function checkPathComponents(workspace: string): ComponentCheck {
  const parts = CANDIDATE_RELATIVE_PATH.split('/')
  let current = workspace
  for (const [index, part] of parts.entries()) {
    current = path.join(current, part)
    let stat: fs.Stats
    try {
      stat = fs.lstatSync(current)
    } catch (error) {
      return isErrnoException(error) && error.code === 'ENOENT'
        ? 'absent'
        : 'unreadable'
    }
    if (stat.isSymbolicLink()) return 'symlink'
    const isLast = index === parts.length - 1
    if (isLast ? !stat.isFile() : !stat.isDirectory()) {
      return 'not-a-regular-file'
    }
  }
  return 'ok'
}

function isInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child)
  return (
    relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
  )
}

/**
 * Check the candidate and copy it to `<outDir>/release-notes-candidate.md`.
 * Resolves with the outcome; a rejected candidate is not an error here.
 */
export async function stageCandidate(
  options: StageOptions,
): Promise<StageResult> {
  const { workspace, outDir } = options
  const destination = path.join(outDir, STAGED_FILE_NAME)
  // A stale copy from an earlier call must never outlive a rejection.
  fs.rmSync(destination, { force: true })

  const reject = (rule: StageRule): StageResult => ({ exists: false, rule })

  const components = checkPathComponents(workspace)
  if (components !== 'ok') return reject(components)

  const source = path.join(workspace, CANDIDATE_RELATIVE_PATH)
  let content: Buffer
  try {
    // Defense in depth: with no link on the path, the real path is the lexical
    // one, but containment is what the artifact relies on, so it is checked.
    const realSource = fs.realpathSync(source)
    if (!isInside(fs.realpathSync(workspace), realSource)) {
      return reject('outside-workspace')
    }
    if (fs.statSync(realSource).size > MAX_CANDIDATE_BYTES) {
      return reject('oversize')
    }
    content = fs.readFileSync(realSource)
  } catch {
    return reject('unreadable')
  }

  if (content.length === 0) return reject('empty')
  if (new TextDecoder().decode(content).length > MAX_CANDIDATE_CHARS) {
    return reject('oversize')
  }

  // Write the bytes that were checked, not a second read of the source.
  fs.mkdirSync(outDir, { recursive: true })
  fs.writeFileSync(destination, content)
  return { exists: true, path: destination }
}

export interface CliResult {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}

const USAGE = [
  'Usage: bun scripts/release-notes-candidate.ts <subcommand> [options]',
  '',
  'Subcommands:',
  '  stage --workspace <dir> --out <dir>   check and copy the candidate for upload',
  '',
].join('\n')

function usageError(message: string): CliResult {
  return { exitCode: 2, stdout: '', stderr: `${message}\n${USAGE}` }
}

/** Parse exactly `--workspace <dir> --out <dir>`, in either order. */
function parseStageArgs(args: readonly string[]): StageOptions | undefined {
  if (args.length !== 4) return undefined
  const values = new Map<string, string>()
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index]
    const value = args[index + 1]
    if (flag === undefined || value === undefined) return undefined
    if (flag !== '--workspace' && flag !== '--out') return undefined
    if (values.has(flag)) return undefined
    values.set(flag, value)
  }
  const workspace = values.get('--workspace')
  const outDir = values.get('--out')
  if (!workspace || !outDir) return undefined
  return { workspace, outDir }
}

function appendGithubOutput(
  env: Readonly<Record<string, string | undefined>>,
  lines: readonly string[],
): void {
  const file = env.GITHUB_OUTPUT
  if (!file) return
  fs.appendFileSync(file, `${lines.join('\n')}\n`)
}

async function runStage(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): Promise<CliResult> {
  const options = parseStageArgs(args)
  if (!options) return usageError('stage needs --workspace and --out.')

  const result = await stageCandidate(options)
  if (result.exists) {
    appendGithubOutput(env, ['exists=true', `path=${result.path}`])
    return {
      exitCode: 0,
      stdout: `Staged the release-notes candidate.\n`,
      stderr: '',
    }
  }

  appendGithubOutput(env, ['exists=false', `reason=${result.rule}`])
  if (result.rule === 'absent') {
    return {
      exitCode: 0,
      stdout: 'No release-notes candidate was written.\n',
      stderr: '',
    }
  }
  return {
    exitCode: 0,
    stdout: `::warning::The release-notes candidate was not staged (rule: ${result.rule}).\n`,
    stderr: '',
  }
}

export async function runCli(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): Promise<CliResult> {
  const [subcommand, ...rest] = argv
  switch (subcommand) {
    case 'stage':
      return runStage(rest, env)
    default:
      return usageError(
        subcommand === undefined
          ? 'A subcommand is required.'
          : `Unknown subcommand: ${subcommand.slice(0, 40)}`,
      )
  }
}

if (import.meta.main) {
  const result = await runCli(process.argv.slice(2), process.env)
  if (result.stdout) process.stdout.write(result.stdout)
  if (result.stderr) process.stderr.write(result.stderr)
  process.exitCode = result.exitCode
}
