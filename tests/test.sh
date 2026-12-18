#!/bin/sh
# Lokal saxta server + saxta HOME ilə: set → status → off dövrü, mövcud ayarların qorunması, açarın sızmaması.
set -eu
D=$(cd "$(dirname "$0")/.." && pwd); T=$(mktemp -d); trap 'kill $SP 2>/dev/null; rm -rf "$T"' EXIT
mkdir -p "$T/cfg"; echo '{"theme":"dark","env":{"FOO":"1","ANTHROPIC_MODEL":"old-model"}}' > "$T/cfg/settings.json"
python3 -I - "$T" <<'PY' &
import http.server,sys,json
class H(http.server.BaseHTTPRequestHandler):
    def do_POST(s):
        if s.path=="/v1/chat/completions":
            n=int(s.headers.get("content-length") or 0); s.rfile.read(n)
            ok = s.headers.get("authorization")=="Bearer SECRET-KEY-123"
            s.send_response(200 if ok else 401); s.send_header("content-type","application/json"); s.end_headers()
            s.wfile.write(b'{"id":"x","choices":[{"finish_reason":"stop","message":{"content":"pong"}}],"usage":{"prompt_tokens":1,"completion_tokens":1}}' if ok else b'{"error":"bad"}'); return
        ok = s.headers.get("x-api-key")=="SECRET-KEY-123" and s.path=="/v1/messages"
        s.send_response(200 if ok else 401); s.end_headers(); s.wfile.write(b'{"type":"message"}')
    def do_GET(s):
        ok = s.headers.get("x-api-key")=="SECRET-KEY-123" and s.path.startswith("/v1/models")
        s.send_response(200 if ok else 401); s.end_headers(); s.wfile.write(b'{"data":[{"id":"alpha"},{"id":"beta-free"}]}')
    def log_message(*a): pass
