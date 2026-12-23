export type DeviceAccess = "read" | "decide"

export type InstanceCapabilities = {
  write: boolean
  decide: boolean
  http_decisions: boolean
  remote_hosts: boolean
  pairing: boolean
  device_tokens: boolean
  notifications: boolean
}

export type InstanceInfo = {
  id: string
  name: string
  version: string
  fingerprint: string
  capabilities: InstanceCapabilities
}

export type DeviceStatus = "active" | "revoked" | "expired"

export type PairedDevice = {
  id: string
  name: string
  platform: string
  access: DeviceAccess
  origin?: string
  created_at: string
  last_seen_at: string | null
  status: DeviceStatus
  revoked_at: string | null
  expired_at: string | null
}

export type DevicesPayload = {
  devices: PairedDevice[]
}

export type PairStartBody = {
  access: DeviceAccess
  address?: string
}

export type PairStartResult = {
  session_id: string
  code: string
  link: string
  fingerprint: string
  access: DeviceAccess
  expires_at: string
}

export type PairCancelBody = {
  session_id?: string
}

export type PairCancelResult = {
  cancelled: boolean
}

export type DeviceRevokeResult = {
  revoked: true
  device: PairedDevice
}

export type SelfRevokeResult = {
  revoked: true
  id: string
}

export type PairExchangeBody = {
  code: string
  device_name: string
  platform: "web" | "ios" | "android"
  origin?: string
  expected_fingerprint?: string
}

export type PairExchangeResult = {
  token: string
  device: { id: string; name: string; platform: string; access: DeviceAccess; origin?: string }
  instance: { id: string; name: string; fingerprint: string }
}

export type PairIdentity = {
  id: string
  name: string
  fingerprint: string
}

export type SelfStatusResult = {
  status: "active"
  id: string
  access: DeviceAccess
}
