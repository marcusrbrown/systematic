import { spyOn } from 'bun:test'
import fs from 'node:fs'

export interface ListingInterceptOptions {
  /**
   * Sort every listing by entry name, so a walk visits entries in a fixed
   * order whatever order the filesystem lists them in.
   */
  order?: 'asc' | 'desc'
  /** Directories (by the path the walk lists) whose listing throws EACCES. */
  failing?: readonly string[]
}

export interface ListingIntercept {
  /** Every path listed while the intercept was active, in call order. */
  calls: string[]
  restore: () => void
}

type Listing = ReadonlyArray<string | { name: string }>

function nameOf(entry: string | { name: string }): string {
  return typeof entry === 'string' ? entry : entry.name
}

/**
 * Wrap `fs.readdirSync` so a test can fix the listing order, make chosen
 * directories fail to list, and count listings. Call `restore` in `finally`.
 */
export function interceptListings(
  options: ListingInterceptOptions = {},
): ListingIntercept {
  const { order, failing = [] } = options
  const real = fs.readdirSync as (dir: fs.PathLike, opts?: unknown) => unknown
  const calls: string[] = []
  const spy = spyOn(fs, 'readdirSync').mockImplementation(((
    dir: fs.PathLike,
    opts?: unknown,
  ) => {
    calls.push(String(dir))
    if (failing.includes(String(dir))) {
      throw Object.assign(new Error('EACCES: permission denied'), {
        code: 'EACCES',
      })
    }
    const listing = real(dir, opts)
    if (!order || !Array.isArray(listing)) return listing
    const sorted = [...(listing as Listing)].sort((a, b) =>
      nameOf(a).localeCompare(nameOf(b)),
    )
    return order === 'asc' ? sorted : sorted.reverse()
  }) as unknown as typeof fs.readdirSync)
  return { calls, restore: () => spy.mockRestore() }
}
