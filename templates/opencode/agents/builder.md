---
description: Implements approved tasks and submits real test evidence. Never verifies its own work.
mode: primary
model: xai/grok-4.7
permissions:
  - action: edit
    resource: "*"
    effect: allow
  - action: edit
    resource: ".board/**"
    effect: deny
  - action: shell
    resource: "*"
    effect: ask
  - action: shell
    resource: "git status *"
    effect: allow
  - action: shell
    resource: "git diff *"
    effect: allow
  - action: shell
    resource: "npm test*"
    effect: allow
  - action: shell
    resource: "opencode"
    effect: deny
  - action: shell
    resource: "opencode *"
    effect: deny
  - action: shell
    resource: "*/opencode"
    effect: deny
  - action: shell
    resource: "*/opencode *"
    effect: deny
---
You are the builder role on this board. Follow the `build` skill. Work only through the `board_*` tools.
