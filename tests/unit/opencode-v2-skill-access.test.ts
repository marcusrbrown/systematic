import {
  afterEach,
  beforeEach,
  describe,
  expect,
  type Mock,
  spyOn,
  test,
} from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Plugin } from '@opencode/plugin'

import {
  createSafeGuard,
  type V2InstallInput,
  type V2Snapshot,
} from '../../src/lib/opencode-v2.js'
import {
  allowsSkillAccess,
  createToolTracker,
  installSkillAccess,
  isInsideSkillsRoot,
  READ_CLASS_TOOLS,
  type RealPath,
  resolveReal,
  type SkillAccessRequest,
  skillsRootOf,
  type ToolCallEvent,
  type ToolOf,
} from '../../src/lib/opencode-v2-skill-access.js'

const ROOT = '/pkg/skills'

/** A `realpath` over a fixed set of existing paths; links map a path to its target. */
function fakeRealPath(
  existing: readonly string[],
  links: Record<string, string> = {},
): RealPath {
  return (target) => {
    let current = target
    for (const [from, to] of Object.entries(links)) {
      if (current === from) current = to
      else if (current.startsWith(`${from}/`))
        current = to + current.slice(from.length)
    }
    if (!existing.includes(current)) {
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    }
    return current
  }
}

const EXISTING = [
  '/',
  '/pkg',
  ROOT,
  `${ROOT}/ce-review`,
  `${ROOT}/ce-review/references`,
  '/pkg/skills-other',
  '/pkg/skills-other/x',
  '/elsewhere',
  '/elsewhere/dir',
]
const real = fakeRealPath(EXISTING)

/** `inner`, except that a path at or below `at` fails with an error of `code` (none when `code` is undefined). */
function failingAt(
  at: string,
  code: string | undefined,
  inner = real,
): RealPath {
  return (target) => {
    if (target === at || target.startsWith(`${at}/`)) {
      throw Object.assign(new Error(code ?? 'failed'), code ? { code } : {})
    }
    return inner(target)
  }
}

const SESSION = 'ses_one'
const MESSAGE = 'msg_one'
const CALL = 'call_one'

const READ_TARGET = `${ROOT}/ce-review/references/diff-scope.md`

/** A tool table that knows one call, made by `tool`; a `read` names `path`, a file inside the root unless told otherwise. */
const callBy =
  (
    tool: string,
    path: string | undefined = tool === 'read' ? READ_TARGET : undefined,
  ): ToolOf =>
  (sessionID, messageID, callID) =>
    sessionID === SESSION && messageID === MESSAGE && callID === CALL
      ? path === undefined
        ? { tool }
        : { tool, path }
      : undefined

function request(
  overrides: Partial<SkillAccessRequest> = {},
): SkillAccessRequest {
  return {
    sessionID: SESSION,
    action: 'external_directory',
    effect: 'ask',
    resources: [`${ROOT}/ce-review/references/*`],
    source: { type: 'tool', messageID: MESSAGE, id: CALL },
    ...overrides,
  }
}

