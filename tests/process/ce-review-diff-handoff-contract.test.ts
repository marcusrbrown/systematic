/**
 * Contract tests for the pinned diff scope in `ce:review`.
 *
 * The parent pins the checkout path, base SHA, head and a manifest once. Every
 * reviewer, CE agent and Stage 5b validator reads one path's diff against
 * those values instead of receiving an inline diff or recomputing the range.
 * Skill text is not code, so the text tests pin the facts a run depends on.
 * The shell tests run the documented capture commands in a real temp
 * repository, because the capture is the only executable part of the handoff.
 */
import { describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  PIN_SCRIPT,
  RECHECK_SCRIPT,
  REVIEWER_TEMPLATE,
} from '../helpers/ce-review-diff-handoff-contract-shared.js'

describe('ce:review pinned scope: the per-path rule survives the parent’s prompt assembly', () => {
  test('the documented commands run for real against the pinned scope', () => {
    const row = REVIEWER_TEMPLATE.split('\n').find((line) =>
      line.startsWith('| `{path_diff_command}`'),
    )
    const forms = [...(row ?? '').matchAll(/`(git -C [^`]+)`/g)].map(
      (match) => match[1] as string,
    )
    expect(forms.length).toBe(2)
    // A space in the checkout path fails the commands unless they quote it.
    const repo = makeRepo('ce-review pin-')
    try {
      // Values reach the shell as quoted variables, never spliced into the script.
      const fill = (command: string) =>
        command
          .replace('<checkout_path>', '"$CHECKOUT_PATH"')
          .replace('<base_sha>', '"$BASE_SHA"')
          .replace('<head>', '"$HEAD_SHA"')
          .replace('<path>', 'src/keep.ts')
      const headCommit = git(repo.root, 'rev-parse', 'HEAD')
      const vars = {
        CHECKOUT_PATH: repo.root,
        BASE_SHA: repo.base,
        HEAD_SHA: headCommit,
      }
      const committed = runShell(repo.root, fill(forms[0] as string), vars)
      expect(committed.status).toBe(0)
      expect(committed.stdout).toContain('+export const keep = 2')
      writeFile(repo.root, 'src/keep.ts', 'export const keep = 9\n')
      const dirty = runShell(repo.root, fill(forms[1] as string), vars)
      expect(dirty.status).toBe(0)
      expect(dirty.stdout).toContain('+export const keep = 9')
      expect(dirty.stdout).not.toContain('+export const keep = 2')
      const oldSource = runShell(
        repo.root,
        'git -C "$CHECKOUT_PATH" show "$BASE_SHA":src/gone.ts',
        vars,
      )
      expect(oldSource.stdout).toContain('export const gone = 1')
    } finally {
      repo.cleanup()
    }
  })
})

interface ShellResult {
  status: number | null
  stdout: string
  stderr: string
}

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync(
    'git',
    [
      '-c',
      'user.name=Review Test',
      '-c',
      'user.email=review@example.test',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.autocrlf=false',
      ...args,
    ],
    { cwd, encoding: 'utf8' },
  )
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`)
  }
  return result.stdout.trim()
}

// Fixture shells get an explicit environment, not the parent's.
const SYSTEM_PATH = '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin'

function runShell(
  cwd: string,
  script: string,
  env: Record<string, string>,
): ShellResult {
  const result = spawnSync('/bin/bash', ['-c', script], {
    cwd,
    encoding: 'utf8',
    env: { PATH: SYSTEM_PATH, HOME: cwd, ...env },
  })
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  }
}

function writeFile(root: string, relativePath: string, text: string): void {
  const target = path.join(root, relativePath)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, text)
}

interface Pinned {
  checkout: string
  base: string
  head: string
  headCommit: string
  fingerprint: string
  status: string[]
  counts: string[]
  untracked: string[]
}

type Scalar = 'checkout' | 'base' | 'headCommit' | 'head' | 'fingerprint'
type Rows = 'status' | 'counts' | 'untracked'

