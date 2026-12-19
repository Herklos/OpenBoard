import { toast } from "../ui/toast.tsx"

export async function copyText(text: string, ok: string): Promise<void> {
  try {
    if (!navigator.clipboard?.writeText) throw new Error("no clipboard")
    await navigator.clipboard.writeText(text)
    toast(ok)
  } catch {
    toast("Couldn't copy.")
  }
}