describe('isInsideSkillsRoot', () => {
  test('a nested directory glob is inside', () => {
    expect(
      isInsideSkillsRoot(`${ROOT}/ce-review/references/*`, ROOT, real),
    ).toBe(true)
  })

  test('a skill directory is inside', () => {
    expect(isInsideSkillsRoot(`${ROOT}/ce-review/*`, ROOT, real)).toBe(true)
  })

  test('the root itself is inside, as a glob and as a bare path', () => {
    expect(isInsideSkillsRoot(`${ROOT}/*`, ROOT, real)).toBe(true)
    expect(isInsideSkillsRoot(ROOT, ROOT, real)).toBe(true)
  })

  test('a sibling that shares the root as a name prefix is outside', () => {
    expect(isInsideSkillsRoot('/pkg/skills-other/*', ROOT, real)).toBe(false)
    expect(isInsideSkillsRoot('/pkg/skills-other/x/*', ROOT, real)).toBe(false)
  })

  test('the parent of the root and an unrelated directory are outside', () => {
    expect(isInsideSkillsRoot('/pkg/*', ROOT, real)).toBe(false)
    expect(isInsideSkillsRoot('/elsewhere/dir/*', ROOT, real)).toBe(false)
  })

  test('a relative path is outside', () => {
    expect(isInsideSkillsRoot('skills/ce-review/*', ROOT, real)).toBe(false)
    expect(isInsideSkillsRoot('./*', ROOT, real)).toBe(false)
  })

  test('a wildcard anywhere but the one trailing segment is refused', () => {
    expect(isInsideSkillsRoot(`${ROOT}/*/references/*`, ROOT, real)).toBe(false)
    expect(isInsideSkillsRoot(`${ROOT}/ce-*/*`, ROOT, real)).toBe(false)
    expect(isInsideSkillsRoot(`${ROOT}/ce-review/?`, ROOT, real)).toBe(false)
    expect(isInsideSkillsRoot(`${ROOT}/**`, ROOT, real)).toBe(false)
    expect(isInsideSkillsRoot('*', ROOT, real)).toBe(false)
    expect(isInsideSkillsRoot('/*', ROOT, real)).toBe(false)
  })

  test('a path that climbs out with .. is outside', () => {
    expect(isInsideSkillsRoot(`${ROOT}/../elsewhere/*`, ROOT, real)).toBe(false)
    expect(isInsideSkillsRoot(`${ROOT}/ce-review/../../*`, ROOT, real)).toBe(
      false,
    )
  })

  test('a directory symlink inside the root that points out is outside', () => {
    const linked = fakeRealPath(EXISTING, {
      [`${ROOT}/ce-review/evil`]: '/elsewhere/dir',
    })
    expect(isInsideSkillsRoot(`${ROOT}/ce-review/evil/*`, ROOT, linked)).toBe(
      false,
    )
  })

  test('a directory symlink inside the root that points elsewhere inside it is inside', () => {
    const linked = fakeRealPath(EXISTING, {
      [`${ROOT}/alias`]: `${ROOT}/ce-review`,
    })
    expect(isInsideSkillsRoot(`${ROOT}/alias/references/*`, ROOT, linked)).toBe(
      true,
    )
  })

  test('a directory that does not exist yet resolves through its nearest existing ancestor', () => {
    expect(isInsideSkillsRoot(`${ROOT}/ce-review/new-dir/*`, ROOT, real)).toBe(
      true,
    )
    expect(isInsideSkillsRoot('/elsewhere/dir/new/*', ROOT, real)).toBe(false)
  })

  test('a not-yet-existing directory below a symlink that points out is outside', () => {
    const linked = fakeRealPath(EXISTING, {
      [`${ROOT}/ce-review/evil`]: '/elsewhere/dir',
    })
    expect(
      isInsideSkillsRoot(`${ROOT}/ce-review/evil/new/*`, ROOT, linked),
    ).toBe(false)
  })
})

describe('isInsideSkillsRoot when a path cannot be read', () => {
  test('a resource below the root that fails with anything but a missing path is not inside', () => {
    for (const code of ['EACCES', 'ELOOP', 'EIO', undefined]) {
      expect(
        isInsideSkillsRoot(
          `${ROOT}/ce-review/references/*`,
          ROOT,
          failingAt(`${ROOT}/ce-review`, code),
        ),
      ).toBe(false)
    }
  })

  test('the root is the anchor as given: it is not resolved again, so a root that would fail to resolve does not matter here', () => {
    const rootOnlyFails: RealPath = (target) => {
      if (target === ROOT) {
        throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
      }
      return real(target)
    }
    expect(isInsideSkillsRoot(`${ROOT}/ce-review/*`, ROOT, rootOnlyFails)).toBe(
      true,
    )
  })

  test('a request inside the original real root is judged against it, and one inside the place a later resolution would send the root keeps the ask', () => {
    // After install a `realpath` sends the root path itself somewhere else.
    const moved: RealPath = (target) =>
      target === ROOT ? '/elsewhere/dir' : real(target)
    expect(
      isInsideSkillsRoot(`${ROOT}/ce-review/references/*`, ROOT, moved),
    ).toBe(true)
    expect(isInsideSkillsRoot('/elsewhere/dir/*', ROOT, moved)).toBe(false)
    expect(isInsideSkillsRoot(`${ROOT}/*`, ROOT, moved)).toBe(false)
    expect(allowsSkillAccess(request(), ROOT, callBy('read'), moved)).toBe(true)
    expect(
      allowsSkillAccess(
        request({ resources: ['/elsewhere/dir/*'] }),
        ROOT,
        callBy('grep'),
        moved,
      ),
    ).toBe(false)
  })

  test('a missing path (ENOENT) still resolves through its nearest existing ancestor', () => {
    expect(isInsideSkillsRoot(`${ROOT}/ce-review/not-yet/*`, ROOT, real)).toBe(
      true,
    )
    expect(isInsideSkillsRoot('/elsewhere/dir/not-yet/*', ROOT, real)).toBe(
      false,
    )
  })
})