// HEAD_COMMIT: precedes HEAD: so the longer prefix wins.
const SCALAR_PREFIXES: readonly (readonly [string, Scalar])[] = [
  ['CHECKOUT:', 'checkout'],
  ['BASE:', 'base'],
  ['HEAD_COMMIT:', 'headCommit'],
  ['HEAD:', 'head'],
  ['FINGERPRINT:', 'fingerprint'],
]
const ROW_MARKERS: Readonly<Record<string, Rows>> = {
  'STATUS:': 'status',
  'COUNTS:': 'counts',
  'UNTRACKED:': 'untracked',
}

function parsePinned(stdout: string): Pinned {
  const pinned: Pinned = {
    checkout: '',
    base: '',
    head: '',
    headCommit: '',
    fingerprint: '',
    status: [],
    counts: [],
    untracked: [],
  }
  let current: Rows | null = null
  for (const line of stdout.split('\n')) {
    const marker = ROW_MARKERS[line]
    const scalar = SCALAR_PREFIXES.find(([prefix]) => line.startsWith(prefix))
    if (marker) current = marker
    else if (scalar) pinned[scalar[1]] = line.slice(scalar[0].length)
    else if (line.length > 0 && current) pinned[current].push(line)
  }
  return pinned
}

function makeRepo(prefix = 'ce-review-pin-'): {
  root: string
  base: string
  cleanup: () => void
} {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  git(root, 'init', '-q', '-b', 'main')
  writeFile(root, 'src/keep.ts', 'export const keep = 1\n')
  writeFile(
    root,
    'src/policy.ts',
    'export const allow = false\nexport const tail = 1\n',
  )
  fs.mkdirSync(path.join(root, 'assets'), { recursive: true })
  fs.writeFileSync(
    path.join(root, 'assets/blob.bin'),
    Buffer.from([0, 1, 2, 3, 4, 5]),
  )
  writeFile(root, 'src/gone.ts', 'export const gone = 1\nexport const g2 = 2\n')
  writeFile(
    root,
    'src/old-name.ts',
    'export const moved = 1\nexport const m2 = 2\nexport const m3 = 3\n',
  )
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', 'base')
  const base = git(root, 'rev-parse', 'HEAD')
  git(root, 'checkout', '-q', '-b', 'topic')
  fs.rmSync(path.join(root, 'src/gone.ts'))
  git(root, 'mv', 'src/old-name.ts', 'src/new-name.ts')
  writeFile(root, 'src/keep.ts', 'export const keep = 2\nexport const k2 = 3\n')
  writeFile(root, 'src/added.ts', 'export const added = 1\n')
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', 'topic')
  return {
    root,
    base,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  }
}

