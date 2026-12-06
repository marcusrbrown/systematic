import { describe, expect, test } from 'bun:test'
import {
  extractFrontmatterBlock,
  formatFrontmatter,
  parseFrontmatter,
  stripFrontmatter,
} from '../../src/lib/frontmatter.ts'

describe('frontmatter', () => {
  describe('parseFrontmatter', () => {
    describe('valid frontmatter', () => {
      test('parses simple key-value pairs', () => {
        const content = `---
name: test-skill
description: A test skill
---
# Content`
        const result = parseFrontmatter(content)
        expect(result.hadFrontmatter).toBe(true)
        expect(result.parseError).toBe(false)
        expect(result.data).toEqual({
          name: 'test-skill',
          description: 'A test skill',
        })
        expect(result.body).toBe('# Content')
      })

      test('parses hyphenated keys', () => {
        const content = `---
argument-hint: "[file path]"
allowed-tools: Read, Write
---
Body`
        const result = parseFrontmatter<{
          'argument-hint': string
          'allowed-tools': string
        }>(content)
        expect(result.hadFrontmatter).toBe(true)
        expect(result.parseError).toBe(false)
        expect(result.data['argument-hint']).toBe('[file path]')
        expect(result.data['allowed-tools']).toBe('Read, Write')
      })

      test('parses boolean values', () => {
        const content = `---
enabled: true
disabled: false
---
Body`
        const result = parseFrontmatter<{
          enabled: boolean
          disabled: boolean
        }>(content)
        expect(result.data.enabled).toBe(true)
        expect(result.data.disabled).toBe(false)
      })

      test('parses numeric values', () => {
        const content = `---
temperature: 0.7
count: 42
---
Body`
        const result = parseFrontmatter<{ temperature: number; count: number }>(
          content,
        )
        expect(result.data.temperature).toBe(0.7)
        expect(result.data.count).toBe(42)
      })

      test('parses quoted strings', () => {
        const content = `---
name: "quoted value"
description: 'single quoted'
---
Body`
        const result = parseFrontmatter(content)
        expect(result.data).toEqual({
          name: 'quoted value',
          description: 'single quoted',
        })
      })

      test('preserves body content exactly', () => {
        const content = `---
name: test
---
Line 1
Line 2

Line 4`
        const result = parseFrontmatter(content)
        expect(result.body).toBe('Line 1\nLine 2\n\nLine 4')
      })

      test('handles Windows line endings', () => {
        const content = '---\r\nname: test\r\n---\r\nBody content'
        const result = parseFrontmatter(content)
        expect(result.hadFrontmatter).toBe(true)
        expect(result.data).toEqual({ name: 'test' })
        expect(result.body).toBe('Body content')
      })
    })

    describe('edge cases', () => {
      test('returns hadFrontmatter: false when no delimiters', () => {
        const content = '# Just a heading\nSome content'
        const result = parseFrontmatter(content)
        expect(result.hadFrontmatter).toBe(false)
        expect(result.parseError).toBe(false)
        expect(result.body).toBe(content)
        expect(result.data).toEqual({})
      })

      test('returns hadFrontmatter: false when only opening delimiter', () => {
        const content = '---\nname: test\n# No closing delimiter'
        const result = parseFrontmatter(content)
        expect(result.hadFrontmatter).toBe(false)
        expect(result.body).toBe(content)
      })

      test('handles empty frontmatter', () => {
        const content = `---
---
# Content`
        const result = parseFrontmatter(content)
        expect(result.hadFrontmatter).toBe(true)
        expect(result.parseError).toBe(false)
        expect(result.data).toEqual({})
      })

      test('treats comment-only frontmatter as empty, not a parse error', () => {
        const content = `---
# nothing to see here
---
# Content`
        const result = parseFrontmatter(content)
        expect(result.hadFrontmatter).toBe(true)
        expect(result.parseError).toBe(false)
        expect(result.data).toEqual({})
        expect(result.body).toBe('# Content')
      })

      test('handles empty content', () => {
        const result = parseFrontmatter('')
        expect(result.hadFrontmatter).toBe(false)
        expect(result.body).toBe('')
        expect(result.data).toEqual({})
      })

      test('handles frontmatter with only newline before closing', () => {
        const content = `---
name: test
---
Body`
        const result = parseFrontmatter(content)
        expect(result.hadFrontmatter).toBe(true)
        expect(result.data).toEqual({ name: 'test' })
      })

      /**
       * Regression pin for the `noUncheckedIndexedAccess` narrowing:
       * `parseFrontmatter` destructures the regex match as
       * `const [, yamlContent = '', body = ''] = match`. Both capture
       * groups always participate when the overall match succeeds, so the
       * `= ''` defaults never actually fire — but a future edit that
       * reorders or mis-assigns the destructured names would silently swap
       * which value lands in `data` vs. `body`. This content has non-empty
       * frontmatter and a genuinely empty body (the document ends right
       * after the closing delimiter's newline), so a reordering mistake is
       * directly observable: `body` would come back as the YAML text
       * instead of `''`.
       */
      test('parses a document with empty body content as an empty string, not the frontmatter text', () => {
        const content = '---\nname: test\n---\n'
        const result = parseFrontmatter(content)
        expect(result.hadFrontmatter).toBe(true)
        expect(result.parseError).toBe(false)
        expect(result.data).toEqual({ name: 'test' })
        expect(result.body).toBe('')
      })

      test('does not close the block on a value line that ends in ---', () => {
        const content =
          '---\ntitle: Crash on start---\nstatus: superseded\nsuperseded_by: docs/solutions/new.md\n---\nBody'
        const result = parseFrontmatter(content)
        expect(result.hadFrontmatter).toBe(true)
        expect(result.parseError).toBe(false)
        expect(result.data).toEqual({
          title: 'Crash on start---',
          status: 'superseded',
          superseded_by: 'docs/solutions/new.md',
        })
        expect(result.body).toBe('Body')
      })

      test('does not close the block on a --- that is only a line prefix', () => {
        const content = '---\nname: test\n---not-a-close\nkey: v\n---\nBody'
        const result = parseFrontmatter(content)
        expect(result.body).toBe('Body')
      })

      test('closes a CRLF block that holds a value ending in ---', () => {
        const content = '---\r\ntitle: A---\r\nname: test\r\n---\r\nBody'
        const result = parseFrontmatter(content)
        expect(result.data).toEqual({ title: 'A---', name: 'test' })
        expect(result.body).toBe('Body')
      })

      test('parses empty frontmatter with CRLF', () => {
        const result = parseFrontmatter('---\r\n---\r\nBody')
        expect(result.hadFrontmatter).toBe(true)
        expect(result.data).toEqual({})
        expect(result.body).toBe('Body')
      })

      test('parses a document with both empty frontmatter content and empty body', () => {
        const content = '---\n---\n'
        const result = parseFrontmatter(content)
        expect(result.hadFrontmatter).toBe(true)
        expect(result.parseError).toBe(false)
        expect(result.data).toEqual({})
        expect(result.body).toBe('')
      })

      // extractFrontmatterBlock accepts a closing `---` at end of input; the two
      // readers must agree.
      test('accepts a closing delimiter at end of file with no trailing newline', () => {
        const result = parseFrontmatter('---\nname: x\n---')
        expect(result.hadFrontmatter).toBe(true)
        expect(result.parseError).toBe(false)
        expect(result.data).toEqual({ name: 'x' })
        expect(result.body).toBe('')
      })

      test('accepts a closing delimiter at end of file with CRLF line endings', () => {
        const result = parseFrontmatter('---\r\nname: x\r\n---')
        expect(result.hadFrontmatter).toBe(true)
        expect(result.parseError).toBe(false)
        expect(result.data).toEqual({ name: 'x' })
        expect(result.body).toBe('')
      })

      test('accepts empty frontmatter closing at end of file', () => {
        const result = parseFrontmatter('---\n---')
        expect(result.hadFrontmatter).toBe(true)
        expect(result.parseError).toBe(false)
        expect(result.data).toEqual({})
        expect(result.body).toBe('')
      })

      test('does not close the block on a value ending in --- at end of file', () => {
        const content = '---\ntitle: a---'
        const result = parseFrontmatter(content)
        expect(result.hadFrontmatter).toBe(false)
        expect(result.body).toBe(content)
      })

      test('agrees with extractFrontmatterBlock on whether frontmatter exists', () => {
        const inputs = [
          '---\nname: x\n---',
          '---\r\nname: x\r\n---',
          '---\n---',
          '---\nname: x\n---\nBody',
          '---\nname: x\n',
          '---\ntitle: a---',
          'no frontmatter',
        ]
        for (const input of inputs) {
          expect(parseFrontmatter(input).hadFrontmatter).toBe(
            extractFrontmatterBlock(input) !== null,
          )
        }
      })
    })

    describe('error handling', () => {
      test('sets parseError: true for malformed YAML', () => {
        const content = `---
key: value
  invalid: indentation
---
Body`
        const result = parseFrontmatter(content)
        expect(result.hadFrontmatter).toBe(true)
        expect(result.parseError).toBe(true)
        expect(result.data).toEqual({})
      })

      // The extractor only closes on a whole-line `---`, so `--- # second
      // document` stays inside the block and reaches the YAML parser, which
      // must reject a stream with more than one document.
      test('sets parseError: true for a multi-document block and keeps the body', () => {
        const content = `---
a: 1
--- # second document
b: 2
---
Body`
        const result = parseFrontmatter(content)
        expect(result.hadFrontmatter).toBe(true)
        expect(result.parseError).toBe(true)
        expect(result.data).toEqual({})
        expect(result.body).toBe('Body')
      })

      test('returns empty data on parse error', () => {
        const content = `---
[invalid yaml
---
Body`
        const result = parseFrontmatter(content)
        expect(result.parseError).toBe(true)
        expect(result.data).toEqual({})
        expect(result.body).toBe('Body')
      })

      // The first valid closing delimiter wins, including one right after the
      // opener: a later standalone `---` in the body must not close the block.
      describe('empty frontmatter followed by a standalone --- in the body', () => {
        const cases = [
          ['LF, no trailing newline', '---\n---\n# H\n---', '# H\n---'],
          ['LF, trailing newline', '---\n---\n# H\n---\n', '# H\n---\n'],
          [
            'CRLF, no trailing newline',
            '---\r\n---\r\n# H\r\n---',
            '# H\r\n---',
          ],
          [
            'CRLF, trailing newline',
            '---\r\n---\r\n# H\r\n---\r\n',
            '# H\r\n---\r\n',
          ],
        ] as const

        for (const [name, input, expectedBody] of cases) {
          test(`keeps the full body (${name})`, () => {
            const result = parseFrontmatter(input)
            expect(result.hadFrontmatter).toBe(true)
            expect(result.parseError).toBe(false)
            expect(result.data).toEqual({})
            expect(result.body).toBe(expectedBody)
          })
        }
      })

      test('reports parseError for malformed YAML closing at end of file', () => {
        const result = parseFrontmatter('---\n[invalid yaml\n---')
        expect(result.hadFrontmatter).toBe(true)
        expect(result.parseError).toBe(true)
        expect(result.data).toEqual({})
        expect(result.body).toBe('')
      })
    })

    describe('generic type support', () => {
      interface SkillFrontmatter {
        name: string
        description: string
      }

      test('supports typed frontmatter extraction', () => {
        const content = `---
name: my-skill
description: A skill description
---
Body`
        const result = parseFrontmatter<SkillFrontmatter>(content)
        expect(result.data.name).toBe('my-skill')
        expect(result.data.description).toBe('A skill description')
      })
    })
  })

  describe('formatFrontmatter', () => {
    test('formats key-value pairs', () => {
      const data = { name: 'test', count: 5, enabled: true }
      const result = formatFrontmatter(data)
      expect(result).toBe('---\nname: test\ncount: 5\nenabled: true\n---')
    })

    test('handles empty data', () => {
      const result = formatFrontmatter({})
      expect(result).toBe('---\n---')
    })
  })

  describe('stripFrontmatter', () => {
    test('removes frontmatter from content', () => {
      const content = `---
name: test
---
# Content Here`
      const result = stripFrontmatter(content)
      expect(result).toBe('# Content Here')
    })

    test('returns content unchanged if no frontmatter', () => {
      const content = '# No frontmatter'
      const result = stripFrontmatter(content)
      expect(result).toBe('# No frontmatter')
    })

    test('trims whitespace from body', () => {
      const content = `---
name: test
---

Content with leading newline`
      const result = stripFrontmatter(content)
      expect(result).toBe('Content with leading newline')
    })
  })
})

