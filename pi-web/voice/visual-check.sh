#!/usr/bin/env bash
# Visual regression harness for the Pi Voice UI.
#
# Serves pi-web/ over HTTP, renders every demo state of /voice in headless
# Firefox at the Niri floating-window size, and writes PNG screenshots for
# human/model inspection. Usage: voice/visual-check.sh [output-dir]
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
webroot="$(cd "$here/.." && pwd)"
outdir="${1:-/tmp/pi-voice-visual}"
port="${PI_VOICE_VISUAL_PORT:-39117}"
firefox_bin="${PI_VOICE_FIREFOX:-$(command -v firefox || true)}"
python_bin="${PI_VOICE_PYTHON:-$(command -v python3 || true)}"

if [ -z "$firefox_bin" ]; then
	echo "visual-check: firefox not found" >&2
	exit 1
fi
if [ -z "$python_bin" ]; then
	echo "visual-check: python3 not found" >&2
	exit 1
fi

mkdir -p "$outdir"
profile="$(mktemp -d "${TMPDIR:-/tmp}/pi-voice-visual-profile.XXXXXX")"
server_log="$outdir/server.log"
"$python_bin" -m http.server "$port" --bind 127.0.0.1 --directory "$webroot" >"$server_log" 2>&1 &
server_pid=$!
cleanup() {
	kill "$server_pid" 2>/dev/null || true
	rm -rf "$profile"
}
trap cleanup EXIT

for _ in $(seq 1 50); do
	if curl -fsS "http://127.0.0.1:$port/voice/index.html" >/dev/null 2>&1; then break; fi
	sleep 0.1
done

states=("connecting" "listening" "hearing" "working" "speaking" "ended" "error")
for state in "${states[@]}"; do
	shot="$outdir/$state.png"
	rm -f "$shot"
	MOZ_HEADLESS=1 "$firefox_bin" --headless --no-remote --profile "$profile" \
		--window-size=380,640 --screenshot "$shot" \
		"http://127.0.0.1:$port/voice/index.html?demo=$state" >/dev/null 2>&1 || {
		echo "visual-check: screenshot failed for $state" >&2
		exit 1
	}
	if [ ! -s "$shot" ]; then
		echo "visual-check: missing screenshot for $state" >&2
		exit 1
	fi
	echo "$shot"
done
