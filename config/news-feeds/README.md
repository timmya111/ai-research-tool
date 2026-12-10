# News feed catalog seeds

Committed catalogs for a fresh clone. On first use the app (and `pnpm news:rss`) copies these into `.data/news-feeds/` when the runtime file is missing.

| File | Ingest |
| --- | --- |
| `construction-infra-feeds.json` | `pnpm news:rss` / `pnpm news:rss:daily` |
| `tx-ok-crime-feeds.json` | Set `NEWS_RSS_CATALOG=config/news-feeds/tx-ok-crime-feeds.json` (or the `.data` copy) |
| `corporate-real-estate-feeds.json` | Catalog / docs; wire when CRE ingest is enabled |

Enable/disable feeds in the UI at `/data` (writes `.data/news-feeds/*` + `.data/data-plumbing.json`).
