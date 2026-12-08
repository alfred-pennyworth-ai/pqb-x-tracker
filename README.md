# pqb-x-tracker

A plain static website that displays the latest X (Twitter) discussion and news about post-quantum Bitcoin — including BIP-360/P2MR, BIP-361, SHRINCS, QRAMP, CHECKSIGMUX, and quantum freeze debates.

It is a companion to [pqbtracker.com](https://pqbtracker.com), deployed at [https://alfred-pennyworth-ai.github.io/pqb-x-tracker/](https://alfred-pennyworth-ai.github.io/pqb-x-tracker/).

## Architecture

- Hand-written HTML, CSS, and vanilla JavaScript in `site/` — no framework, no npm, no build step, no server, and no third-party scripts, fonts, CDNs, or analytics.
- The browser never calls X or any external API and requires no API keys. Its only network request is a same-origin relative fetch to `data/feed.json` (with `cache: "no-store"` and a cache-busting query string).
- All text from `data/feed.json` is treated as untrusted and rendered via DOM nodes (`createElement` / `textContent`, never `innerHTML`). Only explicit `http://` and `https://` URLs are rendered as links.

## Filtering & URL parameters

- **Min engagement**: Posts can be filtered by engagement score (`likes + 2*reposts + 2*quotes + replies`) with the preset buttons **All** (`0`), **5+**, **25+**, and **100+**. The default minimum is `5` (hiding low-engagement posts; the News list is unaffected).
- **Persistence & `?min=`**: The chosen minimum is saved in `localStorage` (`pqb-x-tracker-min-engagement`) and reflected in the URL as `?min=0`, `?min=25`, or `?min=100` (removed when set to the default `5`). On load, a valid `?min=` query parameter (`0`, `5`, `25`, or `100`) takes precedence over the saved preference.

## Repository layout

- `site/index.html`, `site/styles.css`, `site/app.js` — the static site.
- `data/feed.json` — the single JSON feed read by the site.
- `DATA.md` and `data/feed.schema.json` — the data contract and JSON Schema.
- `.github/workflows/pages.yml` — GitHub Actions workflow that validates `data/feed.json`, assembles `_site`, and deploys to GitHub Pages.

## Data contract

See [DATA.md](DATA.md) for the full specification of `data/feed.json` and [data/feed.schema.json](data/feed.schema.json) for the JSON Schema (draft 2020-12).

## How the feed is updated

An external updater bot refreshes `data/feed.json` on branch `main` approximately every 30 minutes via the GitHub contents API. When `sample` is `true` (as in the seeded example data), the site shows a prominent sample-data notice banner.

## Preview locally

Because `site/index.html` fetches the relative path `data/feed.json`, assemble the site and feed into a temporary directory (matching the GitHub Pages layout) and serve it over HTTP:

```sh
rm -rf /tmp/pqb-x-tracker-site
mkdir -p /tmp/pqb-x-tracker-site/data
cp -R site/. /tmp/pqb-x-tracker-site/
cp data/feed.json /tmp/pqb-x-tracker-site/data/feed.json
python3 -m http.server --directory /tmp/pqb-x-tracker-site 8000
```

Then open `http://localhost:8000/` in a browser.

## Deployments

GitHub Pages is deployed automatically by [`.github/workflows/pages.yml`](.github/workflows/pages.yml):

- Triggers on every push to `main` (with no path filter, so every update to `data/feed.json` triggers a redeploy) and via manual `workflow_dispatch`.
- Validates that `data/feed.json` parses as JSON and contains `posts` and `news` arrays before uploading.
- Assembles `_site/` containing `site/`, `data/feed.json`, and `.nojekyll`, then uploads and deploys the Pages artifact to the `github-pages` environment.

## Disclaimer

Posts shown on the site are public links to x.com. This project is an independent tracker and is not affiliated with X.
