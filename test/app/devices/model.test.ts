import assert from "node:assert/strict"
import { test } from "node:test"
import {
  accessLabel,
  canManageDevices,
  formatCountdown,
  formatDeviceDate,
  formatFingerprint,
  isLocalhostUrl,
  pairErrorMessage,
  splitDevices,
} from "../../../apps/openboard/src/settings/devices/model.ts"

const CAPS_OK = { write: true, decide: true, http_decisions: false, remote_hosts: false, pairing: true, device_tokens: true, notifications: true }

test("isLocalhostUrl detects loopback hosts and rejects remote hosts", () => {
  assert.equal(isLocalhostUrl("http://127.0.0.1:4711"), true)
  assert.equal(isLocalhostUrl("http://localhost:4711"), true)
  assert.equal(isLocalhostUrl("http://[::1]:4711"), true)
  assert.equal(isLocalhostUrl("", "127.0.0.1"), true)
  assert.equal(isLocalhostUrl("", "localhost"), true)
  assert.equal(isLocalhostUrl("", "mac-mini.tailnet.ts.net"), false)
  assert.equal(isLocalhostUrl("https://mac-mini.tailnet.ts.net"), false)
  assert.equal(isLocalhostUrl("http://192.168.1.20:4711"), false)
})

test("canManageDevices enforces localhost-only and capability checks", () => {
  const inst = { id: "i1", name: "Board", version: "0.13.0", fingerprint: "f".repeat(64), capabilities: CAPS_OK }
  assert.equal(canManageDevices({ kind: "local", baseUrl: "http://127.0.0.1:4711", instance: inst }).mode, "manage")
  assert.equal(canManageDevices({ kind: "remote", baseUrl: "http://127.0.0.1:4711", instance: inst }).mode, "remote")
  assert.equal(canManageDevices({ kind: "local", baseUrl: "http://127.0.0.1:4711", instance: inst, isDeviceToken: true }).mode, "remote")
  assert.equal(canManageDevices({ kind: "local", baseUrl: "https://mac-mini.tailnet.ts.net", instance: inst }).mode, "remote")
  assert.equal(
    canManageDevices({ kind: "local", baseUrl: "http://127.0.0.1:4711", instance: { ...inst, capabilities: { ...CAPS_OK, pairing: false } } }).mode,
    "unavailable",
  )
  assert.equal(
    canManageDevices({ kind: "local", baseUrl: "http://127.0.0.1:4711", instance: { ...inst, capabilities: { ...CAPS_OK, device_tokens: false } } }).mode,
    "unavailable",
  )
  assert.equal(
    canManageDevices({ kind: "local", baseUrl: "http://127.0.0.1:4711", instance: null }).mode,
    "unavailable",
  )
})

test("splitDevices separates active and revoked devices sorted newest first", () => {
  const { active, ended } = splitDevices([
    { id: "a", name: "Old", platform: "ios", access: "read", created_at: "2026-12-01T00:00:00Z", last_seen_at: null, status: "active", revoked_at: null, expired_at: null },
    { id: "b", name: "New", platform: "android", access: "decide", created_at: "2026-12-10T00:00:00Z", last_seen_at: "2026-12-22T08:00:00Z", status: "active", revoked_at: null, expired_at: null },
    { id: "c", name: "Revoked", platform: "web", access: "read", created_at: "2026-12-05T00:00:00Z", last_seen_at: null, status: "revoked", revoked_at: "2026-12-15T00:00:00Z", expired_at: null },
  ])
  assert.deepEqual(active.map((d) => d.id), ["b", "a"])
  assert.deepEqual(ended.map((d) => d.id), ["c"])
})

test("splitDevices treats expired devices as ended even when revoked_at is null", () => {
  const { active, ended } = splitDevices([
    { id: "a", name: "Live", platform: "ios", access: "read", created_at: "2026-12-01T00:00:00Z", last_seen_at: null, status: "active", revoked_at: null, expired_at: null },
    { id: "e", name: "Stale", platform: "android", access: "read", created_at: "2026-11-01T00:00:00Z", last_seen_at: null, status: "expired", revoked_at: null, expired_at: "2026-12-01T00:00:00Z" },
  ])
  assert.deepEqual(active.map((d) => d.id), ["a"])
  assert.deepEqual(ended.map((d) => d.id), ["e"])
  assert.equal(ended[0]?.status, "expired")
  assert.equal(ended[0]?.expired_at, "2026-12-01T00:00:00Z")
})

test("formatting helpers render fingerprint, countdown, dates, access labels, and errors", () => {
  assert.equal(formatFingerprint("7f2a91c0e44b1234deadbeef"), "7F2A 91C0 E44B 1234")
  assert.deepEqual(formatCountdown("2026-12-22T10:02:00.000Z", Date.parse("2026-12-22T10:00:34.000Z")), {
    remainingSec: 86,
    expired: false,
    label: "1:26",
  })
  assert.deepEqual(formatCountdown("2026-12-22T10:00:00.000Z", Date.parse("2026-12-22T10:00:01.000Z")), {
    remainingSec: 0,
    expired: true,
    label: "0:00",
  })
  assert.equal(formatDeviceDate(null), "Never")
  assert.equal(formatDeviceDate("2026-12-22T10:00:00.000Z", Date.parse("2026-12-22T10:00:20.000Z")), "Now")
  assert.equal(formatDeviceDate("2026-12-22T09:54:00.000Z", Date.parse("2026-12-22T10:00:00.000Z")), "6m ago")
  assert.equal(accessLabel("read"), "Read only")
  assert.equal(accessLabel("decide"), "Read and decide")
  assert.match(pairErrorMessage(new Error("address_required")), /address/i)
  assert.match(pairErrorMessage(new Error("pair_socket_unavailable")), /pairing/i)
})
