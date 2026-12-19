import type { ActionBody, ActionResult, PauseBody, Query, SettingsResult, SettingsWrite } from "../contract/types.ts"
import type { Transport } from "./request.ts"

export function writeEndpoints(transport: Transport) {
  return {
    postAction(body: ActionBody, init?: Query): Promise<ActionResult> {
      return transport.request("POST", "/api/action", { json: body, signal: init?.signal, action: true })
    },
    cancelQueued(requestId: string, init?: Query): Promise<{ cancelled?: boolean }> {
      return transport.request("DELETE", `/api/inbox/${encodeURIComponent(requestId)}`, init)
    },
    retryRejected(requestId: string, init?: Query): Promise<{ retried?: boolean; name?: string }> {
      return transport.request("POST", `/api/inbox/rejected/${encodeURIComponent(requestId)}/retry`, init)
    },
    dismissRejected(requestId: string, init?: Query): Promise<{ dismissed?: boolean }> {
      return transport.request("DELETE", `/api/inbox/rejected/${encodeURIComponent(requestId)}`, init)
    },
    putSettings(body: SettingsWrite, init?: Query): Promise<SettingsResult> {
      return transport.request("PUT", "/api/settings", { json: body, signal: init?.signal })
    },
    postSettingsPause(body: PauseBody, init?: Query): Promise<{ paused: boolean }> {
      return transport.request("POST", "/api/settings/pause", { json: body, signal: init?.signal })
    },
  }
}