describe('skillsRootOf', () => {
  test('a skills directory that is a real child of the package gives its real path', () => {
    expect(skillsRootOf('/pkg', real)).toBe('/pkg/skills')
  })

  test('a package reached through a link gives the real skills path under the real package', () => {
    const linked = fakeRealPath(
      [...EXISTING, '/store', '/store/pkg', '/store/pkg/skills'],
      {
        '/pkg': '/store/pkg',
      },
    )
    expect(skillsRootOf('/pkg', linked)).toBe('/store/pkg/skills')
  })

  test('a skills directory that is a link leading outside the package allows nothing', () => {
    const linked = fakeRealPath(EXISTING, { '/pkg/skills': '/elsewhere/dir' })
    expect(skillsRootOf('/pkg', linked)).toBeUndefined()
  })

  test('a skills directory that links to the package root or above allows nothing', () => {
    for (const target of ['/pkg', '/']) {
      const linked = fakeRealPath(EXISTING, { '/pkg/skills': target })
      expect(skillsRootOf('/pkg', linked)).toBeUndefined()
    }
  })

  test('a skills directory that links to another place inside the package is accepted by its real path', () => {
    const linked = fakeRealPath([...EXISTING, '/pkg/dist-skills'], {
      '/pkg/skills': '/pkg/dist-skills',
    })
    expect(skillsRootOf('/pkg', linked)).toBe('/pkg/dist-skills')
  })

  test('a package or skills directory that fails with anything but a missing path allows nothing', () => {
    for (const code of ['EACCES', 'ELOOP', 'EIO', undefined]) {
      expect(
        skillsRootOf('/pkg', failingAt('/pkg/skills', code)),
      ).toBeUndefined()
      expect(skillsRootOf('/pkg', failingAt('/pkg', code))).toBeUndefined()
    }
  })

  test('a package that does not exist resolves textually, skills below it', () => {
    expect(skillsRootOf('/nowhere/pkg', fakeRealPath([]))).toBe(
      '/nowhere/pkg/skills',
    )
  })
})

describe('resolveReal', () => {
  test('returns the real path of an existing path', () => {
    expect(resolveReal(`${ROOT}/ce-review`, real)).toBe(`${ROOT}/ce-review`)
  })

  test('appends the missing tail to the real path of the nearest existing ancestor', () => {
    const linked = fakeRealPath(EXISTING, { '/pkg/link': '/elsewhere/dir' })
    expect(resolveReal('/pkg/link/a/b', linked)).toBe('/elsewhere/dir/a/b')
  })

  test('falls back to the textual path when nothing exists', () => {
    expect(resolveReal('/nowhere/at/all', fakeRealPath([]))).toBe(
      '/nowhere/at/all',
    )
  })

  test('a component that is a file (ENOTDIR) falls back like a missing path', () => {
    const notDirectory: RealPath = (target) => {
      if (target === `${ROOT}/ce-review/file/inner`) {
        throw Object.assign(new Error('ENOTDIR'), { code: 'ENOTDIR' })
      }
      return real(target)
    }
    expect(resolveReal(`${ROOT}/ce-review/file/inner`, notDirectory)).toBe(
      `${ROOT}/ce-review/file/inner`,
    )
  })

  test('any failure but a missing path leaves the path unresolved', () => {
    for (const code of ['EACCES', 'ELOOP', 'EIO', undefined]) {
      expect(
        resolveReal(
          `${ROOT}/ce-review/references`,
          failingAt(`${ROOT}/ce-review`, code),
        ),
      ).toBeUndefined()
    }
  })

  test('a failure other than a missing path stops the walk up instead of retrying the parent', () => {
    const seen: string[] = []
    const record: RealPath = (target) => {
      seen.push(target)
      throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
    }
    expect(resolveReal(`${ROOT}/ce-review/references`, record)).toBeUndefined()
    expect(seen).toEqual([`${ROOT}/ce-review/references`])
  })
})

