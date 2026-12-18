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
`codetor-provider use gemini` və ya `use openai`: paketin içindəki kiçik çevirici (`bridge/codetor-bridge.mjs`, asılılıqsız Node) avtomatik işə düşür. LiteLLM və ya başqa proksi quraşdırmaq lazım deyil. Sınanıb: sadə sorğu, kod yazma, çox addımlı tapşırıq (real Gemini və GPT). Alternativ proksilər: [docs/gpt-gemini-via-litellm.md](docs/gpt-gemini-via-litellm.md).

## Claude Code daxilindən
`/connect` yaz: provayder və model seçilir (açar söhbətə düşmür: `! codetor-provider key "<ad>"`), söhbət eyni pəncərədə davam edir.

## Məhdudiyyətlər
- Servis **Anthropic formatını** (`/v1/messages`) dəstəkləməlidir. GPT/Gemini üçün çevirici proksi (LiteLLM) lazımdır.
- Başqa modellərdə Claude Code-un alət çağırışları pis işləyə bilər.
- `providers.json`-dakı ünvanlar real açarla sınanmayıb.
- Asılılıq: `sh`, `node`, `curl`.

## Test
`sh tests/test.sh` — saxta lokal server ilə set → status → off dövrünü, ayarların qorunmasını və açarın ekrana sızmamasını yoxlayır.
