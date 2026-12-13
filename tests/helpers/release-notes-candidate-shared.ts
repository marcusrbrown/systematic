export const SECRET_BODY = 'SECRET-CANDIDATE-BODY-MARKER'

export const REPO = 'marcusrbrown/systematic'

export const TAG = 'v1.2.3'

export const COMPARE_LINK =
  '[v1.2.2...v1.2.3](https://github.com/marcusrbrown/systematic/compare/v1.2.2...v1.2.3)'

/** The skill's render contract: a bucket, the tail section, and the Compare link. */
export function body(...parts: string[]): string {
  return `${parts.join('\n\n')}\n`
}

export const VALID = body(
  "## What's new",
  '### Bug Fixes',
  'The config command now refuses a symlinked file. ([#1](https://github.com/marcusrbrown/systematic/pull/1))',
  '### Also in this release',
  '- **deps:** Updated `@biomejs/biome` to v2.6.9.',
  '### Compare',
  COMPARE_LINK,
)
