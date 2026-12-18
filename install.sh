#!/bin/sh
# codetor-provider quraşdırıcısı: skripti, skili və /provider əmrini yerinə qoyur.
set -eu
D=$(cd "$(dirname "$0")" && pwd)
CFG="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
BIN="${CODETOR_BIN_DIR:-$HOME/.local/bin}"
mkdir -p "$BIN" "$CFG/skills/provider-setup" "$CFG/commands"
cp "$D/bin/codetor-provider" "$BIN/codetor-provider"; chmod +x "$BIN/codetor-provider"
cp "$D/providers.json" "$BIN/../providers.json" 2>/dev/null || cp "$D/providers.json" "$CFG/codetor-providers.json"
cp "$D/skills/provider-setup/SKILL.md" "$CFG/skills/provider-setup/SKILL.md"
cp "$D/commands/provider.md" "$CFG/commands/provider.md"
echo "Quraşdırıldı: $BIN/codetor-provider, skil provider-setup, əmr /provider"
case ":$PATH:" in *":$BIN:"*) ;; *) echo "Diqqət: $BIN PATH-də deyil. Əlavə et: export PATH=\"$BIN:\$PATH\"";; esac
echo "Başla: codetor-provider"
