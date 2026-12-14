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
    view: {
      input: { type: "object", properties: { view: { type: "string" }, kind: { type: "string" }, tag: { type: "string" }, role: { type: "string" }, id: { type: "string" }, n: { type: "number" }, type: { type: "string" } } },
      output: json,
    },
    status: {
      input: { type: "object", properties: {} },
      output: json,
    },
    session: {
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
