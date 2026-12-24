#!/usr/bin/env bash
# Light USGS/ScienceBase pulls — mrdata bulk zips hang from techno; skip them.
set -euo pipefail
ROOT="${GEO_CAMPAIGN_OUT:-/home/techno/Dev/webDev/ai-research-tool/.data/us-geo-aquifer-mineral}"
USGS="$ROOT/usgs"; mkdir -p "$USGS"
UA="ai-research-tool-geo-aquifer-mineral/1.0"
LOG="$ROOT/_usgs_curl_log.jsonl"; : >"$LOG"
ts(){ date -u +%Y-%m-%dT%H:%M:%SZ; }
fetch(){ local url="$1" dest="$2" label="$3" maxt="${4:-90}"; echo "[$(ts)] GET $label"; if curl -fL --connect-timeout 10 --max-time "$maxt" -A "$UA" -o "$dest" "$url"; then bytes=$(wc -c <"$dest"|tr -d ' '); printf '{"at":"%s","id":"%s","ok":true,"bytes":%s}\n' "$(ts)" "$label" "$bytes" >>"$LOG"; echo "  ok $bytes"; else printf '{"at":"%s","id":"%s","ok":false}\n' "$(ts)" "$label" >>"$LOG"; echo "  FAIL $label"; rm -f "$dest"; return 1; fi; }
[[ -f "$USGS/aquifers_us.zip" && ! -f "$USGS/us_aquifers/us_aquifers.shp" ]] && { mkdir -p "$USGS/us_aquifers"; unzip -o -q "$USGS/aquifers_us.zip" -d "$USGS/us_aquifers"; }
echo "[$(ts)] skip mrdata bulk zips (DataLinks/MRDS/mineplant hang from this host)"
fetch "https://www.sciencebase.gov/catalog/items?q=Earth%20MRI%20focus%20areas&format=json&max=50" "$USGS/earth-mri-focus-sciencebase.json" earth-mri-focus-sciencebase 60 || true
fetch "https://www.sciencebase.gov/catalog/items?q=critical%20minerals%20United%20States&format=json&max=50" "$USGS/critical-minerals-sciencebase.json" critical-minerals-sciencebase 60 || true
printf '{"finishedAt":"%s","note":"aquifers shapefile on disk; skipped hanging mrdata bulk","aquifersShp":"%s"}\n' "$(ts)" "$USGS/us_aquifers/us_aquifers.shp" >"$ROOT/_usgs_curl_summary.json"
cat "$ROOT/_usgs_curl_summary.json"
