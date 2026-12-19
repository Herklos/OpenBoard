interface AbortSignal {
  readonly aborted: boolean
  addEventListener(type: "abort", listener: () => void, options?: { once?: boolean }): void
  removeEventListener(type: "abort", listener: () => void): void
}

interface AbortController {
  readonly signal: AbortSignal
  abort(): void
}

declare const AbortController: { new (): AbortController }

interface Headers {
  set(name: string, value: string): void
  get(name: string): string | null
}

declare const Headers: { new (init?: HeadersInit): Headers }

type HeadersInit = Headers | [string, string][] | Record<string, string>

interface RequestInit {
  method?: string
  headers?: HeadersInit
  body?: string
  signal?: AbortSignal
}

interface ReadableStreamDefaultReader<T> {
  read(): Promise<{ done: boolean; value?: T }>
  cancel(): Promise<void>
}

interface ReadableStream<T = Uint8Array> {
  getReader(): ReadableStreamDefaultReader<T>
}

interface Response {
  readonly ok: boolean
  readonly status: number
  readonly body: ReadableStream<Uint8Array> | null
  text(): Promise<string>
}

declare function fetch(input: string, init?: RequestInit): Promise<Response>

declare function setTimeout(callback: () => void, ms: number): number
declare function clearTimeout(id: number): void

interface TextDecoder {
  decode(input: Uint8Array, options?: { stream?: boolean }): string
}

declare const TextDecoder: { new (): TextDecoder }

declare class URLSearchParams {
  set(name: string, value: string): void
  toString(): string
}
