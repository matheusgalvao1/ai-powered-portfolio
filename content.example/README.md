# Example content layout

This folder mirrors the `content/` directory a private `portfolio-content`
checkout can provide. It is synthetic and is **not** loaded by the app.

To use it as a starting point, copy a file into your private checkout under
`content/`, change the front matter and body, then run `pnpm sync:content`.

## Front matter

Every file needs:

```yaml
---
title: A short title
collection: experience
summary: One line shown in search results.
tags: [teaching, community]
aliases: [alternative name]
url: https://example.com
status: active
---
```

- `collection` groups documents and is the filter for `search_content`.
- `tags` and `aliases` are searchable metadata, not prose.
- `status` is `active` or `deprecated`.
- `id` is optional; it defaults to the file name and is namespaced under the
  collection.

The body is split into sections at `##` headings. Each section becomes a
search result and a `read_content` target.
