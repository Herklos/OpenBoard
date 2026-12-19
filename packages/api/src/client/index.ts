import type { ClientOptions } from "./request.ts"
import { createTransport } from "./request.ts"
import { readEndpoints } from "./endpoints-read.ts"
import { writeEndpoints } from "./endpoints-write.ts"

export function createApiClient(options: ClientOptions) {
  const transport = createTransport(options)
  return { ...readEndpoints(transport), ...writeEndpoints(transport) }
}

export type ApiClient = ReturnType<typeof createApiClient>
