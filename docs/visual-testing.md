# Visual tests

Visual tests take a screenshot of a component or page and compare it with an **approved image** kept in this repository. When the two differ, the test fails and shows you both images and the difference. They catch what other tests miss: a broken layout, a wrong colour, clipped text, a theme that stopped applying.

> Visual tests are paused in CI (since 2026-12-14). The tests and snapshots are kept; run locally with `pnpm test:visual`. To re-enable, change the `visual` row in `.github/ci-rules.yml` (and refresh the table with `node scripts/ci/rules-table.mjs --write`).

- [What you need](#what-you-need)
- [Run them](#run-them)
- [You changed the UI: update the approved images](#you-changed-the-ui-update-the-approved-images)
- [Read a failure](#read-a-failure)
- [Add a component or page](#add-a-component-or-page)
- [How screenshots stay stable](#how-screenshots-stay-stable)
- [Troubleshooting](#troubleshooting)

## What you need

- The project's packages: `pnpm install`.
- Docker, running: Docker Desktop, OrbStack or Docker Engine.

You do not need a database, a backend or a browser install. The tests use the web client's sample data, inside the official Playwright Docker image that matches the repository's Playwright version.

The first run downloads that image (about 2.7 GB) and the Linux packages, so give it several minutes. Later runs reuse both. On Apple Silicon the image runs emulated, which makes visual tests noticeably slower than other tests.

## Run them

| Command | What it does |
| --- | --- |
| `pnpm test:visual` | Compares the app with the approved images |
| `pnpm test:visual:update` | Writes new approved images, then runs every test three times to check they are stable |

Anything after the command goes to Playwright, so you can run part of the suite:

```sh
pnpm test:visual tests/visual/components      # one folder
pnpm test:visual -g "button"                  # tests whose name contains "button"
pnpm test:visual -g "policies, dark"          # one page in one theme
```

Do not run `playwright test -c playwright.visual.config.ts` yourself. It stops with an error outside the image, so that nobody commits screenshots made on another operating system.

## You changed the UI: update the approved images

Do this whenever a change is **meant** to alter how something looks. The person who changes the UI updates the images, in the same pull request.

1. **Compare first**, to see what your change affects:

   ```sh
   pnpm test:visual
   ```

2. **Check every failure.** Open the report (see [Read a failure](#read-a-failure)). If something changed that you did not intend, fix the code. Do not update over it.

3. **Write the new images:**

   ```sh
   pnpm test:visual:update
   ```

   To update only some, add a filter: `pnpm test:visual:update -g "button"`.

4. **Look at what changed**, then commit the images with your code:

   ```sh
   git status tests/visual
   git add tests/visual
   git commit
   ```

   Only the images that really changed are rewritten.

5. **In the pull request**, GitHub shows each changed image under *Files changed*, with side-by-side and swipe views. Reviewers: approve the images as carefully as the code, because once merged they are what "correct" means.

If an image has a merge conflict, do not pick a side by hand. Take either one, finish the merge, and run `pnpm test:visual:update` again.

## Read a failure

A failing run ends with the names of the failed tests. Open the report in your own browser:

```sh
pnpm exec playwright show-report playwright-report/visual
```

Click a failed test to see:

- **Expected**: the approved image.
- **Actual**: what the app looks like now.
- **Diff**: the changed pixels, in red.
- **Slider** and **Side by side** views to compare them.

The same three images are also saved under `test-results/visual/`.

A message such as `A snapshot doesn't exist` means a new test has no approved image yet: run `pnpm test:visual:update` and commit the new file.

## Add a component or page

Test names and images are grouped like this:

```text
tests/visual/
├── components/   basic parts (gallery), their states and overlays, composite parts
├── pages/        key pages at desktop and phone width
└── support/      fixed clock, sample data, page list
```

Each spec keeps its images in a `__screenshots__` folder beside it.

**A new basic part** (a file in `apps/client/src/components/ui`):

1. Add a story that shows its variants and states in `apps/client/src/visual/stories/`.
2. Add the story's name to the list in `tests/visual/components/primitives.visual.spec.ts`. A test fails while the two lists differ.
3. Run `pnpm test:visual:update -g "<name>"`, check the images, and commit them.

The gallery is `apps/client/visual.html`. It exists only for these tests and is not part of the production build. To look at it while writing a story, run `VITE_DATA_MODE=mock pnpm dev` and open <http://localhost:5173/visual.html?story=button&theme=dark>.

**A new composite part** (something built from basic parts, such as a card or a list): add a story in `apps/client/src/visual/stories/composites.tsx` with its normal, empty and long-text cases, then add it to `compositeStories` and to `composites.visual.spec.ts`. If it needs the whole app around it, add a test there that opens the app with seeded data instead.

**A new page:** add an entry to `tests/visual/support/screens.ts`. It is captured at desktop and phone width, in light and dark. Wait for text that only appears once the page has loaded.

## How screenshots stay stable

- One environment: the pinned `linux/amd64` Playwright image, on every computer and on CI.
- The clock reads 15 June 2026, 10:00 UTC. Time zone, language and window size are fixed.
- Animations and transitions are off from the first paint, and the text cursor is hidden.
- The app version shown in screenshots is fixed, so commits and releases do not change images.
- Data comes from the client's sample data, seeded for each test.
- The app is built once and served, so nothing recompiles during a test.
- A pixel counts as changed after a very small colour difference (`threshold: 0.02`), and a test fails above 10 changed pixels. Do not raise these to silence a flaky test: find what moves.
- There are no retries. A test that fails now and then is a bug to fix, not to re-run.

**When Playwright is upgraded**, the image changes with it and some pixels usually do too. Run `pnpm test:visual:update` in the upgrade pull request.

## CI

The **Policy Platform / Visual / Screenshots** check runs `pnpm nx run visual:visual` inside the same pinned image, when the client or the visual tests changed. It is part of **CI result**, so a failing screenshot blocks the merge.

To see a failure, open the **Playwright tests failed** comment on the pull request and click the test: the report shows the expected, actual and diff images. The `blob-report-visual` artifact of the run holds the same data.

CI only compares. It never writes or commits images.

**When Playwright is upgraded**, also change the image tag in `.github/workflows/ci-visual.yml`.

## Troubleshooting

**"Visual tests need Docker"**: start Docker Desktop or OrbStack, wait until it is ready, and try again.

**"Visual tests only run inside the pinned Playwright Docker image"**: use `pnpm test:visual`, not `playwright test`.

**"Port 5392 is already used"**: this port is inside the container, so another visual run is using the same container setup. Wait for it to finish.

**Install errors inside the container**, or packages that seem out of date: remove the container's package volumes and run again.

```sh
docker volume ls --quiet --filter name=policydesk-visual | xargs docker volume rm
```

**The run is killed or very slow**: give Docker at least 4 GB of memory.

**Many images differ although you changed nothing visible**: check that your branch is up to date and that `pnpm-lock.yaml` has no local changes, because a different version of a UI or font package changes pixels.
