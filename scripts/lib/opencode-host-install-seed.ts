/**
 * Tells a v1 OpenCode host that a config directory is already installed.
 *
 * At every start a v1 host installs `@opencode-ai/plugin` into each config
 * directory it finds without a `node_modules`, and does not load a plugin until
 * that install ends. Under a fresh HOME and npm cache the install is cold and
 * takes about two minutes of CPU on the current v1 pin, on every host start. A
 * plain `opencode run` with a three-line file plugin shows it, with no
 * Systematic code involved.
 *
 * The host's own check is a `node_modules` directory plus a lock whose root
 * lists the package. Writing exactly that leaves it nothing to install. Callers
 * that make throwaway config directories (the integration fixtures and the eval
 * runner) call this for each one. A real user's directories already hold the
 * install, so seeding changes nothing the plugin under test can observe: the
 * plugin loads from its own package root, never from the host's copy.
 *
 * Imports no test code, so a script can use it.
 */
import fs from 'node:fs'
import path from 'node:path'

export const HOST_PLUGIN_PACKAGE = '@opencode-ai/plugin'

export interface SeedOptions {
  /**
   * A directory holding an installed `@opencode-ai/plugin`. When given, it is
   * linked into the seeded `node_modules` and its version is written to
   * `package.json`, so a config-directory plugin that imports the package still
   * resolves it. Without it the seeded `node_modules` is empty.
   */
  readonly linkFrom?: string
}

function versionOf(source: string): string {
  const pkg = JSON.parse(
    fs.readFileSync(path.join(source, 'package.json'), 'utf8'),
  ) as { version?: unknown }
  return typeof pkg.version === 'string' ? pkg.version : '*'
}

/** Creates `dir` if needed, and leaves any file already in it alone. */
export function seedHostPluginInstall(
  dir: string,
  options: SeedOptions = {},
): void {
  const modules = path.join(dir, 'node_modules')
  fs.mkdirSync(modules, { recursive: true })
  const dependencies = {
    [HOST_PLUGIN_PACKAGE]:
      options.linkFrom === undefined ? '*' : versionOf(options.linkFrom),
  }
  if (options.linkFrom !== undefined) {
    const target = path.join(modules, HOST_PLUGIN_PACKAGE)
    if (!fs.existsSync(target)) {
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.symlinkSync(
        options.linkFrom,
        target,
        process.platform === 'win32' ? 'junction' : 'dir',
      )
    }
  }
  writeIfAbsent(
    path.join(dir, 'package.json'),
    JSON.stringify({ dependencies }),
  )
  writeIfAbsent(
    path.join(dir, 'package-lock.json'),
    JSON.stringify({
      lockfileVersion: 3,
      requires: true,
      packages: { '': { dependencies } },
    }),
  )
}

function writeIfAbsent(file: string, content: string): void {
  try {
    fs.writeFileSync(file, content, { flag: 'wx' })
  } catch (error) {
    if (
      !(error instanceof Error && 'code' in error && error.code === 'EEXIST')
    ) {
      throw error
    }
  }
}