describe('extractFrontmatterBlock', () => {
  test('returns the raw YAML text between delimiters for well-formed frontmatter', () => {
    const content = '---\nname: test\ndescription: A skill\n---\n# Body'
    expect(extractFrontmatterBlock(content)).toBe(
      'name: test\ndescription: A skill',
    )
  })

  test('returns null when there is no frontmatter', () => {
    expect(extractFrontmatterBlock('# Just a heading\nSome content')).toBeNull()
  })

  test('returns null when only the opening delimiter is present', () => {
    expect(
      extractFrontmatterBlock('---\nname: test\n# No closing delimiter'),
    ).toBeNull()
  })

  test('handles Windows (CRLF) line endings', () => {
    const content = '---\r\nname: test\r\n---\r\nBody'
    expect(extractFrontmatterBlock(content)).toBe('name: test')
  })

  test('handles no trailing newline before the closing delimiter', () => {
    // File ends immediately after closing --- with no trailing newline.
    const content = '---\nname: test\n---'
    expect(extractFrontmatterBlock(content)).toBe('name: test')
  })

  test('returns an empty string for empty frontmatter', () => {
    const content = '---\n---\n# Body'
    expect(extractFrontmatterBlock(content)).toBe('')
  })

  test('preserves nested/indented lines verbatim in the returned block', () => {
    // The helper returns raw text; callers are responsible for skipping
    // indented lines when scanning flat top-level key-value pairs.
    const content = '---\nmeta:\n  note: cache miss # under load\n---\nbody'
    const block = extractFrontmatterBlock(content)
    expect(block).toBe('meta:\n  note: cache miss # under load')
  })

  describe('empty frontmatter followed by a standalone --- in the body', () => {
    test.each([
      ['LF, no trailing newline', '---\n---\n# H\n---'],
      ['LF, trailing newline', '---\n---\n# H\n---\n'],
      ['CRLF, no trailing newline', '---\r\n---\r\n# H\r\n---'],
      ['CRLF, trailing newline', '---\r\n---\r\n# H\r\n---\r\n'],
    ])('returns an empty block (%s)', (_name, input) => {
      expect(extractFrontmatterBlock(input)).toBe('')
    })
  })

  // The closing `---` must be a whole line. Pinning it as the tail of a value
  // is what tells a whole-line match from a substring match.
  describe('closing delimiter is a whole line', () => {
    test('does not close the block on --- in the middle of a value', () => {
      const content = '---\ntitle: a---b\nstatus: active\n---\nBody'
      expect(extractFrontmatterBlock(content)).toBe(
        'title: a---b\nstatus: active',
      )
    })

    test('does not close the block on --- at the end of a value', () => {
      const content = '---\ntitle: uses ---\nstatus: active\n---\nBody'
      expect(extractFrontmatterBlock(content)).toBe(
        'title: uses ---\nstatus: active',
      )
    })

    test('does not close the block on --- at the end of a value with CRLF', () => {
      const content = '---\r\ntitle: uses ---\r\nstatus: active\r\n---\r\nBody'
      expect(extractFrontmatterBlock(content)).toBe(
        'title: uses ---\r\nstatus: active',
      )
    })

    test('returns an empty string for empty frontmatter with CRLF', () => {
      expect(extractFrontmatterBlock('---\r\n---\r\nBody')).toBe('')
    })

    test('returns an empty string for empty frontmatter with no trailing newline', () => {
      expect(extractFrontmatterBlock('---\n---')).toBe('')
    })

    test('returns the block when the file ends right after the closing delimiter and a value holds ---', () => {
      expect(extractFrontmatterBlock('---\ntitle: a---b\n---')).toBe(
        'title: a---b',
      )
    })

    test('returns null when --- only appears inside a value and never on its own line', () => {
      expect(extractFrontmatterBlock('---\ntitle: a---b\nBody')).toBeNull()
    })

    test('returns null for content with no frontmatter even if it contains ---', () => {
      expect(extractFrontmatterBlock('# Heading\n\n---\n\ntext')).toBeNull()
    })
  })
})
