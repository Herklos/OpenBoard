---
description: File a new record, e.g. /file task Bound retries
agent: owner
---
Arguments: $ARGUMENTS (kind, then title). Ask for missing details in one question, then call `board_file`.

Pass any supplied fields and existing record IDs as `fields` and `refs` in `board_file`. In the CLI, use repeatable `openboard file --field key=value` and `--ref ID` flags.
