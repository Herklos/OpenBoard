# Release 0.12.3

This file does nothing. The repository does not publish or tag anything.

`package.json` stays at the last release until you edit it below. The local archive command is `scripts/release.sh`. It writes a tarball and `SHA256SUMS` in a directory you choose. It does not tag, push, or upload.

The TUI, the desktop panel and a phone were not checked by hand. They stay in Not verified in `CHANGELOG.md`. That list is not a gate on the tag.

Commands are fish. One command per block. Run them yourself, in order, from the repository.

Reread Not verified in `CHANGELOG.md`, and the checklists in `docs/TUI_NOTES.md` and `docs/DESKTOP_NOTES.md`, so you know what the tag does not claim.

```fish
sh scripts/gate.sh
```

The gate runs `scripts/prerelease-check.sh`. When `CHANGELOG.md` has no `## Unreleased` section the check prints that there is nothing to simulate and exits 0; otherwise, in a temporary copy, it renames that heading to `## <next patch> - <UTC date>`, sets that version in `package.json`, and runs every test file that reads `CHANGELOG.md` or `package.json`. A failure prints the file name and the check exits non-zero, so a test tied to the first changelog section shows up before the release edit.

```fish
spikes/run_all.sh
```

When the gate and the matrix are acceptable, set the version and the date, then commit, tag and push the tag.

```fish
# edit package.json version to 0.12.3
# edit the CHANGELOG heading to: ## 0.12.3 - YYYY-MM-DD
```

```fish
git commit -m "Release 0.12.3"
```

```fish
git tag -a v0.12.3
```

```fish
git push origin v0.12.3
```

Build the local archive in a temporary directory if you want the tarball. Do not publish it from this file.

```fish
set -x OB_RELEASE_OUT (mktemp -d)
scripts/release.sh
```
