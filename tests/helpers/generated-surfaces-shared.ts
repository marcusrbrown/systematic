import type { GeneratedSurface } from '../../scripts/lib/generated-surfaces.js'

export function fake(
  name: string,
  outputs: readonly string[],
  triggers: readonly string[],
): GeneratedSurface {
  return {
    name,
    regenScript: `${name}:generate`,
    checkScript: `${name}:drift`,
    outputs,
    triggers,
  }
}

export const names = (surfaces: readonly GeneratedSurface[]) =>
  surfaces.map((s) => s.name)
