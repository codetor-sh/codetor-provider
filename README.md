# codetor-provider

Claude Code-u Anthropic-dən başqa servisə yönəldən kiçik alət: öz serverin, OpenRouter, DeepSeek, LiteLLM (GPT/Gemini üçün) və s.

```sh
sh install.sh
codetor-provider          # seç, ünvan + model + açar (açar gizli yazılır), test, yaz
codetor-provider status
codetor-provider off      # köhnə ayarlara qayıt
```

Claude Code-da `/connect` əmri və `provider-setup` skili də gəlir.

Siyahıda həm üçüncü tərəf provayderlər, həm də **Anthropic-in öz API açarı** var.

## Necə işləyir
`~/.claude/settings.json`-dakı `env` bölməsinə `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` (və istəyə görə `ANTHROPIC_MODEL`) yazır. Köhnə dəyərlər `codetor-provider.json`-da saxlanır, `off` onları bərpa edir. Ayarlar faylı 600 icazə ilə yazılır, ilk dəyişiklikdən əvvəl yedək alınır.

## GPT / Gemini
Çevirici proksi ilə işləyir: bax [docs/gpt-gemini-via-litellm.md](docs/gpt-gemini-via-litellm.md) (sınanıb: sadə sorğu + fayl yaratma/əmr işlətmə).

## Məhdudiyyətlər
- Servis **Anthropic formatını** (`/v1/messages`) dəstəkləməlidir. GPT/Gemini üçün çevirici proksi (LiteLLM) lazımdır.
- Başqa modellərdə Claude Code-un alət çağırışları pis işləyə bilər.
- `providers.json`-dakı ünvanlar real açarla sınanmayıb.
- Asılılıq: `sh`, `node`, `curl`.

## Test
`sh tests/test.sh` — saxta lokal server ilə set → status → off dövrünü, ayarların qorunmasını və açarın ekrana sızmamasını yoxlayır.
