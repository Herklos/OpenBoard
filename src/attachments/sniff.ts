import { BoardError } from "../store.ts"

const starts = (buf: Buffer, bytes: number[]) => bytes.every((byte, index) => buf[index] === byte)

export function sniff(head: Buffer): string {
  if (head.length === 0) throw new BoardError("invalid_attachment", "Empty files are refused.")
  if (head.length >= 8 && starts(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png"
  if (head.length >= 3 && starts(head, [0xff, 0xd8, 0xff])) return "image/jpeg"
  if (head.length >= 6 && (head.subarray(0, 6).toString("ascii") === "GIF87a" || head.subarray(0, 6).toString("ascii") === "GIF89a")) return "image/gif"
  if (head.length >= 12 && head.subarray(0, 4).toString("ascii") === "RIFF" && head.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp"
  if (head.length >= 5 && head.subarray(0, 5).toString("ascii") === "%PDF-") return "application/pdf"
  const sample = head.subarray(0, Math.min(head.length, 8192))
  if (!sample.includes(0)) {
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(sample)
      return "text/plain"
    } catch { /* binary */ }
  }
  return "application/octet-stream"
}

export function extOf(type: string): string {
  if (type === "image/png") return "png"
  if (type === "image/jpeg") return "jpg"
  if (type === "image/gif") return "gif"
  if (type === "image/webp") return "webp"
  if (type === "application/pdf") return "pdf"
  if (type === "text/plain") return "txt"
  return "bin"
}
