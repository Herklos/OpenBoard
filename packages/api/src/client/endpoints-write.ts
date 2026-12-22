import type { ActionBody, ActionResult, DeviceRevokeResult, PairCancelBody, PairCancelResult, PairExchangeBody, PairExchangeResult, PairStartBody, PairStartResult, PauseBody, Query, SelfRevokeResult, SettingsResult, SettingsWrite } from "../contract/types.ts"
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
    pairExchange(body: PairExchangeBody, init?: Query): Promise<PairExchangeResult> {
      return transport.request<PairExchangeResult>("POST", "/api/pair/exchange", { json: body, signal: init?.signal })
    },
    revokeSelf(init?: Query): Promise<{ revoked?: boolean }> {
      return transport.request<{ revoked?: boolean }>("POST", "/api/devices/self/revoke", { json: {}, signal: init?.signal })
    },
    postSettingsPause(body: PauseBody, init?: Query): Promise<{ paused: boolean }> {
      return transport.request("POST", "/api/settings/pause", { json: body, signal: init?.signal })
    },
    postPairStart(body: PairStartBody, init?: Query): Promise<PairStartResult> {
      return transport.request("POST", "/api/pair/start", { json: body, signal: init?.signal })
    },
    postPairCancel(body?: PairCancelBody, init?: Query): Promise<PairCancelResult> {
      return transport.request("POST", "/api/pair/cancel", { json: body ?? {}, signal: init?.signal })
    },
    postRevokeDevice(id: string, init?: Query): Promise<DeviceRevokeResult> {
      return transport.request("POST", `/api/devices/${encodeURIComponent(id)}/revoke`, { json: {}, signal: init?.signal })
    },
    postRevokeSelf(init?: Query): Promise<SelfRevokeResult> {
      return transport.request("POST", "/api/devices/self/revoke", { json: {}, signal: init?.signal })
    },
    archiveFile(path: string, init?: Query): Promise<{ archived: unknown }> {
      return transport.request("POST", "/api/files/archive", { json: { path }, signal: init?.signal })
    },
    restoreFile(id: string, init?: Query): Promise<{ restored: { path: string; id: string } }> {
      return transport.request("POST", "/api/files/restore", { json: { id }, signal: init?.signal })
    },
    deleteFile(body: { path?: string; id?: string; confirm: true }, init?: Query): Promise<{ deleted: unknown }> {
      return transport.request("POST", "/api/files/delete", { json: body, signal: init?.signal })
    },
  }
}