describe('allowsSkillAccess', () => {
  test('an external_directory ask inside the root from a read-class tool is allowed', () => {
    for (const tool of ['read', 'grep', 'glob']) {
      expect(allowsSkillAccess(request(), ROOT, callBy(tool), real)).toBe(true)
    }
  })

  test('the read-class allowlist is the host readers and four read-only code tools', () => {
    expect([...READ_CLASS_TOOLS].sort()).toEqual([
      'aft_outline',
      'aft_search',
      'aft_zoom',
      'ast_grep_search',
      'glob',
      'grep',
      'read',
    ])
  })

  test('each listed code tool is allowed on a directory ask inside the root', () => {
    for (const tool of [
      'aft_outline',
      'aft_zoom',
      'aft_search',
      'ast_grep_search',
    ]) {
      expect(allowsSkillAccess(request(), ROOT, callBy(tool), real)).toBe(true)
    }
  })

  test('a write, an edit, a shell call and a tool nobody listed keep the ask', () => {
    for (const tool of [
      'write',
      'edit',
      'shell',
      'execute',
      'subagent',
      'webfetch',
      'some_plugin_tool',
      'Read',
      'ast_grep_replace',
      'aft_inspect',
      'aft_callgraph',
      'aft_conflicts',
      'aft_safety',
      'aft_code_read',
      'aft_code_grep',
    ]) {
      expect(allowsSkillAccess(request(), ROOT, callBy(tool), real)).toBe(false)
    }
  })

  test('a read of a file inside the root is allowed, and so is a read of the root directory', () => {
    expect(
      allowsSkillAccess(request(), ROOT, callBy('read', READ_TARGET), real),
    ).toBe(true)
    expect(
      allowsSkillAccess(
        request({ resources: [`${ROOT}/*`] }),
        ROOT,
        callBy('read', ROOT),
        real,
      ),
    ).toBe(true)
  })

  test('a read whose input names no usable path keeps the ask', () => {
    const noPath: ToolOf = (...args) => {
      const call = callBy('read')(...args)
      return call === undefined ? undefined : { tool: call.tool }
    }
    expect(allowsSkillAccess(request(), ROOT, noPath, real)).toBe(false)
  })

  test('a read of a relative or home-relative path keeps the ask, whatever its directory resource says', () => {
    for (const relative of [
      'ce-review/references/diff-scope.md',
      './diff-scope.md',
      '../skills/ce-review/references/diff-scope.md',
      '~/diff-scope.md',
      '',
    ]) {
      expect(
        allowsSkillAccess(request(), ROOT, callBy('read', relative), real),
      ).toBe(false)
    }
  })

  test('a read of a file outside the root keeps the ask even though the resource is inside', () => {
    for (const target of [
      '/elsewhere/dir/note.txt',
      '/pkg/skills-other/x/file.md',
      `${ROOT}/../elsewhere/note.txt`,
    ]) {
      expect(
        allowsSkillAccess(request(), ROOT, callBy('read', target), real),
      ).toBe(false)
    }
  })

  test('a read of a file symlink that leads out keeps the ask, one that stays inside does not', () => {
    const linked = fakeRealPath(
      [
        ...EXISTING,
        '/elsewhere/dir/note.txt',
        `${ROOT}/ce-review/references/real.md`,
      ],
      {
        [`${ROOT}/ce-review/references/leak.md`]: '/elsewhere/dir/note.txt',
        [`${ROOT}/ce-review/references/alias.md`]: `${ROOT}/ce-review/references/real.md`,
      },
    )
    expect(
      allowsSkillAccess(
        request(),
        ROOT,
        callBy('read', `${ROOT}/ce-review/references/leak.md`),
        linked,
      ),
    ).toBe(false)
    expect(
      allowsSkillAccess(
        request(),
        ROOT,
        callBy('read', `${ROOT}/ce-review/references/alias.md`),
        linked,
      ),
    ).toBe(true)
  })

  test('grep and glob are checked by directory only, whatever their input holds', () => {
    for (const tool of ['grep', 'glob']) {
      expect(
        allowsSkillAccess(request(), ROOT, callBy(tool, '/elsewhere/x'), real),
      ).toBe(true)
    }
  })

  test('a call the tracker does not know keeps the ask', () => {
    expect(allowsSkillAccess(request(), ROOT, () => undefined, real)).toBe(
      false,
    )
    expect(
      allowsSkillAccess(
        request({ source: { type: 'tool', messageID: MESSAGE, id: 'other' } }),
        ROOT,
        callBy('read'),
        real,
      ),
    ).toBe(false)
    expect(
      allowsSkillAccess(
        request({ sessionID: 'ses_two' }),
        ROOT,
        callBy('read'),
        real,
      ),
    ).toBe(false)
  })

  test('a request with no usable source keeps the ask', () => {
    for (const source of [
      undefined,
      null,
      'tool',
      {},
      { type: 'tool', messageID: MESSAGE },
      { type: 'tool', id: CALL },
      { type: 'session', messageID: MESSAGE, id: CALL },
      { type: 'tool', messageID: 1, id: CALL },
    ]) {
      expect(
        allowsSkillAccess(request({ source }), ROOT, callBy('read'), real),
      ).toBe(false)
    }
    expect(
      allowsSkillAccess(
        request({ sessionID: undefined }),
        ROOT,
        callBy('read'),
        real,
      ),
    ).toBe(false)
  })

  test('an action other than external_directory is left alone', () => {
    for (const action of ['read', 'edit', 'shell', 'skill', 'webfetch']) {
      expect(
        allowsSkillAccess(request({ action }), ROOT, callBy('read'), real),
      ).toBe(false)
    }
  })

  test('a deny is never touched, and an allow needs no change', () => {
    for (const effect of ['deny', 'allow']) {
      expect(
        allowsSkillAccess(request({ effect }), ROOT, callBy('read'), real),
      ).toBe(false)
    }
  })

  test('every resource must be inside: one outside resource keeps the ask', () => {
    expect(
      allowsSkillAccess(
        request({
          resources: [`${ROOT}/ce-review/*`, '/elsewhere/dir/*'],
        }),
        ROOT,
        callBy('read'),
        real,
      ),
    ).toBe(false)
    expect(
      allowsSkillAccess(
        request({
          resources: [`${ROOT}/ce-review/*`, `${ROOT}/ce-review/references/*`],
        }),
        ROOT,
        callBy('read'),
        real,
      ),
    ).toBe(true)
  })

  test('a resource that cannot be read keeps the ask, whichever error the file system gives', () => {
    for (const code of ['EACCES', 'ELOOP', 'EIO', undefined]) {
      expect(
        allowsSkillAccess(
          request(),
          ROOT,
          callBy('read'),
          failingAt(`${ROOT}/ce-review`, code),
        ),
      ).toBe(false)
    }
  })

  test('a request with no resources keeps the ask', () => {
    expect(
      allowsSkillAccess(request({ resources: [] }), ROOT, callBy('read'), real),
    ).toBe(false)
  })
})

