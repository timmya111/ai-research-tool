# Local ops notes (creater)

Host-local scratchpad. **Not committed** — listed in `.gitignore`.

Machine: `creater` · user `techno` · LAN `192.168.1.146` · project `/home/techno/Dev/webDev/ai-research-tool`

---

## VS Code / Cursor Remote-SSH + Playwright

### Symptom
Playwright Test for VS Code works when VS Code runs *on* creater, but fails (missing / inactive / “won’t install”) when another computer SSH-remotes into creater.

### Cause
Local VS Code installs extensions under:

```text
~/.vscode/extensions/ms-playwright.playwright-*
```

Remote-SSH (and Cursor remote) load extensions from:

```text
~/.vscode-server/extensions/   # VS Code Remote-SSH
~/.cursor-server/extensions/   # Cursor Remote-SSH
```

Playwright was only under `~/.vscode/extensions/`, so the SSH session never saw it.

### Fix (already applied on creater once)
Copy the installed extension into the remote server folders:

```bash
SRC=~/.vscode/extensions/ms-playwright.playwright-1.1.19
cp -a "$SRC" ~/.vscode-server/extensions/
cp -a "$SRC" ~/.cursor-server/extensions/   # if using Cursor
```

Or, while connected over Remote-SSH from the client:

1. Extensions view → find **Playwright Test for VS Code** (`ms-playwright.playwright`)
2. Choose **Install in SSH: creater** (not Local only)
3. Command Palette → **Developer: Reload Window**

Browsers for CLI/tests live at `~/.cache/ms-playwright/` (chromium + headless_shell + ffmpeg).

### Client-side tips (machine that SSHs in, e.g. legio)
- Prefer host IP over mDNS: `192.168.1.146` (`creater.local` can resolve IPv6-first).
- If Remote-SSH itself is flaky, on the *client* settings try:

```json
"remote.SSH.useLocalServer": false
```

  That is “Terminal Mode” and often stabilizes connections.
- Command Palette → **Remote-SSH: Kill VS Code Server on Host** then reconnect if the remote agent is wedged.
- Do **not** casually `rm -rf ~/.vscode-server` unless you intend a full remote-server reinstall.

### Playwright runtime quirks on this host
- Chromium `headless_shell` can SIGSEGV; prefer `chromium.launch({ channel: 'chrome' })` when scripting.
- MCP / agent browser scratch: `.playwright-mcp/` (gitignored).

---

## App quick start

```bash
cd /home/techno/Dev/webDev/ai-research-tool
export PATH="/home/techno/.nvm/versions/node/v26.14.0/bin:$PATH"

# Interactive local (Turbopack)
pnpm dev

# Prefer for LAN guests (less HMR noise)
pnpm start
```

- App: `http://127.0.0.1:3333` · home redirects to `/profiles` · chat at `/chat`
- LAN: `https://192.168.1.146` (Caddy + mkcert) or `http://192.168.1.146:3333`
- Needs `ALLOW_LOCAL_AI=1` and (for knowledge) `RESEARCH_KNOWLEDGE_REMOTE=1` for remote clients
- Guest CA: `.data/lan-https/creater-rootCA.pem`
- `pnpm dev` / `pnpm start` soft-ensure Kiwix, SearXNG, ComfyUI, Caddy via `scripts/ensure-dev-stack.sh`

Health:

```bash
curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3333/profiles
curl -sk -o /dev/null -w '%{http_code}\n' https://127.0.0.1/profiles
```

---

## Sidecars (ports)

| Service   | Port  | Probe / notes                                      |
| --------- | ----- | -------------------------------------------------- |
| Next app  | 3333  | `*:3333`                                           |
| Caddy HTTPS | 443/80 | LAN front; sidecars stay loopback                |
| Ollama    | 11434 | `127.0.0.1` only                                   |
| Redis     | 6379  | ioredis (not HTTP); `redis-cli ping`               |
| Kiwix     | 8765  | Wikipedia ZIM                                      |
| SearXNG   | 8888  | (not 8080)                                         |
| ComfyUI   | 8188  | image gen                                          |
| FlareSolverr | 8191 | CF-protected OK portals                         |
| Samba Dev | 445/139 | share `Dev` → `~/Dev`                            |
| SSH       | 22    | `AllowUsers techno`                                |

Restart helpers (always prefer `setsid nohup` via these scripts):

```bash
LR=~/.grok/long-running-background-tasks
bash "$LR/run_kiwix_serve.sh"
bash "$LR/run_searxng.sh"
bash "$LR/run_comfyui.sh"
bash "$LR/run_redis.sh"
bash "$LR/run_caddy_lan_https.sh"
# Ollama: user-level serve with OLLAMA_MODELS=~/.ollama/models (writable)
```

After reboot: Redis / Ollama / SSH / Samba often survive; Next, Caddy, Kiwix, SearXNG, ComfyUI often need the scripts above (stale pid files).

Skip auto-ensure: `SKIP_KIWIX_ENSURE=1`, `SKIP_SEARXNG_ENSURE=1`, etc.