describe('ce:review pinned scope: the documented capture, run for real', () => {
  test('a clean checkout pins the head commit and a manifest with every status', () => {
    const repo = makeRepo()
    try {
      const run = runShell(repo.root, PIN_SCRIPT, { BASE: repo.base })
      expect(run.status).toBe(0)
      const pinned = parsePinned(run.stdout)
      expect(pinned.checkout).toBe(repo.root)
      expect(pinned.base).toBe(repo.base)
      expect(pinned.head).toBe(git(repo.root, 'rev-parse', 'HEAD'))
      expect(pinned.headCommit).toBe(pinned.head)
      const byStatus = new Map(
        pinned.status.map((row) => [row.split('\t')[0]?.[0], row]),
      )
      expect(byStatus.get('A')).toBe('A\tsrc/added.ts')
      expect(byStatus.get('M')).toBe('M\tsrc/keep.ts')
      expect(byStatus.get('D')).toBe('D\tsrc/gone.ts')
      expect(byStatus.get('R')).toMatch(
        /^R\d+\tsrc\/old-name\.ts\tsrc\/new-name\.ts$/,
      )
      expect(pinned.counts).toContain('1\t0\tsrc/added.ts')
      expect(pinned.counts).toContain('0\t2\tsrc/gone.ts')
      expect(pinned.counts.some((row) => row.includes('=>'))).toBe(true)
    } finally {
      repo.cleanup()
    }
  })

  test('a user config that turns rename detection off does not change the manifest', () => {
    const repo = makeRepo()
    try {
      const run = runShell(repo.root, PIN_SCRIPT, {
        BASE: repo.base,
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: 'diff.renames',
        GIT_CONFIG_VALUE_0: 'false',
      })
      expect(run.status).toBe(0)
      const pinned = parsePinned(run.stdout)
      expect(pinned.status.some((row) => /^R\d+\t/.test(row))).toBe(true)
      expect(pinned.status.some((row) => row === 'D\tsrc/old-name.ts')).toBe(
        false,
      )
    } finally {
      repo.cleanup()
    }
  })

  test('a dirty checkout pins the head as the working tree and keeps the head commit', () => {
    const repo = makeRepo()
    try {
      writeFile(repo.root, 'src/keep.ts', 'export const keep = 9\n')
      writeFile(repo.root, 'src/untracked.ts', 'export const u = 1\n')
      const run = runShell(repo.root, PIN_SCRIPT, { BASE: repo.base })
      expect(run.status).toBe(0)
      const pinned = parsePinned(run.stdout)
      expect(pinned.head).toBe('working tree')
      expect(pinned.headCommit).toBe(git(repo.root, 'rev-parse', 'HEAD'))
      expect(pinned.untracked).toEqual(['src/untracked.ts'])
      expect(pinned.status.map((row) => row.split('\t')[1])).toContain(
        'src/keep.ts',
      )
    } finally {
      repo.cleanup()
    }
  })

  test('a per-path read matches the pinned head, and a deleted file reads from the base', () => {
    const repo = makeRepo()
    try {
      const committed = git(
        repo.root,
        'diff',
        '-U10',
        repo.base,
        'HEAD',
        '--',
        'src/keep.ts',
      )
      writeFile(repo.root, 'src/keep.ts', 'export const keep = 9\n')
      const workingTree = git(
        repo.root,
        'diff',
        '-U10',
        repo.base,
        '--',
        'src/keep.ts',
      )
      expect(committed).toContain('+export const keep = 2')
      expect(workingTree).toContain('+export const keep = 9')
      expect(workingTree).not.toContain('+export const keep = 2')
      expect(git(repo.root, 'show', `${repo.base}:src/gone.ts`)).toContain(
        'export const gone = 1',
      )
      expect(git(repo.root, 'show', `${repo.base}:src/old-name.ts`)).toContain(
        'export const moved = 1',
      )
    } finally {
      repo.cleanup()
    }
  })

  test('an unresolvable base stops before any manifest is printed', () => {
    const repo = makeRepo()
    try {
      const run = runShell(repo.root, PIN_SCRIPT, { BASE: 'no-such-ref' })
      expect(run.status).not.toBe(0)
      expect(run.stdout).toMatch(/^ERROR:/m)
      expect(run.stdout).not.toMatch(/^STATUS:/m)
    } finally {
      repo.cleanup()
    }
  })

  test('an unresolvable head stops before any manifest is printed', () => {
    const repo = makeRepo()
    try {
      // An orphan branch has no commit, so the base resolves and the head does not.
      git(repo.root, 'checkout', '-q', '--orphan', 'unborn')
      const run = runShell(repo.root, PIN_SCRIPT, { BASE: repo.base })
      expect(run.status).not.toBe(0)
      expect(run.stdout).toMatch(/^ERROR: head/m)
      expect(run.stdout).not.toMatch(/^STATUS:/m)
    } finally {
      repo.cleanup()
    }
  })

  function recheck(root: string, base: string): Pinned {
    const run = runShell(root, RECHECK_SCRIPT, { BASE_SHA: base })
    expect(run.status).toBe(0)
    return parsePinned(run.stdout)
  }

  function pin(repo: { root: string; base: string }): Pinned {
    const run = runShell(repo.root, PIN_SCRIPT, { BASE: repo.base })
    expect(run.status).toBe(0)
    return parsePinned(run.stdout)
  }

  /** The comparison the skill tells the parent to make. */
  function moved(pinned: Pinned, again: Pinned): boolean {
    return (
      pinned.head !== again.head ||
      pinned.headCommit !== again.headCommit ||
      pinned.fingerprint !== again.fingerprint
    )
  }

  function numstat(root: string, base: string): string {
    return git(root, 'diff', '--numstat', '-M', base)
  }

  test('the pin prints a fingerprint of the tracked review state', () => {
    const repo = makeRepo()
    try {
      expect(pin(repo).fingerprint).toMatch(/^[0-9a-f]{40,64}$/)
    } finally {
      repo.cleanup()
    }
  })

  test('an untouched checkout re-resolves to exactly the pinned state', () => {
    const repo = makeRepo()
    try {
      const pinned = pin(repo)
      expect(moved(pinned, recheck(repo.root, pinned.base))).toBe(false)
      writeFile(repo.root, 'src/keep.ts', 'export const keep = 9\n')
      const dirty = pin(repo)
      expect(moved(dirty, recheck(repo.root, dirty.base))).toBe(false)
    } finally {
      repo.cleanup()
    }
  })

  test('a new commit moves the head', () => {
    const repo = makeRepo()
    try {
      const pinned = pin(repo)
      writeFile(repo.root, 'src/keep.ts', 'export const keep = 10\n')
      git(repo.root, 'commit', '-q', '-am', 'later')
      const again = recheck(repo.root, pinned.base)
      expect(again.headCommit).not.toBe(pinned.headCommit)
      expect(moved(pinned, again)).toBe(true)
    } finally {
      repo.cleanup()
    }
  })

  test('a working tree edit that changes the line counts is detected', () => {
    const repo = makeRepo()
    try {
      writeFile(repo.root, 'src/keep.ts', 'export const keep = 9\n')
      const pinned = pin(repo)
      expect(pinned.head).toBe('working tree')
      writeFile(
        repo.root,
        'src/keep.ts',
        'export const keep = 9\nexport const more = 1\nexport const extra = 2\n',
      )
      expect(moved(pinned, recheck(repo.root, pinned.base))).toBe(true)
    } finally {
      repo.cleanup()
    }
  })

  test('a same-count edit to an already-edited line is detected', () => {
    const repo = makeRepo()
    try {
      writeFile(
        repo.root,
        'src/policy.ts',
        'export const allow = false // edited\nexport const tail = 1\n',
      )
      const pinned = pin(repo)
      const countsBefore = numstat(repo.root, pinned.base)
      writeFile(
        repo.root,
        'src/policy.ts',
        'export const allow = true // edited\nexport const tail = 1\n',
      )
      const again = recheck(repo.root, pinned.base)
      // HEAD, the dirty state and the line counts are all unchanged.
      expect(again.head).toBe(pinned.head)
      expect(again.headCommit).toBe(pinned.headCommit)
      expect(numstat(repo.root, pinned.base)).toBe(countsBefore)
      expect(moved(pinned, again)).toBe(true)
    } finally {
      repo.cleanup()
    }
  })

  test('replacing a binary file with other bytes of the same size is detected', () => {
    const repo = makeRepo()
    try {
      fs.writeFileSync(
        path.join(repo.root, 'assets/blob.bin'),
        Buffer.from([0, 9, 9, 9, 9, 9]),
      )
      const pinned = pin(repo)
      const countsBefore = numstat(repo.root, pinned.base)
      fs.writeFileSync(
        path.join(repo.root, 'assets/blob.bin'),
        Buffer.from([0, 7, 7, 7, 7, 7]),
      )
      const again = recheck(repo.root, pinned.base)
      expect(numstat(repo.root, pinned.base)).toBe(countsBefore)
      expect(again.head).toBe(pinned.head)
      expect(moved(pinned, again)).toBe(true)
    } finally {
      repo.cleanup()
    }
  })

  test('a mode change to a tracked file is detected', () => {
    const repo = makeRepo()
    try {
      writeFile(repo.root, 'src/keep.ts', 'export const keep = 9\n')
      const pinned = pin(repo)
      const countsBefore = numstat(repo.root, pinned.base)
      fs.chmodSync(path.join(repo.root, 'src/keep.ts'), 0o755)
      const again = recheck(repo.root, pinned.base)
      expect(numstat(repo.root, pinned.base)).toBe(countsBefore)
      expect(again.head).toBe(pinned.head)
      expect(moved(pinned, again)).toBe(true)
    } finally {
      repo.cleanup()
    }
  })

  test('a commit head that becomes dirty no longer re-resolves to the pinned head', () => {
    const repo = makeRepo()
    try {
      const pinned = pin(repo)
      writeFile(repo.root, 'src/keep.ts', 'export const keep = 11\n')
      const again = recheck(repo.root, pinned.base)
      expect(again.head).toBe('working tree')
      expect(moved(pinned, again)).toBe(true)
    } finally {
      repo.cleanup()
    }
  })

  test('an unmerged path is an unsupported manifest status and ends the pin before any manifest', () => {
    const repo = makeRepo()
    try {
      git(repo.root, 'checkout', '-q', '-b', 'other', repo.base)
      writeFile(repo.root, 'src/keep.ts', 'export const keep = 99\n')
      git(repo.root, 'commit', '-q', '-am', 'other')
      const merge = spawnSync(
        'git',
        [
          '-c',
          'user.name=t',
          '-c',
          'user.email=t@t',
          'merge',
          '--no-ff',
          '--no-edit',
          'topic',
        ],
        { cwd: repo.root, encoding: 'utf8' },
      )
      expect(merge.status).not.toBe(0)
      // The scenario is real: git itself reports the path as unmerged.
      expect(git(repo.root, 'ls-files', '--unmerged')).toContain('src/keep.ts')
      const run = runShell(repo.root, PIN_SCRIPT, { BASE: repo.base })
      expect(run.status).not.toBe(0)
      expect(run.stdout).toMatch(/^ERROR: manifest status unsupported/m)
      expect(run.stdout).not.toMatch(/^STATUS:/m)
      expect(run.stdout).not.toMatch(/^FINGERPRINT:/m)
    } finally {
      repo.cleanup()
    }
  })

  test('a manifest status outside A, M, D, R and T ends the pin before any manifest', () => {
    const repo = makeRepo()
    const shim = fs.mkdtempSync(path.join(os.tmpdir(), 'ce-review-shim-'))
    try {
      const realGit = SYSTEM_PATH.split(':')
        .map((dir) => path.join(dir, 'git'))
        .find((candidate) => fs.existsSync(candidate))
      expect(realGit).toBeDefined()
      // A shim stands in for git only where the manifest is listed.
      fs.writeFileSync(
        path.join(shim, 'git'),
        `#!/bin/bash\nif [ "$1" = diff ] && [[ " $* " == *" --name-status "* ]]; then printf 'X\\tsrc/x.ts\\n'; exit 0; fi\nexec "${realGit}" "$@"\n`,
        { mode: 0o755 },
      )
      const run = runShell(repo.root, PIN_SCRIPT, {
        BASE: repo.base,
        PATH: `${shim}:${SYSTEM_PATH}`,
      })
      expect(run.status).not.toBe(0)
      expect(run.stdout).toMatch(/^ERROR: manifest status unsupported/m)
      expect(run.stdout).not.toMatch(/^STATUS:/m)
      // The same shim without the bad status pins normally, so the shim is not the cause.
      const ok = runShell(repo.root, PIN_SCRIPT, { BASE: repo.base })
      expect(ok.status).toBe(0)
    } finally {
      fs.rmSync(shim, { recursive: true, force: true })
      repo.cleanup()
    }
  })

  test('a re-check against an unresolvable base fails instead of printing a fingerprint', () => {
    const repo = makeRepo()
    try {
      const run = runShell(repo.root, RECHECK_SCRIPT, {
        BASE_SHA: 'no-such-ref',
      })
      expect(run.status).not.toBe(0)
      expect(run.stdout).toMatch(/^ERROR:/m)
      expect(run.stdout).not.toMatch(/^FINGERPRINT:/m)
    } finally {
      repo.cleanup()
    }
  })

  test('a re-check with an unresolvable head fails', () => {
    const repo = makeRepo()
    try {
      git(repo.root, 'checkout', '-q', '--orphan', 'unborn')
      const run = runShell(repo.root, RECHECK_SCRIPT, { BASE_SHA: repo.base })
      expect(run.status).not.toBe(0)
      expect(run.stdout).toMatch(/^ERROR: head/m)
      expect(run.stdout).not.toMatch(/^FINGERPRINT:/m)
    } finally {
      repo.cleanup()
    }
  })
})
