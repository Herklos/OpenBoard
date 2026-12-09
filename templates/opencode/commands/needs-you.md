---
description: List records waiting for your decision
agent: owner
---
Call `board_list` with `needs_you` true. For each record give its id, title, why it waits, and the exact text to decide on. The person decides by answering the OpenBoard approval form on phone, TUI or desktop, or by running `/approve <id> approve` here in the owner agent. Do not decide.
