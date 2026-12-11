# Release 0.3.0

This file does nothing. The repository does not publish or tag anything.

`package.json` stays at the last release until you edit it below. The local archive command is `scripts/release.sh`. It writes a tarball and `SHA256SUMS` in a directory you choose. It does not tag, push, or upload.

The TUI, the desktop panel and a phone were not checked by hand. They stay in Not verified in `CHANGELOG.md`. That list is not a gate on the tag.

Commands are fish. One command per block. Run them yourself, in order, from the repository.

Reread Not verified in `CHANGELOG.md`, and the checklists in `docs/TUI_NOTES.md` and `docs/DESKTOP_NOTES.md`, so you know what the tag does not claim.

```fish
sh scripts/gate.sh
```

```fish
spikes/run_all.sh
```

When the gate and the matrix are acceptable, set the version and the date, then commit, tag and push the tag.

```fish
# edit package.json version to 0.3.0
# edit the CHANGELOG heading to: ## 0.3.0 - YYYY-MM-DD
```

```fish
git commit -m "Release 0.3.0"
```

```fish
git tag -a v0.3.0
```

```fish
git push origin v0.3.0
```

Build the local archive in a temporary directory if you want the tarball. Do not publish it from this file.

```fish
set -x OB_RELEASE_OUT (mktemp -d)
scripts/release.sh
```