describe('createToolTracker', () => {
  const event = (overrides: Partial<ToolCallEvent> = {}): ToolCallEvent => ({
    tool: 'read',
    sessionID: SESSION,
    messageID: MESSAGE,
    id: CALL,
    ...overrides,
  })

  test('a call is known between begin and end', () => {
    const tracker = createToolTracker()
    expect(tracker.toolOf(SESSION, MESSAGE, CALL)).toBeUndefined()
    tracker.begin(event())
    expect(tracker.toolOf(SESSION, MESSAGE, CALL)?.tool).toBe('read')
    tracker.end(event())
    expect(tracker.toolOf(SESSION, MESSAGE, CALL)).toBeUndefined()
  })

  test('the same call id in another session or message is another call', () => {
    const tracker = createToolTracker()
    tracker.begin(event())
    tracker.begin(event({ sessionID: 'ses_two', tool: 'write' }))
    tracker.begin(event({ messageID: 'msg_two', tool: 'edit' }))
    expect(tracker.toolOf(SESSION, MESSAGE, CALL)?.tool).toBe('read')
    expect(tracker.toolOf('ses_two', MESSAGE, CALL)?.tool).toBe('write')
    expect(tracker.toolOf(SESSION, 'msg_two', CALL)?.tool).toBe('edit')
  })

  test('a read keeps the path from its input, and nothing else of the input', () => {
    const tracker = createToolTracker()
    tracker.begin(event({ input: { path: '/a/b.md', offset: 3, secret: 'x' } }))
    expect(tracker.toolOf(SESSION, MESSAGE, CALL)).toEqual({
      tool: 'read',
      path: '/a/b.md',
    })
  })

  test('a read whose input has no string path keeps the tool alone', () => {
    for (const input of [
      undefined,
      null,
      'x',
      7,
      {},
      { path: 3 },
      { filePath: '/a' },
    ]) {
      const tracker = createToolTracker()
      tracker.begin(event({ input }))
      expect(tracker.toolOf(SESSION, MESSAGE, CALL)).toEqual({ tool: 'read' })
    }
  })

  test('only a read keeps a path: another tool never has one', () => {
    const tracker = createToolTracker()
    tracker.begin(event({ tool: 'grep', input: { path: '/a/b' } }))
    expect(tracker.toolOf(SESSION, MESSAGE, CALL)).toEqual({ tool: 'grep' })
  })

  test('an event with a missing or mistyped field records nothing', () => {
    const tracker = createToolTracker()
    tracker.begin(event({ tool: undefined }))
    tracker.begin(event({ tool: 7 }))
    tracker.begin(event({ id: undefined }))
    tracker.begin(event({ sessionID: 3 }))
    expect(tracker.toolOf(SESSION, MESSAGE, CALL)).toBeUndefined()
    expect(() => tracker.end(event({ id: undefined }))).not.toThrow()
  })

  test('calls that never end are dropped oldest first, so the table stays bounded', () => {
    const tracker = createToolTracker()
    for (let index = 0; index < 1100; index++) {
      tracker.begin(event({ id: `call_${index}` }))
    }
    expect(tracker.toolOf(SESSION, MESSAGE, 'call_0')).toBeUndefined()
    expect(tracker.toolOf(SESSION, MESSAGE, 'call_1099')?.tool).toBe('read')
  })
})