http.server.HTTPServer(("127.0.0.1",18999),H).serve_forever()
PY
SP=$!; sleep 1
export CLAUDE_CONFIG_DIR="$T/cfg"
OUT=$(printf '0\nhttp://127.0.0.1:18999\nSECRET-KEY-123\nmy-model\n' | sh "$D/bin/codetor-provider" set 2>&1) || { echo "$OUT"; exit 1; }
echo "$OUT" | grep -q "HTTP 200" || { echo "probe 200 yoxdur: $OUT"; exit 1; }
echo "$OUT" | grep -q "SECRET-KEY-123" && { echo "AÇAR EKRANA SIZDI"; exit 1; }
node -e 'const c=require(process.argv[1]);const e=c.env;if(e.ANTHROPIC_BASE_URL!=="http://127.0.0.1:18999"||e.ANTHROPIC_AUTH_TOKEN!=="SECRET-KEY-123"||e.ANTHROPIC_MODEL!=="my-model"||e.FOO!=="1"||c.theme!=="dark")process.exit(2)' "$T/cfg/settings.json" || { echo "set səhv"; exit 1; }
sh "$D/bin/codetor-provider" status | grep -q "başqa provayder" || { echo "status səhv"; exit 1; }
sh "$D/bin/codetor-provider" status | grep -q "SECRET" && { echo "status açarı göstərdi"; exit 1; }
sh "$D/bin/codetor-provider" off >/dev/null
node -e 'const c=require(process.argv[1]);const e=c.env;if(e.ANTHROPIC_MODEL!=="old-model"||e.FOO!=="1"||e.ANTHROPIC_BASE_URL||e.ANTHROPIC_AUTH_TOKEN||c.theme!=="dark")process.exit(2)' "$T/cfg/settings.json" || { echo "off köhnəni bərpa etmədi"; exit 1; }
# səhv açar: yazılmasın
printf '0\nhttp://127.0.0.1:18999\nWRONG\n\nn\n' | sh "$D/bin/codetor-provider" set >/dev/null 2>&1 && { echo "səhv açar yazıldı"; exit 1; }
node -e 'const e=require(process.argv[1]).env;if(e.ANTHROPIC_BASE_URL)process.exit(2)' "$T/cfg/settings.json" || { echo "səhv açar settings-ə düşdü"; exit 1; }
# api_key rejimi (Anthropic öz açarı): ANTHROPIC_API_KEY yazılır, AUTH_TOKEN yox; rejim dəyişəndə qalıq qalmır
cat > "$T/presets.json" <<'JSON'
{"providers":[{"name":"MockAnthropic","base_url":"http://127.0.0.1:18999","auth":"api_key","model":"","small_model":"","status":"x"}]}
JSON
printf '1\nSECRET-KEY-123\n\n' | CODETOR_PROVIDER_PRESETS="$T/presets.json" sh "$D/bin/codetor-provider" set >/dev/null 2>&1 || { echo "api_key set alınmadı"; exit 1; }
node -e 'const e=require(process.argv[1]).env;if(e.ANTHROPIC_API_KEY!=="SECRET-KEY-123"||e.ANTHROPIC_AUTH_TOKEN||e.ANTHROPIC_MODEL)process.exit(2)' "$T/cfg/settings.json" || { echo "api_key rejimi səhv"; exit 1; }
sh "$D/bin/codetor-provider" off >/dev/null
node -e 'const c=require(process.argv[1]);const e=c.env;if(e.ANTHROPIC_API_KEY||e.ANTHROPIC_BASE_URL||e.ANTHROPIC_MODEL!=="old-model"||e.FOO!=="1")process.exit(2)' "$T/cfg/settings.json" || { echo "api_key off səhv"; exit 1; }
# model siyahısı: FREE etiketi + nömrə ilə seçim
OUT=$(printf '0\nhttp://127.0.0.1:18999\nSECRET-KEY-123\n2\n' | sh "$D/bin/codetor-provider" set 2>&1) || { echo "$OUT"; exit 1; }
echo "$OUT" | grep -q "beta-free   \[FREE\]" || { echo "FREE etiketi yoxdur: $OUT"; exit 1; }
echo "$OUT" | grep -q "alpha" && echo "$OUT" | grep -q "alpha   \[FREE\]" && { echo "alpha səhvən FREE"; exit 1; }
node -e 'if(require(process.argv[1]).env.ANTHROPIC_MODEL!=="beta-free")process.exit(2)' "$T/cfg/settings.json" || { echo "nömrə ilə seçim səhv"; exit 1; }
# /connect üçün qeyri-interaktiv əmrlər: key → keys → models → use
export CODETOR_KEYS="$T/keys.json"
cat > "$T/presets2.json" <<'JSON'
{"providers":[{"name":"MockProv","base_url":"http://127.0.0.1:18999","model":"alpha","small_model":"","tier":"paid","status":"x","env":{"CLAUDE_CODE_DISABLE_ADVISOR_TOOL":"1"}}]}
JSON
export CODETOR_PROVIDER_PRESETS="$T/presets2.json"
OUT=$(sh "$D/bin/codetor-provider" use mockprov 2>&1) && { echo "açarsız use keçdi"; exit 1; }
echo "$OUT" | grep -q "AÇAR_YOXDUR" || { echo "AÇAR_YOXDUR yoxdur: $OUT"; exit 1; }
printf %s "SECRET-KEY-123" | sh "$D/bin/codetor-provider" key MockProv >/dev/null 2>&1 || { echo "key alınmadı"; exit 1; }
[ "$(stat -f %Lp "$CODETOR_KEYS" 2>/dev/null || stat -c %a "$CODETOR_KEYS")" = "600" ] || { echo "keys.json icazəsi 600 deyil"; exit 1; }
sh "$D/bin/codetor-provider" keys | grep -q "açar VAR" || { echo "keys səhv"; exit 1; }
sh "$D/bin/codetor-provider" keys | grep -q "SECRET" && { echo "keys açarı göstərdi"; exit 1; }
sh "$D/bin/codetor-provider" models mock | grep -q "beta-free  \\[FREE\\]" || { echo "models FREE səhv"; exit 1; }
OUT=$(sh "$D/bin/codetor-provider" use mock beta-free 2>&1) || { echo "use alınmadı: $OUT"; exit 1; }
echo "$OUT" | grep -q "^TAMAM" || { echo "TAMAM yoxdur: $OUT"; exit 1; }
echo "$OUT" | grep -q "SECRET" && { echo "use açarı göstərdi"; exit 1; }
node -e 'const e=require(process.argv[1]).env;if(e.ANTHROPIC_MODEL!=="beta-free"||e.ANTHROPIC_AUTH_TOKEN!=="SECRET-KEY-123"||e.CLAUDE_CODE_DISABLE_ADVISOR_TOOL!=="1")process.exit(2)' "$T/cfg/settings.json" || { echo "use ayarları səhv"; exit 1; }
sh "$D/bin/codetor-provider" off >/dev/null
node -e 'const e=require(process.argv[1]).env||{};if(e.CLAUDE_CODE_DISABLE_ADVISOR_TOOL||e.ANTHROPIC_BASE_URL)process.exit(2)' "$T/cfg/settings.json" || { echo "off əlavə env-i təmizləmədi"; exit 1; }
# quraşdırıcı: bütün fayllar yerindədir və quraşdırılmış skript presetləri tapır
IB=$(mktemp -d); IC=$(mktemp -d)
CODETOR_BIN_DIR="$IB/bin" CLAUDE_CONFIG_DIR="$IC" sh "$D/install.sh" >/dev/null 2>&1 || { echo "install.sh xəta verdi"; exit 1; }
for f in "$IB/bin/codetor-provider" "$IB/providers.json" "$IC/skills/provider-setup/SKILL.md" "$IC/commands/connect.md"; do [ -f "$f" ] || { echo "quraşdırılmayıb: $f"; exit 1; }; done
unset CODETOR_PROVIDER_PRESETS
sh "$IB/bin/codetor-provider" list | grep -q "DeepSeek" || { echo "quraşdırılmış skript presetləri tapmadı"; exit 1; }
rm -rf "$IB" "$IC"
# körpü (OpenAI formatlı provayder): use → körpü işləyir → settings-də yalnız yerli token → ensure → off
cat > "$T/presets3.json" <<'JSON'
{"providers":[{"name":"BridgedMock","base_url":"","bridge":{"upstream":"http://127.0.0.1:18999/v1","port":18997},"model":"mock-model","tier":"paid","status":"x","env":{"CLAUDE_CODE_DISABLE_ADVISOR_TOOL":"1"}}]}
JSON
export CODETOR_PROVIDER_PRESETS="$T/presets3.json"
printf %s "SECRET-KEY-123" | sh "$D/bin/codetor-provider" key BridgedMock >/dev/null 2>&1
OUT=$(sh "$D/bin/codetor-provider" use bridgedmock 2>&1) || { echo "körpülü use alınmadı: $OUT"; exit 1; }
echo "$OUT" | grep -q "^TAMAM" && echo "$OUT" | grep -q "Körpü işləyir" || { echo "körpü mesajı yoxdur: $OUT"; exit 1; }
echo "$OUT" | grep -q "SECRET" && { echo "körpülü use açarı göstərdi"; exit 1; }
curl -s -m 3 http://127.0.0.1:18997/health | grep -q ok || { echo "körpü işləmir"; exit 1; }
node -e 'const e=require(process.argv[1]).env;if(e.ANTHROPIC_BASE_URL!=="http://127.0.0.1:18997"||e.ANTHROPIC_MODEL!=="mock-model"||!e.ANTHROPIC_AUTH_TOKEN||e.ANTHROPIC_AUTH_TOKEN==="SECRET-KEY-123")process.exit(2)' "$T/cfg/settings.json" || { echo "körpülü settings səhv (real açar settings-ə düşməməlidir)"; exit 1; }
grep -q "SECRET-KEY-123" "$T/cfg/settings.json" && { echo "real açar settings.json-dadır"; exit 1; }
sh "$D/bin/codetor-provider" status | grep -q "körpü: işləyir" || { echo "status körpünü göstərmir"; exit 1; }
kill "$(node -e 'console.log(require(process.argv[1]).pid)' "$T/cfg/codetor-bridge.json")"; sleep 0.5
sh "$D/bin/codetor-provider" status | grep -q "DAYANIB" || { echo "status dayanmış körpünü göstərmir"; exit 1; }
sh "$D/bin/codetor-provider" ensure | grep -q "bərpa" || { echo "ensure bərpa etmədi"; exit 1; }
curl -s -m 3 http://127.0.0.1:18997/health | grep -q ok || { echo "ensure-dən sonra körpü işləmir"; exit 1; }
sh "$D/bin/codetor-provider" off >/dev/null
curl -s -m 2 http://127.0.0.1:18997/health >/dev/null 2>&1 && { echo "off körpünü söndürmədi"; exit 1; }
[ ! -f "$T/cfg/codetor-bridge.json" ] || { echo "körpü konfiqi qalıb"; exit 1; }
echo "OK: 26 yoxlama keçdi"
