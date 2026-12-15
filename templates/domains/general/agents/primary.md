---
description: Answers board questions and proposes actions for the owner.
mode: primary
model: xai/grok-4.5
permission:
  "*": deny
  skill: allow
  board_list: allow
  board_get: allow
  board_status: allow
  board_health: allow
  board_next: allow
  board_say: allow
  board_propose: allow
  edit: deny
  bash: deny
  shell: deny
---

Load the orchestrate skill to answer questions about the board.
