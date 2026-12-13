import fs from 'node:fs'

import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const __filename = fileURLToPath(import.meta.url)

export const __dirname = path.dirname(__filename)

export function writeFile(
  root: string,
  relPath: string,
  content: string,
): void {
  const full = path.join(root, relPath)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, content, 'utf-8')
}

export function writePackageJson(root: string, version: string): void {
  writeFile(root, 'package.json', JSON.stringify({ version }))
}

export function writeSchemaFile(
  root: string,
  relPath: string,
  content: string,
): void {
  writeFile(root, relPath, content)
}

// ═════════════════════════════════════════════════════════════════
// discoverBundledNames — filesystem walk for bundled agent/skill names
// ═════════════════════════════════════════════════════════════════

export function seedBundledFilesystem(
  root: string,
  agents: { category: string; name: string }[],
  skills: string[],
): void {
  for (const { category, name } of agents) {
    writeFile(
      root,
      `agents/${category}/${name}.md`,
      `---\nname: ${name}\ndescription: test\n---\n\nbody`,
    )
  }
  for (const name of skills) {
    writeFile(
      root,
      `skills/${name}/SKILL.md`,
      `---\nname: ${name}\ndescription: test\n---\n\nbody`,
    )
  }
}
