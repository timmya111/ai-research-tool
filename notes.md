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