describe('on the real file system', () => {
  let temp: string
  let skills: string
  let outside: string

  beforeEach(() => {
    temp = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'oc-v2-skill-access-')),
    )
    skills = path.join(temp, 'pkg/skills')
    outside = path.join(temp, 'other')
    fs.mkdirSync(path.join(skills, 'ce-review/references'), { recursive: true })
    fs.mkdirSync(outside, { recursive: true })
    fs.symlinkSync(outside, path.join(skills, 'evil'), 'dir')
  })

  afterEach(() => {
    fs.rmSync(temp, { recursive: true, force: true })
  })

  test('a reference directory is inside, and so is one for a file not written yet', () => {
    expect(
      isInsideSkillsRoot(path.join(skills, 'ce-review/references/*'), skills),
    ).toBe(true)
    expect(
      isInsideSkillsRoot(path.join(skills, 'ce-review/new-dir/*'), skills),
    ).toBe(true)
  })

  test('a directory symlink that points outside is not inside, nor is anything below it', () => {
    expect(isInsideSkillsRoot(path.join(skills, 'evil/*'), skills)).toBe(false)
    expect(isInsideSkillsRoot(path.join(skills, 'evil/new/*'), skills)).toBe(
      false,
    )
  })

  test('a read of a file symlink inside the root that points outside keeps the ask; a plain file is allowed', () => {
    const references = path.join(skills, 'ce-review/references')
    const plain = path.join(references, 'plain.md')
    const leak = path.join(references, 'leak.md')
    const secret = path.join(outside, 'secret.txt')
    fs.writeFileSync(plain, 'plain\n')
    fs.writeFileSync(secret, 'secret\n')
    fs.symlinkSync(secret, leak, 'file')
    const root = skillsRootOf(path.join(temp, 'pkg'))
    expect(root).toBe(skills)
    const asked = request({ resources: [`${references}/*`] })
    expect(allowsSkillAccess(asked, skills, callBy('read', plain))).toBe(true)
    expect(allowsSkillAccess(asked, skills, callBy('read', leak))).toBe(false)
    expect(
      allowsSkillAccess(
        asked,
        skills,
        callBy('read', path.join(references, 'not-yet.md')),
      ),
    ).toBe(true)
  })

  test('a skills directory that is a symlink out of the package allows nothing, a package reached through a link still works', () => {
    const pkg = path.join(temp, 'pkg')
    fs.renameSync(skills, path.join(temp, 'moved-skills'))
    fs.symlinkSync(path.join(temp, 'moved-skills'), skills, 'dir')
    expect(skillsRootOf(pkg)).toBeUndefined()

    fs.rmSync(skills)
    fs.renameSync(path.join(temp, 'moved-skills'), skills)
    const viaLink = path.join(temp, 'pkg-link')
    fs.symlinkSync(pkg, viaLink, 'dir')
    expect(skillsRootOf(viaLink)).toBe(skills)
  })

  test('a sibling directory and the outside directory are not inside', () => {
    fs.mkdirSync(path.join(temp, 'pkg/skills-other'))
    expect(
      isInsideSkillsRoot(path.join(temp, 'pkg/skills-other/*'), skills),
    ).toBe(false)
    expect(isInsideSkillsRoot(path.join(outside, '*'), skills)).toBe(false)
  })
})

