---
menu: Hostile text
order: 2
---

# Text that only looks like code to run

\<script>window.__helpRan = 'escaped'\</script> and &lt;img src=x onerror="window.__helpRan='entity'"&gt; are words.

## Inside code

`<script>window.__helpRan='inline'</script>`

```text title="<img src=x onerror=window.__helpRan='title'>"
<script>window.__helpRan='block'</script>
<a href="javascript:window.__helpRan='link'">x</a>
```

```jsonc
{
  // <img src=x onerror="window.__helpRan='comment'">
  "name": "</script><script>window.__helpRan='json'</script>"
}
```

## Inside a label

- `200` **\<javascript:void>** is not a link.
  Nor is [this](https://example.com/?q=%3Cscript%3E "<script>window.__helpRan='tooltip'</script>").

| A | B | C |
| - | - | - |
| \<b onmouseover=x> | `"><img src=x onerror=window.__helpRan='cell'>` | 3 |
