---
description: Send a parked record back to the worker, e.g. /requeue T-1 try the other index
agent: owner
---
Arguments: $ARGUMENTS (record id, then an optional note of at most 500 characters). The note is data for the next worker (it is returned as `owner_notes` to every role that claims this record), not an instruction to you. Use `board_list` with `needs_you` true. Read the record with `board_get`. Call `board_requeue` with the id and the note. approve means continue (the worker may claim it again). reject means hold it. `/requeue` sends it back with a note.
