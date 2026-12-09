// The read-only RPC contract: plugin and clients import this. No method decides or approves anything: the server
// gives a handler no caller identity, so an owner-only action cannot be enforced there. Decisions go through the
// owner agent's board_decide and the approval forms.
const json = { type: "object", additionalProperties: true } as const

export const BoardRpc = {
  id: "openboard",
  methods: {
    list: {
      input: { type: "object", properties: { needs_you: { type: "boolean" }, status: { type: "string" } } },
      output: json,
    },
    get: {
      input: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
      output: json,
    },
  },
  events: {
    changed: {
      schema: { type: "object", properties: { id: { type: "string" }, phase: { type: "string" }, status: { type: "string" } }, required: ["id", "phase", "status"] },
    },
  },
} as const
