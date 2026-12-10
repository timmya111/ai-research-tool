#!/usr/bin/env bash
# One-shot setup for LAN HTTPS (Caddy + mkcert) in front of Next.js :3333.
# Safe to re-run. Privileged steps print commands for your own terminal (sudo).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BIN="${HOME}/.local/bin"
SHARE="${HOME}/.local/share/ai-research-tool"
CERT_DIR="$SHARE/certs"
CADDY_DIR="$SHARE/caddy"
LR="${HOME}/.grok/long-running-background-tasks"
mkdir -p "$BIN" "$CERT_DIR" "$CADDY_DIR" "$LR"

echo "==> mkcert"
if [[ ! -x "$BIN/mkcert" ]]; then
	curl -fsSL -o /tmp/mkcert "https://dl.filippo.io/mkcert/latest?for=linux/amd64"
	chmod +x /tmp/mkcert
	mv /tmp/mkcert "$BIN/mkcert"
fi
"$BIN/mkcert" -version

echo "==> Caddy"
if [[ ! -x "$BIN/caddy" ]]; then
	VER=$(curl -fsSL https://api.github.com/repos/caddyserver/caddy/releases/latest | python3 -c "import sys,json;print(json.load(sys.stdin)['tag_name'].lstrip('v'))")
	curl -fsSL -o /tmp/caddy.tgz "https://github.com/caddyserver/caddy/releases/download/v${VER}/caddy_${VER}_linux_amd64.tar.gz"
	tar -xzf /tmp/caddy.tgz -C /tmp caddy
	mv /tmp/caddy "$BIN/caddy"
	chmod +x "$BIN/caddy"
fi
"$BIN/caddy" version

LAN_IP=$(ip -4 -o addr show scope global | awk '{print $4}' | cut -d/ -f1 | head -1)
HOST_NAME="${RESEARCH_HTTPS_HOST:-creater.local}"
echo "==> LAN IP ${LAN_IP}  host ${HOST_NAME}"

echo "==> Issue cert"
"$BIN/mkcert" -cert-file "$CERT_DIR/lan.pem" -key-file "$CERT_DIR/lan-key.pem" \
	"$LAN_IP" "$HOST_NAME" "*.${HOST_NAME}" localhost 127.0.0.1 ::1

# Ensure template exists (repo may ship it under share via prior agent run)
if [[ ! -f "$CADDY_DIR/Caddyfile.template" ]]; then
	echo "missing $CADDY_DIR/Caddyfile.template — restore from setup or agent session" >&2
	exit 1
fi

ENV_LOCAL="$ROOT/.env.local"
if [[ -f "$ENV_LOCAL" ]]; then
	echo "==> Update RESEARCH_ALLOWED_DEV_ORIGINS in .env.local"
	if grep -q '^RESEARCH_ALLOWED_DEV_ORIGINS=' "$ENV_LOCAL"; then
		# Ensure IP + creater.local present
		cur=$(grep '^RESEARCH_ALLOWED_DEV_ORIGINS=' "$ENV_LOCAL" | cut -d= -f2-)
		need_ip=1; need_host=1
		[[ ",$cur," == *",$LAN_IP,"* ]] && need_ip=0
		[[ ",$cur," == *",$HOST_NAME,"* ]] && need_host=0
		new="$cur"
		[[ "$need_ip" -eq 1 ]] && new="${new},${LAN_IP}"
		[[ "$need_host" -eq 1 ]] && new="${new},${HOST_NAME}"
		new=$(echo "$new" | sed 's/^,//' | sed 's/,,/,/g')
		sed -i "s|^RESEARCH_ALLOWED_DEV_ORIGINS=.*|RESEARCH_ALLOWED_DEV_ORIGINS=${new}|" "$ENV_LOCAL"
		echo "    RESEARCH_ALLOWED_DEV_ORIGINS=${new}"
	else
		echo "RESEARCH_ALLOWED_DEV_ORIGINS=${LAN_IP},${HOST_NAME}" >>"$ENV_LOCAL"
	fi
fi

chmod +x "$LR/run_caddy_lan_https.sh" "$LR/watch_caddy_lan_https.sh" 2>/dev/null || true

CAROOT=$("$BIN/mkcert" -CAROOT)
cat <<EOF

=== Done (binaries + cert) ===

Next.js stays on http://127.0.0.1:3333
Caddy will serve HTTPS on the LAN.

Privileged one-time steps (run in YOUR terminal with sudo):

  1) Trust the local CA on this machine (browsers stop warning):
       $BIN/mkcert -install

  2) Allow Caddy to bind :443 without root:
       sudo setcap 'cap_net_bind_service=+ep' "$BIN/caddy"

  3) Open the firewall:
       sudo ufw allow 443/tcp comment 'AI Research Tool HTTPS'
       sudo ufw allow 80/tcp comment 'AI Research Tool HTTP→HTTPS'
       sudo ufw reload

  4) Start the proxy:
       bash $LR/run_caddy_lan_https.sh

Then open:
  https://${HOST_NAME}/
  https://${LAN_IP}/

Other devices on the LAN must trust the CA once:
  copy ${CAROOT}/rootCA.pem
  - Android: Settings → Security → Install cert → CA cert
  - iOS: AirDrop/Files → install profile → General → About → Certificate Trust Settings
  - Windows: double-click → Install to "Trusted Root Certification Authorities"
  - macOS: Keychain Access → System → Certificates → Always Trust
  - Linux Firefox: Settings → Certificates → Import
  - Linux Chrome: chrome://settings/certificates → Authorities → Import

Fallback without sudo/setcap (port 8443):
  RESEARCH_HTTPS_PORT=8443 bash $LR/run_caddy_lan_https.sh
  → https://${HOST_NAME}:8443/

CA root: ${CAROOT}/rootCA.pem
Cert:    ${CERT_DIR}/lan.pem
EOF
