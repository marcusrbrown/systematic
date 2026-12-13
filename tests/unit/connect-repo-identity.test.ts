import { afterEach, describe, expect, it } from 'bun:test'

import {
  isGithubOwnerRepo,
  normalizeGithubRemote,
  readRepoIdentity,
} from '../../src/lib/connect-repo-identity.js'
import { cleanupTempDirs, makeDir } from './git-worktree-fixtures'

afterEach(cleanupTempDirs)

// ── Remote normalization ────────────────────────────────────────────────────

describe('normalizeGithubRemote', () => {
  it.each([
    ['https://github.com/Owner/Repo.git', 'owner/repo'],
    ['https://github.com/owner/repo', 'owner/repo'],
    ['https://github.com/owner/repo/', 'owner/repo'],
    ['https://github.com/owner/repo.git/', 'owner/repo'],
    ['git@github.com:Owner/Repo.git', 'owner/repo'],
    ['git@github.com:owner/repo', 'owner/repo'],
    ['ssh://git@github.com/owner/repo.git', 'owner/repo'],
    ['ssh://git@github.com/owner/repo/', 'owner/repo'],
    ['HTTPS://GITHUB.COM/Owner/Repo.git', 'owner/repo'],
    ['https://github.com/owner/my.repo-name_1.git', 'owner/my.repo-name_1'],
  ])('reads %s as %s', (url, expected) => {
    expect(normalizeGithubRemote(url)).toBe(expected)
  })

  it.each([
    'https://gitlab.com/owner/repo.git',
    'https://github.example.com/owner/repo.git',
    'git@github.example.com:owner/repo.git',
    'ssh://git@ssh.github.com:443/owner/repo.git',
    'file:///srv/git/owner/repo.git',
    '/srv/git/owner/repo.git',
    '../owner/repo',
    'http://github.com/owner/repo.git',
    'https://github.com/owner',
    'https://github.com/owner/repo/extra',
    'https://github.com/owner/repo.git?ref=main',
    'https://github.com/owner/repo#readme',
    'https://github.com/owner/..',
    'https://github.com/-owner/repo',
    'https://github.com.evil.test/owner/repo',
    'https://evil.test/github.com/owner/repo',
    'https://github.com/owner/re po',
    '',
  ])('records no repo for %p', (url) => {
    expect(normalizeGithubRemote(url)).toBeUndefined()
  })

  it('drops userinfo and never lets it into the result', () => {
    const result = normalizeGithubRemote(
      'https://user:ghp_secrettoken@github.com/o/r.git',
    )
    expect(result).toBe('o/r')
  })
})

// ── The shared owner/repo shape ─────────────────────────────────────────────

describe('isGithubOwnerRepo', () => {
  it.each([
    'fro-bot/agent',
    'marcusrbrown/systematic',
    'Owner/Repo',
    'o/r',
    'owner/my.repo-name_1',
    'owner/.github',
    `${'o'.repeat(39)}/${'r'.repeat(100)}`,
  ])('accepts %j', (value) => {
    expect(isGithubOwnerRepo(value)).toBe(true)
  })

  it.each([
    '',
    ' ',
    'fro-bot',
    'fro-bot/',
    '/agent',
    'fro-bot//agent',
    'fro bot/agent',
    'fro-bot/age nt',
    'fro-bot/agent/extra',
    'fro-bot/agent\n',
    'fro-bot/agent`',
    'fro-bot/agent:1',
    '-fro/agent',
    'fro-/agent',
    'fro_bot/agent',
    'fro-bot/..',
    'fro-bot/.',
    '../agent',
    './agent',
    `${'o'.repeat(40)}/agent`,
    `fro-bot/${'r'.repeat(101)}`,
    'fro-bot/agént',
    'fro-bot/agent.git/',
  ])('refuses %j', (value) => {
    expect(isGithubOwnerRepo(value)).toBe(false)
  })

  it('is the rule a remote URL is read by, so an owner it refuses is never an origin', () => {
    expect(
      normalizeGithubRemote('https://github.com/fro-/agent'),
    ).toBeUndefined()
    expect(normalizeGithubRemote('https://github.com/fro-bot/agent')).toBe(
      'fro-bot/agent',
    )
  })
})

// ── The repository identity of a checkout ───────────────────────────────────

describe('readRepoIdentity', () => {
  it('records nothing for a directory that is not a repository, and for a missing one', () => {
    expect(readRepoIdentity(makeDir('connect-identity-empty-'))).toEqual({})
    expect(readRepoIdentity('/nonexistent/connect-identity')).toEqual({})
  })
})
