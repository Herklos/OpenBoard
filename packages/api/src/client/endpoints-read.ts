import type { ActivityPayload, ActivityQuery, Agents, BoardPayload, BoardQuery, CardEvents, ContextPayload, DecisionsPayload, DevicesPayload, FilesPayload, Health, Inbox, InstanceInfo, ModelsPayload, PairIdentity, SelfStatusResult, Pulse, Query, RoadmapPayload, RulesPayload, SessionLogPage, SessionLogQuery, SettingsPayload, SignalsPayload, Snapshot, StatsPayload, StoragePayload } from "../contract/types.ts"
import type { NotificationsPayload, NotificationsQuery } from "../contract/screens.ts"
import type { Transport } from "./request.ts"

function query(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) search.set(key, String(value))
  }
  const text = search.toString()
  return text ? `?${text}` : ""
}

export function readEndpoints(transport: Transport) {
  return {
    getHealth(init?: Query): Promise<Health> {
      return transport.request("GET", "/api/health", init)
    },
    getSnapshot(init?: Query): Promise<Snapshot> {
      return transport.request("GET", "/api/snapshot", init)
    },
    getInbox(init?: Query): Promise<Inbox> {
      return transport.request("GET", "/api/inbox", init)
    },
    getPulse(init?: Query): Promise<Pulse> {
      return transport.request("GET", "/api/pulse", init)
    },
    getAgents(init?: Query): Promise<Agents> {
      return transport.request("GET", "/api/agents", init)
    },
    getRecord(id: string, init?: Query): Promise<Record<string, unknown>> {
      return transport.request("GET", `/api/record/${encodeURIComponent(id)}`, init)
    },
    getCardEvents(id: string, init?: Query & { after?: number; limit?: number }): Promise<CardEvents> {
      const path = `/api/cards/${encodeURIComponent(id)}/events${query({ after: init?.after, limit: init?.limit })}`
      return transport.request("GET", path, init?.signal ? { signal: init.signal } : undefined)
    },
    getActivity(init?: ActivityQuery & Query): Promise<ActivityPayload> {
      const path = `/api/activity${query({
        range: init?.range || "24h",
        filter: init?.filter || "all",
        q: init?.q || undefined,
        cursor: init?.cursor || undefined,
      })}`
      return transport.request("GET", path, init?.signal ? { signal: init.signal } : undefined)
    },
    getSessionLog(session: string, init?: SessionLogQuery & Query): Promise<SessionLogPage> {
      const path = `/api/session/${encodeURIComponent(session)}/log${query({
        after: init?.after,
        gen: init?.gen,
        fb: init?.fb,
      })}`
      return transport.request("GET", path, init?.signal ? { signal: init.signal } : undefined)
    },
    getSettings(init?: Query): Promise<SettingsPayload> {
      return transport.request("GET", "/api/settings", init)
    },
    getModels(init?: Query): Promise<ModelsPayload> {
      return transport.request("GET", "/api/models", init)
    },
    getAttachmentStorage(init?: Query): Promise<StoragePayload> {
      return transport.request("GET", "/api/attachments/storage", init)
    },
    getSignals(init?: Query & { status?: string }): Promise<SignalsPayload> {
      const path = `/api/signals${query({ status: init?.status || undefined })}`
      return transport.request("GET", path, init?.signal ? { signal: init.signal } : undefined)
    },
    getDecisions(init?: Query & { status?: string }): Promise<DecisionsPayload> {
      const path = `/api/product/decisions${query({ status: init?.status || undefined })}`
      return transport.request("GET", path, init?.signal ? { signal: init.signal } : undefined)
    },
    getRules(init?: Query): Promise<RulesPayload> {
      return transport.request("GET", "/api/rules", init)
    },
    getContext(init?: Query): Promise<ContextPayload> {
      return transport.request("GET", "/api/context", init)
    },
    getFiles(init?: Query): Promise<FilesPayload> {
      return transport.request("GET", "/api/files", init)
    },
    getStats(init?: Query & { since?: string }): Promise<StatsPayload> {
      const path = `/api/view/stats${query({ since: init?.since || undefined })}`
      return transport.request("GET", path, init?.signal ? { signal: init.signal } : undefined)
    },
    getViews(init?: Query): Promise<unknown> {
      return transport.request("GET", "/api/views", init)
    },
    getSetup(init?: Query): Promise<unknown> {
      return transport.request("GET", "/api/setup", init)
    },
    getBoard(init?: BoardQuery & Query): Promise<BoardPayload> {
      const path = `/api/board${query({
        scope: init?.scope || "all",
        q: init?.q || undefined,
        epic: init?.epic || undefined,
        agent: init?.agent || undefined,
        type: init?.type || undefined,
        blocked: init?.blocked === true ? "1" : undefined,
        done: init?.done && init.done !== "7d" ? init.done : undefined,
        archived: init?.archived === true ? "1" : undefined,
      })}`
      return transport.request("GET", path, init?.signal ? { signal: init.signal } : undefined)
    },
    getRoadmap(init?: Query): Promise<RoadmapPayload> {
      return transport.request("GET", "/api/view/roadmap", init)
    },
    getInstance(init?: Query): Promise<InstanceInfo> {
      return transport.request("GET", "/api/instance", init)
    },
    getDevices(init?: Query): Promise<DevicesPayload> {
      return transport.request("GET", "/api/devices", init)
    },
    getPairIdentity(init?: Query): Promise<PairIdentity> {
      return transport.request("GET", "/api/pair/identity", { signal: init?.signal, redirect: "error" })
    },
    getSelfStatus(init?: Query): Promise<SelfStatusResult> {
      return transport.request("GET", "/api/devices/self/status", { signal: init?.signal, redirect: "error" })
    },
    getNotifications(init?: NotificationsQuery & Query): Promise<NotificationsPayload> {
      const path = `/api/notifications${query({
        since: init?.since,
        tier: init?.tier,
        limit: init?.limit,
      })}`
      return transport.request("GET", path, init?.signal ? { signal: init.signal } : undefined)
    },
  }
}
