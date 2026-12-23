/**
 * The package's `./tui` entry, one module for both OpenCode hosts.
 *
 * A v2 TUI loads it from the installed package, with no TUI config, when the
 * server plugin is active, and calls `setup`. A v1 TUI loads it only when
 * `tui.json` lists the package (v1's `opencode plugin` command writes that
 * entry) and calls `tui`.
 *
 * It is built on its own, with no chunk shared with the server entry, and uses
 * only what a host passes in: no runtime import of a host package. The
 * behaviour is in `lib/tui-diagnostics.ts`; this file adapts the v2 context.
 */
import type { Plugin } from '@opencode/plugin/tui'
import { DIAGNOSTICS_RPC } from './lib/opencode-v2-diagnostics.js'
import {
  DIAGNOSTICS_COMMAND,
  startTuiDiagnostics,
  type TuiDiagnosticsHost,
  type TuiLocation,
} from './lib/tui-diagnostics.js'
import { isRecord } from './lib/validation.js'

// What the declaration file shows: each host passes its own context, and naming
// either host's types here would put an optional peer into `dist/tui.d.ts`.
interface SystematicTuiEntry {
  readonly id: string
  tui(api: unknown, options?: unknown, meta?: unknown): Promise<void>
  setup(context: unknown): undefined | (() => void)
}

const CHANGED_EVENT = `rpc.${DIAGNOSTICS_RPC.id}.changed` as const

/** A plain copy of a location the host holds, or nothing. */
function asLocation(value: unknown): TuiLocation | undefined {
  if (!isRecord(value)) return undefined
  const { directory, workspaceID } = value
  if (typeof directory !== 'string' || directory === '') return undefined
  return typeof workspaceID === 'string'
    ? { directory, workspaceID }
    : { directory }
}

/**
 * The project on screen. The router says which: the home page's chosen
 * location, or the open session's. `location.default()` alone does not move
 * when the person switches project.
 */
function viewedLocation(ctx: Plugin.Context): TuiLocation | undefined {
  const route: unknown = ctx.ui.router.current()
  if (isRecord(route) && route.type === 'home') {
    return asLocation(route.location) ?? asLocation(ctx.data.location.default())
  }
  if (
    isRecord(route) &&
    route.type === 'session' &&
    typeof route.sessionID === 'string'
  ) {
    const session = asLocation(ctx.data.session.get(route.sessionID)?.location)
    if (session !== undefined) return session
  }
  return asLocation(ctx.location) ?? asLocation(ctx.data.location.default())
}

function adapt(ctx: Plugin.Context): TuiDiagnosticsHost {
  return {
    viewedLocation: () => viewedLocation(ctx),
    pull: (location, signal) =>
      ctx.client.rpc(DIAGNOSTICS_RPC).diagnostics(null, { location, signal }),
    onChanged: (listener) =>
      ctx.data.on(CHANGED_EVENT, (event) =>
        listener(asLocation(event.location)),
      ),
    onConnected: (listener) =>
      ctx.data.on('server.connected', () => listener()),
    toast: (body) => ctx.ui.toast.show(body),
    registerCommand: (run) =>
      ctx.keymap.layer(() => ({
        mode: 'global',
        commands: [
          {
            id: 'systematic.diagnostics',
            title: 'Systematic: diagnostics',
            group: 'Systematic',
            palette: true,
            slash: { name: DIAGNOSTICS_COMMAND },
            run: () => run(),
          },
        ],
      })),
    select: (title, options) => ctx.ui.dialog.select({ title, options }),
    alert: (title, message) => ctx.ui.dialog.alert({ title, message }),
  }
}

const entry: SystematicTuiEntry = {
  id: 'systematic',
  // v1 does nothing here on purpose: its server plugin already sends the
  // toasts, so anything done in the TUI would show them twice.
  async tui() {},
  setup: (context) => startTuiDiagnostics(adapt(context as Plugin.Context)),
}

export default entry
