---
description: Approve or reject a waiting record, e.g. /approve S-1 approve
agent: owner
---
Arguments: $ARGUMENTS (record id, then approve or reject, then an optional note). Use `board_list` with `needs_you` true to check that the record is waiting. Read it with `board_get`, restate in one line what is being decided, then call `board_decide`. approve = continue (the worker may claim it again); reject = hold it; `/requeue` = send it back with a note. The person can also decide by answering the OpenBoard approval form. A gate (`gate: true`) is decided here, not with `/requeue`.