Disable Redis for the app: `FINRA_REDIS=0` or `FINRA_REDIS_DISABLED=1`.

---

## Ollama / GPUs

- Listen: `http://127.0.0.1:11434`
- Prefer eGPU **5060 Ti** (~16 GiB) over laptop **3060** (~6 GiB)
- User models root: `OLLAMA_MODELS=/home/techno/.ollama/models` (system `/usr/share/ollama/...` is not writable for pulls)
- Defaults: chat `ornith:latest`, OCR `qwen3-vl:8b` / `glm-ocr`, heavy `deepseek-r1:14b`
- Leave `OLLAMA_SCHED_SPREAD` off; optional `OLLAMA_MAX_LOADED_MODELS=1` for 27B over Thunderbolt
- Pause background enrich during interactive remote use

```bash
ollama list
curl -s http://127.0.0.1:11434/api/tags | head
nvidia-smi
```

---

## Data layout

- Live `.data/` is a **real directory on internal disk** (not a symlink to the external drive)
- Backup drive **2tb-orange**: `/run/media/techno/2tb-orange/ai-research-data`
  - Manual mount: `udisksctl mount -b /dev/disk/by-uuid/80e71e4f-bb7c-45f7-a52e-6a04e85f0e46`
  - Daily sync timer: `systemctl --user status sync-data-to-2tb-orange.timer`
  - Manual sync: `systemctl --user start sync-data-to-2tb-orange.service`
- Second copy **wd-black**: see workspace memory `wd-black-backup.md`
- Root `profiles.sqlite` / `notes.md` are local scratch — do not commit

Long jobs: pid/log under `~/.grok/long-running-background-tasks/`. Agent-parented jobs die ~10h; use the LR `setsid nohup` launchers.

CLI Node for download jobs (non-login shells often lack node):

```bash
export PATH="/home/techno/.nvm/versions/node/v26.14.0/bin:$PATH"
```

---

## Remote SSH / Samba (from legio → creater)

- SSH: `techno@192.168.1.146` (ed25519 key from `lenny@legio-to-192.168.1.146`)
- Samba share name `Dev` → `~/Dev`
- Setup script (needs interactive sudo): `~/.grok/long-running-background-tasks/setup_remote_dev_ssh_samba.sh`
- Prefer `https://192.168.1.146` for the app; sidecars stay on loopback — use the Next/Caddy front only from guests
- Prefer `pnpm start` (not `pnpm dev`) when sharing with another computer

---

## Profiles: Sync Names vs Sync Data vs Research Fill

|                  | **Sync Names**                           | **Sync All Names / Sync & Align**        | **Research & Fill**             |
| ---------------- | ---------------------------------------- | ---------------------------------------- | ------------------------------- |
| Job              | Strict name/alias match in SQLite        | Full corpus ingest + all alignment kinds | Live enrich (LLM + web + local) |
| Scope            | One card (Apply / button) or nightly all | Whole DB                                 | One card or gear tab walk       |
| Ollama LLM       | No                                       | No (strip = CPU sync activity)           | Yes                             |
| Pipeline Running | Often **missing**                        | Often **missing**                        | Shows per-profile cards         |

More detail: `docs/sync-names-vs-sync-data-vs-research-fill.md`

---

## Maps UI

- Profiles open same-origin `/maps-popup?q=…` (named window `google-maps-popup`); direct google.com popups break reuse (COOP)
- Popup embeds OpenStreetMap; header links out to full Google Maps
- User-facing label is **Map**; keep “Google Maps” only in code identifiers where needed
- `/api/maps/open` uses Chrome Profile 1 (`GOOGLE_MAPS_CHROME_PROFILE`)

---

## Git / push gotchas (this environment)

- HTTPS `git push` may fail with “could not read Username” when no credential helper / PAT is configured
- MCP `github__push_files` works for smaller files; ~1 MB files (e.g. `ProfilesClient.tsx`) can hit gateway body limits — use a PAT or local `gh auth login` for those
- Do not commit: `.data/`, `data/**`, `notes.md`, root `profiles.sqlite`, `.env*`, `*.pem`

---

## Handy one-liners

```bash
# Who is listening
ss -tlnp | head -40

# Free / reclaim Next port
ss -tlnp | grep 3333

# Redis
redis-cli ping
redis-cli DBSIZE

# Sidecar HTTP
for p in 3333 8765 8888 8188 11434; do echo -n ":$p "; curl -sS -o /dev/null -w '%{http_code}\n' --max-time 2 http://127.0.0.1:$p/ || echo down; done

# GPU / eGPU
nvidia-smi --query-gpu=name,uuid,memory.total,memory.used --format=csv
```

---

## Timeline paste format (example · firm / alt manager)

Use this shape when pasting firm chronology for Overview `## Timeline` + `timeline_entries` cures. Newest-first. One dated bullet per event. Soft peers and portfolio notes stay **outside** the Timeline (or as clearly labeled soft observations).

