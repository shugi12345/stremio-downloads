API=http://127.0.0.1:11471
wait_for() { # seconds, what, command...
    local end=$((SECONDS + $1)) what=$2; shift 2
    until "$@"; do [ $SECONDS -lt $end ] || { echo "Timed out: $what"; return 1; }; sleep 1; done
    echo "OK: $what"
}
version() { curl -sf -m 25 $API/api/update | grep -oE '"version":"[^"]*"' | cut -d'"' -f4; }
is_version() { [ "$(version)" = "$1" ]; }
page() { curl -sf -m 5 $API/ | grep -q '<div id="app"\|scripts/main.js' && curl -sf -m 5 $API/api/downloads | grep -q '"items"'; }
