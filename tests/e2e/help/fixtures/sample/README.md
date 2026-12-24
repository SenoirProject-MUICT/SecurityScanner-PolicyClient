---
menu: Every element
topic: Sample
---

# Every element, one system

This page is one Markdown file. It uses each element once.

## Text and links

A paragraph stays short. Use **bold** for words people see on screen, *italics* for a new term, and ~~strikethrough~~ almost never. Link to [another page](safety.md) or to [GitHub’s own guide](https://docs.github.com).

Code inside a sentence, such as `enabled=true` or `.github/workflows/a-very-long-workflow-file-name-that-has-to-wrap-on-a-phone.yml`, keeps the size of the text around it.

## Lists

- A bullet list for things in any order.
- A second item that is long enough to need another line, so you can see where the text goes when it wraps on a phone.
  - One level inside another.

1. A numbered list for steps.
2. One action in each step.

- [x] Repository connected
- [ ] First scan finished

## The same call for several tools

```http
GET https://policy.example.com/api/v1/scanner/policies
```

- **curl**

  ```sh
  curl -sS --fail-with-body \
    -H "Authorization: Bearer $POLICYDESK_API_KEY" \
    "https://policy.example.com/api/v1/scanner/policies"
  ```

- **Postman**

  1. Make a new request and choose **GET**.
  2. Paste the address above.

- **Python**

  ```python
  # A long line wraps with an indent, so nothing hides off screen.
  active = [policy for policy in json.load(open("policies.json"))["policies"] if policy["enabled"] is True]
  ```

## Code

```yaml title=".github/workflows/skillscan.yml"
name: skillscan
on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review]
```

## What comes back

```jsonc
{
  // The workspace your key belongs to.
  "workspaceId": "00000000-0000-0000-0000-000000000001",
  // How many policies are below.
  "count": 1,
  // Every active and inactive policy. Never drafts, pending or rejected.
  "policies": []
}
```

## Other answers

- `304` **Nothing changed.** Keep the copy you have.
  You sent `If-None-Match` with the last ETag.
- `401` **Key not accepted.** Check the key, or make a new one.

  ```json
  {"detail": "Invalid or missing API key."}
  ```

- `429` **Too many calls.** Wait, then try again.
- `503` **Busy or in maintenance.** Wait, then try again.

## Tables

| Role | What they can do |
| --- | --- |
| Owner | Everything, including deleting the workspace. |
| Security admin | Policies, repositories and API keys. |

| Key type | Reads | Calls a minute | Largest answer |
| --- | --- | --- | --- |
| Scanner | Every policy at once | 30 | 5,000 policies |
| Regular | A page at a time | 120 | 200 policies |

## Notes

> [!NOTE]
> Something useful that is easy to miss.

> [!TIP]
> A quicker way to do the same thing.

> [!IMPORTANT]
> Something you need to know.

> [!WARNING]
> Something that will go wrong if you skip it. Read [the answers](#other-answers) first.

> [!CAUTION]
> Something you cannot undo.

> Scanner needs attention: the TypeSafe key is missing

## Pictures

![Two boxes joined by an arrow, the repository and the scanner](images/flow.svg)
*A caption is the line of italics right under the picture.*

## Fold-away details

<details><summary>Parameters</summary>

| Parameter | What it does |
| --- | --- |
| `enabled=true` | Only policies in effect on the date. |
| `on=YYYY-MM-DD` | The date for “in effect”. |

</details>
<details><summary>Something only some people need</summary>

It can hold anything: text, lists, code.

</details>

---

A divider separates the end matter from the page.

Then read [the shapes real pages use](shapes.md), go [back up to the tables](README.md#tables) or [down to the notes](#notes).
