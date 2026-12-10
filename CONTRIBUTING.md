# Contributing to Policy Desk

## Visual tests

If your change alters how the web client looks, update the approved screenshots in the same pull request. You need Docker.

```sh
pnpm test:visual          # compare with the approved images
pnpm test:visual:update   # write new ones after an intended change, then commit tests/visual
```

Check every changed image before committing it. [`docs/visual-testing.md`](docs/visual-testing.md) explains how to read a failure, add a component or page, and fix common problems.
