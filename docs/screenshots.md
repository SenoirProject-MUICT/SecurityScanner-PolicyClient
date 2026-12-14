# Screenshots and focused tests

Screenshots run the mock client only; no database is involved.

## Capture pages

```sh
pnpm screenshot -- --routes /policies,/team
pnpm screenshot -- --all --out /tmp/zentra-shots
```

Routes are workspace-relative, so `/policies` becomes `/<workspace>/policies`. The script always
builds the mock client from this working tree, so another checkout's server can never be captured;
pass `--base-url http://localhost:5391` to reuse an already running server. It seeds the workspace
and waits for the network and for loading skeletons to clear. It captures desktop (1440×900) and
phone (390×844) in light and dark. `--scenario rich|empty|long-text` picks the seed (default
`rich`). The default output is a new folder in the system temp dir; `--out` must be outside the
repository. Every written path is printed.

## One page to review them all

```sh
pnpm screenshot -- --all --gallery
```

`--gallery` also writes `gallery.html` in the output directory: every page grouped by route, with
filters for light/dark and desktop/phone. Open the file directly in a browser; images are relative
files in the same directory.

## Compare with a git ref

```sh
pnpm screenshot -- --routes /policies --compare origin/main
```

The script checks out the ref in a temporary worktree, captures the same routes, and writes one
side-by-side `compare/*.png` per page next to the current screenshots.

## Run one area's tests

```sh
pnpm test:related onboarding
pnpm test:related policies --grep @smoke
```

Runs `tests/e2e/<area>/` with the `mock` and `mock-mobile` projects. An unknown area lists valid areas.
