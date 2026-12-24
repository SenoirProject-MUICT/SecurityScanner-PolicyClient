---
menu: Shapes
---

# Shapes that real pages use

Code after a list, two calls in one block, placeholders and folded code.

## After a list

1. Sign in.
2. Ask for a token.

```sh
curl -sS -d '{"password": "<your password>"}' https://policy.example.com/api/v1/auth/sign-in
curl -sS -H "Authorization: Bearer $TOKEN" https://policy.example.com/api/v1/api-keys
```

Require `security review (<branch>)` on other branches.

## Folded code

<details><summary>Show the answer</summary>

```json
{"id": "<key id>"}
```

</details>

## Answers with a link

- `413` **Too many for one answer.** Read them [after the list](#after-a-list).

  The list is never cut short.

## หัวข้อภาษาไทย

A heading in Thai, with [a link to itself](#หัวข้อภาษาไทย).
