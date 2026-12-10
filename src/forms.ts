export type OpenForm = { sessionID: string; formID: string }

/** One open form per waiting record. A second create for the same id is cancelled. */
export async function reconcileForms(
  waiting: readonly string[],
  forms: Map<string, OpenForm>,
  create: (id: string) => Promise<OpenForm>,
  cancel: (open: OpenForm) => Promise<void>,
): Promise<void> {
  const want = new Set(waiting)
  for (const [id, open] of [...forms]) {
    if (want.has(id)) continue
    forms.delete(id)
    await cancel(open).catch(() => {})
  }
  for (const id of want) {
    if (forms.has(id)) continue
    const made = await create(id)
    if (forms.has(id)) {
      await cancel(made).catch(() => {})
      continue
    }
    forms.set(id, made)
  }
}
