import { IMAGE, formatBytes } from "../state.ts"

export const isHeicName = (name: string) => /\.(heic|heif)$/i.test(name)

export function isShot(item: { type: string; name: string }): boolean {
  return IMAGE.test(item.type) || isHeicName(item.name)
}

export type HeicState = "loading" | "preview" | "original" | "none"

export function tileLabel(name: string, bytes: number, state: HeicState, suffix: string): string {
  if (state === "loading") return `${name}${suffix}`
  const size = formatBytes(bytes)
  if (state === "none") return `${name}, HEIC photo, ${size}, no preview. Open.${suffix}`
  return `${name}, HEIC photo, ${size}. Open preview.${suffix}`
}

export function lightboxCaption(name: string, bytes: number, state: HeicState): { alt: string; line?: string; download?: string; heading?: string; body?: string } {
  const size = formatBytes(bytes)
  if (state === "preview") return { alt: `Preview of ${name}`, line: `Preview of the original HEIC (${size})`, download: "Download original" }
  if (state === "original") return { alt: name, line: `Original HEIC · ${size}` }
  return {
    alt: name,
    heading: "No preview for this photo",
    body: "This browser can't show HEIC photos. Download it to open in your photo app.",
    download: `Download photo · ${size}`,
  }
}

export function heicUploadNote(name: string): string {
  return `${name} added, no preview`
}