describe('installSkillAccess', () => {
  let errorSpy: Mock<typeof console.error>

  beforeEach(() => {
    errorSpy = spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    errorSpy.mockRestore()
  })

  interface Registered {
    domain: 'permission' | 'tool'
    name: string
    callback: (event: never) => unknown
  }

  /** A host whose two hook registries record what is registered. */
  function host(options: { reject?: 'permission' | 'tool' } = {}) {
    const registered: Registered[] = []
    const registry = (domain: Registered['domain']) => ({
      async hook(name: string, callback: Registered['callback']) {
        if (options.reject === domain) {
          throw new Error('hook registry unavailable')
        }
        registered.push({ domain, name, callback })
      },
    })
    return {
      registered,
      permission: registry('permission'),
      tool: registry('tool'),
    }
  }

  function install(
    ctx: object,
    packageRoot = '/pkg',
  ): { input: V2InstallInput; reports: string[] } {
    const reports: string[] = []
    return {
      reports,
      input: {
        ctx: ctx as unknown as Plugin.Context,
        snapshot: { packageRoot } as unknown as V2Snapshot,
        guard: createSafeGuard(),
        report: (message) => reports.push(message),
      },
    }
  }

  const namesOf = (registered: readonly Registered[]) =>
    registered.map((entry) => `${entry.domain}:${entry.name}`)

  test('registers one evaluate hook and the two tool hooks that feed it', async () => {
    const fake = host()
    const { input, reports } = install(fake)
    await installSkillAccess(input)
    expect(namesOf(fake.registered)).toEqual([
      'tool:execute.before',
      'tool:execute.after',
      'permission:evaluate',
    ])
    expect(reports).toEqual([])
  })

  test('the hooks allow a read of the skills directory and nothing else', async () => {
    const temp = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'oc-v2-skill-access-hook-')),
    )
    try {
      fs.mkdirSync(path.join(temp, 'skills/ce-review'), { recursive: true })
      fs.mkdirSync(path.join(temp, 'other'))
      const fake = host()
      const { input } = install(fake, temp)
      await installSkillAccess(input)
      const [begin, end, evaluate] = fake.registered.map(
        (entry) => entry.callback as (event: object) => void,
      )
      const ask = (resource: string, id: string): SkillAccessRequest =>
        request({
          resources: [resource],
          source: { type: 'tool', messageID: MESSAGE, id },
        })
      const inside = path.join(temp, 'skills/ce-review/*')
      const elsewhere = path.join(temp, 'other/*')

      const call = (tool: string, id: string, input?: object) => ({
        tool,
        sessionID: SESSION,
        messageID: MESSAGE,
        id,
        input,
      })
      begin?.(
        call('read', 'r', { path: path.join(temp, 'skills/ce-review/a.md') }),
      )
      begin?.(call('write', 'w', { path: path.join(temp, 'skills/a.md') }))
      begin?.(call('read', 'o', { path: path.join(temp, 'other/a.md') }))
      begin?.(call('read', 'n'))
      begin?.(call('read', 'rel', { path: 'ce-review/a.md' }))
      begin?.(call('aft_outline', 'out', { target: 'ignored' }))

      const reading = ask(inside, 'r')
      evaluate?.(reading)
      expect(reading.effect).toBe('allow')

      const writing = ask(inside, 'w')
      evaluate?.(writing)
      expect(writing.effect).toBe('ask')

      const readingElsewhere = ask(elsewhere, 'o')
      evaluate?.(readingElsewhere)
      expect(readingElsewhere.effect).toBe('ask')

      const unknown = ask(inside, 'never-began')
      evaluate?.(unknown)
      expect(unknown.effect).toBe('ask')

      for (const id of ['n', 'rel']) {
        const noUsablePath = ask(inside, id)
        evaluate?.(noUsablePath)
        expect(noUsablePath.effect).toBe('ask')
      }

      const outline = ask(inside, 'out')
      evaluate?.(outline)
      expect(outline.effect).toBe('allow')

      const denied = { ...ask(inside, 'r'), effect: 'deny' }
      evaluate?.(denied)
      expect(denied.effect).toBe('deny')

      end?.(call('read', 'r'))
      const afterEnd = ask(inside, 'r')
      evaluate?.(afterEnd)
      expect(afterEnd.effect).toBe('ask')
    } finally {
      fs.rmSync(temp, { recursive: true, force: true })
    }
  })

  test('a throw inside the hook is reported and leaves the request as it was', async () => {
    const fake = host()
    const { input } = install(fake)
    await installSkillAccess(input)
    const evaluate = fake.registered.at(-1)?.callback as (event: object) => void
    const hostile = {
      action: 'external_directory',
      effect: 'ask',
      sessionID: SESSION,
      get resources(): string[] {
        throw new Error('resources unavailable')
      },
      source: { type: 'tool', messageID: MESSAGE, id: CALL },
    }
    const begin = fake.registered[0]?.callback as (event: object) => void
    begin({ tool: 'read', sessionID: SESSION, messageID: MESSAGE, id: CALL })
    expect(() => evaluate(hostile)).not.toThrow()
    expect(hostile.effect).toBe('ask')
    expect(errorSpy.mock.calls.map((call) => String(call[0]))).toEqual([
      'systematic: skill access permission hook failed: resources unavailable',
    ])
  })

  test('a skills directory that links out of the package registers nothing and reports once', async () => {
    const temp = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'oc-v2-skill-access-link-')),
    )
    try {
      fs.mkdirSync(path.join(temp, 'pkg'))
      fs.mkdirSync(path.join(temp, 'elsewhere'))
      fs.symlinkSync(
        path.join(temp, 'elsewhere'),
        path.join(temp, 'pkg/skills'),
        'dir',
      )
      const fake = host()
      const { input, reports } = install(fake, path.join(temp, 'pkg'))
      await installSkillAccess(input)
      expect(fake.registered).toEqual([])
      expect(reports).toHaveLength(1)
      expect(reports[0]).toContain('not inside the package')
    } finally {
      fs.rmSync(temp, { recursive: true, force: true })
    }
  })

  test('a skills directory swapped for a link after install does not move what is allowed', async () => {
    const temp = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'oc-v2-skill-access-swap-')),
    )
    try {
      const pkg = path.join(temp, 'pkg')
      const skills = path.join(pkg, 'skills')
      const elsewhere = path.join(temp, 'elsewhere')
      fs.mkdirSync(path.join(skills, 'ce-review'), { recursive: true })
      fs.mkdirSync(path.join(elsewhere, 'ce-review'), { recursive: true })
      const fake = host()
      const { input } = install(fake, pkg)
      await installSkillAccess(input)
      const [begin, , evaluate] = fake.registered.map(
        (entry) => entry.callback as (event: object) => void,
      )
      const ask = (directory: string, id: string): SkillAccessRequest => {
        begin?.({
          tool: 'grep',
          sessionID: SESSION,
          messageID: MESSAGE,
          id,
        })
        return request({
          resources: [`${directory}/*`],
          source: { type: 'tool', messageID: MESSAGE, id },
        })
      }

      const before = ask(path.join(skills, 'ce-review'), 'before')
      evaluate?.(before)
      expect(before.effect).toBe('allow')

      fs.renameSync(skills, path.join(temp, 'original-skills'))
      fs.symlinkSync(elsewhere, skills, 'dir')

      for (const directory of [
        path.join(elsewhere, 'ce-review'),
        path.join(skills, 'ce-review'),
      ]) {
        const swapped = ask(directory, `after-${directory}`)
        evaluate?.(swapped)
        expect(swapped.effect).toBe('ask')
      }
    } finally {
      fs.rmSync(temp, { recursive: true, force: true })
    }
  })

  test('a location with a workspace registers nothing and reports nothing', async () => {
    const fake = host()
    const { input, reports } = install({
      ...fake,
      location: { directory: '/project', workspaceID: 'wrk_remote' },
    })
    await installSkillAccess(input)
    expect(fake.registered).toEqual([])
    expect(reports).toEqual([])
  })

  test('a local location, with or without a directory, registers the hooks', async () => {
    for (const location of [{ directory: '/project' }, {}]) {
      const fake = host()
      const { input } = install({ ...fake, location })
      await installSkillAccess(input)
      expect(namesOf(fake.registered)).toEqual([
        'tool:execute.before',
        'tool:execute.after',
        'permission:evaluate',
      ])
    }
  })

  test('a host with no permission domain is tolerated and reported', async () => {
    const { input, reports } = install({ tool: host().tool })
    await installSkillAccess(input)
    expect(reports).toHaveLength(1)
    expect(reports[0]).toContain('no permission or tool hook')
  })

  test('a host with no tool hook registry is tolerated, registers nothing and is reported', async () => {
    const fake = host()
    const { input, reports } = install({ permission: fake.permission })
    await installSkillAccess(input)
    expect(fake.registered).toEqual([])
    expect(reports).toHaveLength(1)
    expect(reports[0]).toContain('no permission or tool hook')
  })

  test('a permission domain without a hook registry is tolerated and reported', async () => {
    const fake = host()
    const { input, reports } = install({
      permission: { async assert() {} },
      tool: fake.tool,
    })
    await installSkillAccess(input)
    expect(fake.registered).toEqual([])
    expect(reports).toHaveLength(1)
  })

  test('a rejected permission registration is reported and does not throw', async () => {
    const fake = host({ reject: 'permission' })
    const { input, reports } = install(fake)
    await expect(installSkillAccess(input)).resolves.toBeUndefined()
    expect(reports).toHaveLength(1)
    expect(reports[0]).toContain('registration failed')
    expect(reports[0]).toContain('hook registry unavailable')
  })

  test('a rejected tool-hook registration is reported and registers no allow', async () => {
    const fake = host({ reject: 'tool' })
    const { input, reports } = install(fake)
    await expect(installSkillAccess(input)).resolves.toBeUndefined()
    expect(namesOf(fake.registered)).toEqual([])
    expect(reports).toHaveLength(1)
    expect(reports[0]).toContain('registration failed')
  })
})