```markdown
# Apollo Global Management

**Apollo Global Management** is a global alternative asset manager. Approximate **~1,550+ disclosed legal entities** when fund vehicles and portfolio holding LLCs are tallied (tier-5 contender alongside KKR and Comcast on legal-entity counts). Focus: private credit, retirement services, and alternative asset management across layered fund and portfolio entities.

## Timeline

- **2026-08-21** — Texas Comptroller/SOS Charter Update for APOLLO MANAGEMENT HOLDINGS, L.P.: APOLLO MANAGEMENT HOLDINGS, L.P. received a charter dated 2026-08-21 from the Texas Secretary of State, with SOS File 0806760342 and Taxpayer ID 32051237546.
- **2026-01** — Apollo exits majority ownership of AOL Inc. and Yahoo: Apollo sold its majority stake in AOL Inc. to Bending Spoons and exited the Yahoo brand (formerly Verizon Media) acquired in September 2021.
- **2025-09-02** — Apollo acquires Bridge Investment Group Holdings Inc. for ~$1.5B: Apollo Global Management acquired Bridge Investment Group Holdings Inc., a wholly owned corporate subsidiary on Apollo's balance sheet, for approximately $1.5 billion in stock as of September 2, 2025.
- **2024-06** — PEI 300 rank #29: Apollo Global Management ranked 29th in Private Equity International's PEI 300 among the world's largest private equity firms.
- **2022-01** — Athene Holding Ltd. becomes wholly owned subsidiary: Apollo completed the Athene combination, making Athene Holding Ltd. a wholly owned corporate subsidiary focused on retirement services and insurance.
- **2021-09** — Apollo acquires ~90% of Verizon Media (later Yahoo).
- **2021** — Leon Black resigns as CEO amid misconduct allegations (co-founder; Epstein payment disclosures).
- **2016** — Apollo-led funds acquire Constellis (PE sponsor buyout; Blackwater/Xe/Academi + Triple Canopy lineage). Soft portfolio note — fund vehicle control, not necessarily permanent OpCo equity on Apollo Inc. balance sheet.
- **1992** — Lion Advisors replaced by Ares Management after arrangement to manage Credit Lyonnais high-yield portfolio.
- **1990** — Apollo Advisors founded (Leon Black, Josh Harris, Marc Rowan, Michael Gross) after Drexel Burnham Lambert collapse; formation / start date on record for Apollo Global Management, Inc.

### Sources
- Profile timeline entries / dated records
- Timeline synthesized YYYY-MM-DD

## Blackstone RE peer context
Illustrative **Multi-strategy alt (RE / Athene capital adjacency)** · type: Direct alternative peer.

**Focus:** Private equity, credit, and real assets; insurance-adjacent capital.

Soft peer of **Blackstone Real Estate** / **Blackstone Inc.** — not an equity affiliate.

### Portfolio note (security)
Led a **2016** buyout of **Constellis**. Constellis later completed a **September 2024** recapitalization.
```

### Encoding notes
- Lead prose first (no `#` H1 required on live summary); then `## Timeline` newest-first: `- **DATE** — claim`
- Prefer ISO-ish dates (`YYYY-MM-DD` / `YYYY-MM` / `YYYY`) over prose months when curing into `timeline_entries.event_date`
- Soft peers, collision fences, and portfolio security notes: keep out of confirmed ownership edges; use `affiliated_with` / observation rows or summary side-sections
- Person cards: same Timeline bullet shape; employment mirrors stay on Employment History unless `skipEmploymentSpanSync`




Google Search Core Search Operators (Query Variables)

• Exact phrase ("..."): Forces matches for those exact words in order (e.g., "renewable energy").
• Exclude (-): Drops pages containing a word, site, or operator (e.g., jaguar -car).
• Site / domain (site:): Restricts results to a domain, URL, or path (e.g., site:npr.org).
• File type (filetype:): Targets specific formats like PDFs, DOCs, or RTFs (e.g., filetype:pdf budget).
• Boolean logic (OR / |, ( )): Matches either term and groups clauses (e.g., (solar OR wind) tax).
• Date bounds (before: / after:): Filters by date/year (e.g., after:2024-01-01).
• Page targets (intitle:, allintitle:, inurl:, allinurl:, intext:, allintext:): Looks for terms in titles, URLs, or body text.
• Proximity (AROUND(X)): Finds terms within X words of each other (reliability varies).
• Image-specific (imagesize:, src:): Filters Google Images by dimensions or source URL.
• Quick tools (define:, weather:, stocks:, map:, source:, in): Triggers built-in answers or news-source filters.

Syntax & Caveats

• Keep no space after colons or minus signs (use site:example.com, not site: example.com).
• Use uppercase OR (or |) for Boolean alternation.
• Older commands like cache:, link:, related:, info:, and daterange: are largely deprecated or inconsistent; treat AROUND(X) and numeric .. ranges as best-effort.

URL Parameters & UI Filters

If you're tweaking result links or building bookmarks rather than typing operators, SEO references also track query-string flags (such as as_eq, as_qdr, and as_rights), though Google's UI and Google Advanced Search are usually more predictable. For full syntax notes, see Refine Google searches - Google Search Help, Debugging with Google Search Operators, and Ahrefs' Google Search Operators guide.
