import type { Agents, CardEvents, Health, Inbox, Pulse, Query, Snapshot } from "../contract/types.ts"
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
    getActivity(init?: Query): Promise<unknown> {
      return transport.request("GET", "/api/activity", init)
    },
    getSettings(init?: Query): Promise<unknown> {
      return transport.request("GET", "/api/settings", init)
    },
    getRules(init?: Query): Promise<unknown> {
      return transport.request("GET", "/api/rules", init)
    },
    getContext(init?: Query): Promise<unknown> {
      return transport.request("GET", "/api/context", init)
    },
    getViews(init?: Query): Promise<unknown> {
      return transport.request("GET", "/api/views", init)
    },
    getSetup(init?: Query): Promise<unknown> {
      return transport.request("GET", "/api/setup", init)
    },
    getInstance(init?: Query): Promise<unknown> {
      return transport.request("GET", "/api/instance", init)
    },
  }
}
