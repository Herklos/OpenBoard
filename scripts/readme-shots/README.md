# README screenshots

Regenerate the images in `docs/img/` when cutting a release:

```sh
node scripts/readme-shots/run.mjs
```

The command seeds a throwaway board through `openboard init` and the `Board` journal (no runner, no model calls), serves `openboard web`, and drives headless Chrome over the DevTools protocol. It writes `hero.gif`, the dark and light stills, and `social.png`.

Each still and the hero are captured from a newly seeded board. The hero starts from the resting board, before T-24 exists. The caption band is the 80 px under a 730 px board, inside the 1440×810 frame.

The runner pill stays Paused. It reads `runner.state === "on"` from the live snapshot, and that state is written only by a `server_started` event when the opencode plugin holds the writer lock. Starting that plugin would call a model. The shot server is `openboard web`, which does not write `server_started`, so the pill is left as the app reports it.

The fifteen earlier chores are done thirty days before the frozen clock, so the 7-day done window hides them and the board does not say they were cancelled.

Chrome has to be on `PATH`, or `CHROME` has to point at the binary. Encoding uses `gifski` at 1200 px and quality 80 when that binary is installed. Otherwise it uses `ffmpeg` with `palettegen` and `paletteuse`. If the GIF is over 5 MB the script retries at 1080 px, then at 10 fps, and exits if it is still over. Stills are 1100 px wide, shot at 2x, and compressed with `oxipng` when that binary is installed. A still over 350 KB fails the run. Images are regenerated at release time; they are not produced by the app at runtime.
