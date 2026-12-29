# How to write a help page

Each file in a topic folder here is one page of the help site. This file is not a page.

## Add a page

1. Pick a topic folder, such as `docs/help/api/`.
2. Add a file. Its name becomes the address: `api/list.md` is `/help/api/list`.
3. Start with the menu name, the title and one short introduction:

```markdown
---
menu: A page at a time
order: 2
---

# Read policies a page at a time

Use a regular key and your workspace ID.
```

A new topic is a new folder with a `README.md` that also says `topic: Its name`.

| Setting | What it does |
| --- | --- |
| `menu` | The short name in the menu. Without it, the title is used. |
| `order` | The place in the menu, smallest first. In a topic’s `README.md` it places the topic. |
| `topic` | The topic’s name. Only in a topic’s `README.md`. |

## Write it

- Say what the reader can do now. Put the first action near the top.
- One idea in each paragraph. Short, everyday words.
- Use two or three notes on a page at most. If everything stands out, nothing does.
- Fold away what only some people need.
- Take every fact from the code or the real screens. Use the labels exactly as the screen shows them.
- Never paste a real key, name or workspace ID.

## Pieces you can use

| You want | Write |
| --- | --- |
| The same thing for several tools | A bullet list. Each bullet is a bold name with code or steps under it. |
| An example answer, explained | A `jsonc` block with a `//` line above each field. |
| A list of answers | A bullet list. Each bullet starts with the number in backticks. |
| A note | `> [!NOTE]`, or `TIP`, `IMPORTANT`, `WARNING`, `CAUTION`. |
| A fold | `<details><summary>Title</summary>`, a blank line, the text, a blank line, `</details>`. |
| This server’s address | `https://policy.example.com`. The app puts in the real one. |
| A picture | `![What it shows](images/name.png)` with the caption in italics on the next line. |

The two fold tags are the only HTML allowed.

Link to other pages by file, such as `[A page at a time](list.md)`. It works on GitHub and in the app.

## Thai pages

Thai pages live in `docs/help-th/`, in the same topic folders and with the same file names as the
English pages. When the app is in Thai, a page that exists there replaces the English one; a page
without a Thai file stays in English instead of going missing. Links in a Thai page may point at an
English-only page.

## Check it

This names the file, the line and the fix. It checks both `docs/help` and `docs/help-th`. CI runs it
on every pull request that changes a help page:

```sh
pnpm help:check
```

The API pages are tested against the API’s own source, in `tests/e2e/help/api-guide.content.spec.ts`. If you change a field or a status answer, change the page too:

```sh
pnpm exec playwright test tests/e2e/help/api-guide.content.spec.ts --project=mock
```
