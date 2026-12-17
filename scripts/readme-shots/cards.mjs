export const DEMO_MODELS = {
  planner: "anthropic/claude-sonnet-5.5",
  builder: "xai/grok-4.7",
  reviewer: "mistral/mistral-large",
}

export const SEED_AT = "2026-12-17T12:00:00.000Z"

/** Cents so two runs sum to the same $2.13. */
export const COSTS = {
  "T-16": 21,
  "T-17": 58,
  "T-18": 2,
  "T-19": 64,
  "T-20": 1,
  "T-21": 27,
  "T-22": 1,
  "T-23": 1,
  "T-24": 38,
}

export const FEATURE = `name: readme-feature
applies_to: task
label: Feature
summary: Build a change and wait for the owner before it is done.
flow:
  - step: planner.scope
  - step: builder.implement
    requires: [tests_pass]
  - step: reviewer.verify
    on_reject: builder.implement
    max_loops: 3
    on_exhausted: human
  - gate: human.approve
    then: { status: done }
`
