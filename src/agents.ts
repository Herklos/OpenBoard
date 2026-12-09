// The model an agent really runs with, read from the session's messages. The agent file only declares a default:
// session.model is null when that default is used, so the family would be wrong or missing if read from there.
export type SessionMessage = { id?: string; type?: string; model?: { providerID?: string; id?: string } }

export function modelOfMessage(messages: SessionMessage[], messageID?: string): string | undefined {
  const m = messages.find((x) => x.id === messageID) ?? [...messages].reverse().find((x) => x.type === "assistant")
  return m?.model?.providerID && m.model.id ? `${m.model.providerID}/${m.model.id}` : undefined
}
