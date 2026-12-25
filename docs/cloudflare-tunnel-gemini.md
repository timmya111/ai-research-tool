# Cloudflare tunnel for Gemini (app-start)

`pnpm dev` / `pnpm start` run `scripts/ensure-dev-stack.sh`, which soft-starts a Cloudflare tunnel via `scripts/ensure-cloudflare-tunnel.sh`.

## Can the base domain be static?

| Mode | Hostname | How |
| --- | --- | --- |
| **Quick tunnel** (default) | Rotates every start (`*.trycloudflare.com`) | No Cloudflare account |
| **Named tunnel** | **Static** (your domain) | Cloudflare Zero Trust + DNS hostname + tunnel token |

Quick tunnels **cannot** pin a hostname. For a stable Gemini URL you need a **named tunnel** and a hostname on a domain in your Cloudflare account (e.g. `https://profiles.example.com`).

## Static setup (one-time)

1. Cloudflare Dashboard → **Zero Trust** → **Networks** → **Tunnels** → Create tunnel (cloudflared).
2. Add a **Public Hostname**:
   - Subdomain / domain you own (e.g. `profiles` + `example.com`)
   - Service: `http://127.0.0.1:3333`
3. Copy the tunnel **token**.
4. On techno, in `.env.local`:

```bash
CLOUDFLARE_TUNNEL_TOKEN=eyJ...
CLOUDFLARE_PUBLIC_BASE=https://profiles.example.com
ALLOW_LOCAL_AI=1
RESEARCH_KNOWLEDGE_REMOTE=1
# GEMINI_ALIGNMENTS_TOKEN=...   # recommended for remote write APIs
```

5. Restart Next (`pnpm dev`). Ensure will run `cloudflared tunnel run --token …`.

Gemini base (stable):

```text
https://profiles.example.com/api/profiles/person%3Aandrew-mountbatten-windsor
```

## Discover current base

```bash
curl -sS http://127.0.0.1:3333/api/public-base
# or
cat ~/.grok/long-running-background-tasks/cloudflare_public_base_url.txt
```

## Opt out

```bash
SKIP_CLOUDFLARE_TUNNEL_ENSURE=1
```

## Security

While the tunnel is up, public clients can hit profile/research routes if `ALLOW_LOCAL_AI=1` / `RESEARCH_KNOWLEDGE_REMOTE=1`. Prefer a `GEMINI_ALIGNMENTS_TOKEN` for write APIs; stop the tunnel when not sharing (`kill $(cat ~/.grok/long-running-background-tasks/cloudflared_gemini_tunnel.pid)`).
