# Data contract: `data/feed.json`

The site is static and reads one file, `data/feed.json` on branch `main`. It never calls X
or any API. An external updater rewrites this file about every 30 minutes through the GitHub
contents API; every commit to it redeploys GitHub Pages.

Machine-readable schema: `data/feed.schema.json` (JSON Schema, draft 2020-12).

## Top level

| field | type | notes |
|---|---|---|
| `sample` | boolean, optional | `true` only in the seeded example. The site shows a "sample data" banner when true. The updater writes `false` or omits it. |
| `schema_version` | integer | Currently `1`. |
| `updated_at` | string, ISO 8601 UTC (`2026-12-08T22:00:00Z`) | When the file was last refreshed. Shown as "last updated". |
| `query_notes` | string | Free text on what was searched. Shown in an "about this feed" note. |
| `posts` | array | X posts, any order (the site sorts). May be empty. |
| `news` | array | News articles, any order (the site sorts by `published_at` desc). May be empty. |

## `posts[]`

| field | type | notes |
|---|---|---|
| `id` | string | X post id. A string, because it exceeds the safe integer range. Unique. |
| `url` | string | Full `https://x.com/<handle>/status/<id>` link. |
| `author_handle` | string | Without the `@`. |
| `author_name` | string | Display name. |
| `created_at` | string, ISO 8601 UTC | Post time. |
| `text` | string | Plain text, no HTML. The site must escape it. |
| `likes`, `reposts`, `replies`, `quotes` | integer >= 0 | Counts at fetch time. |
| `topic_tags` | string[] | Free-form short labels, e.g. `BIP-360`, `P2MR`, `BIP-361`, `SHRINCS`, `QRAMP`, `CHECKSIGMUX`, `quantum freeze`. May be empty. The site builds its tag filter from whatever appears. |

Engagement score used for "most engaged" sorting: `likes + 2*reposts + 2*quotes + replies`.

## `news[]`

| field | type | notes |
|---|---|---|
| `title` | string | Headline. |
| `url` | string | Link to the article. |
| `source` | string | Publication or site name. |
| `published_at` | string, ISO 8601 UTC | Publish time. |
| `summary` | string | One or two sentences, plain text. |

## Rules

- Valid JSON, UTF-8, top-level object. All fields above are always present (use `[]` and `""`, never omit).
- Unknown extra fields must be ignored by the site, so the updater can add fields later.
- The site must treat every string as untrusted: no `innerHTML` with feed text, and only open `http(s)` URLs.
- Only public post links and short text excerpts belong here. No keys or tokens.
