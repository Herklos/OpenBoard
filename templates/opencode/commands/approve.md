---
description: Approve or reject a waiting record, e.g. /approve S-1 approve
agent: owner
---
Arguments: $ARGUMENTS (record id, then approve or reject, then an optional note). Read the record with `board_get`, restate in one line what is being decided, then call `board_decide`.
