export function pasteShouldAttach(input: { fileCount: number; textField: boolean; hasPlainText: boolean }): boolean {
  if (input.fileCount < 1) return false
  if (input.textField && input.hasPlainText) return false
  return true
}

export function pastedName(type: string, now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0")
  const ext = type === "image/jpeg" ? "jpg" : (type.split("/")[1] || "png")
  return `Pasted image ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}.${pad(now.getMinutes())}.${ext}`
}

export function displayName(file: File): string {
  if (!file.name || /^image\.\w+$/.test(file.name)) return pastedName(file.type || "image/png")
  return file.name
}
