export async function actionPostResult(res: Response): Promise<{ status: number; outcome: string; queued: string; warning?: string; code?: string; sentence?: string; next?: string; requestId?: string }> {
  let body: { error?: unknown; message?: unknown; queued?: unknown; warning?: unknown; code?: unknown; sentence?: unknown; next?: unknown; requestId?: unknown } = {}
  try { body = await res.json() as typeof body } catch { /* status only */ }
  const sentence = typeof body.sentence === "string" ? body.sentence : ""
  const code = typeof body.code === "string" && body.code ? body.code : typeof body.error === "string" ? body.error : ""
  const next = typeof body.next === "string" ? body.next : ""
  const requestId = typeof body.requestId === "string" ? body.requestId : ""
  const outcome = res.status === 202 ? "queued" : sentence || (typeof body.message === "string" ? body.message : typeof body.error === "string" ? body.error : String(res.status))
  return {
    status: res.status,
    outcome,
    queued: typeof body.queued === "string" ? body.queued : "",
    ...(typeof body.warning === "string" ? { warning: body.warning } : {}),
    ...(code ? { code } : {}),
    ...(sentence ? { sentence } : {}),
    ...(next ? { next } : {}),
    ...(requestId ? { requestId } : {}),
  }
}
