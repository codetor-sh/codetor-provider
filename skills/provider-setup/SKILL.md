---
name: provider-setup
description: Claude Code-u Anthropic-dən başqa model servisinə (öz serveri, OpenRouter, DeepSeek, LiteLLM və s.) yönəltmək, provayderi dəyişmək və ya Anthropic-ə qaytarmaq. İstifadəçi "başqa modellə işlət", "GPT/Gemini ilə", "öz API-m", "provayder", "base url", "Anthropic olmadan" deyəndə yüklə.
---

# Provayder quraşdırması (codetor-provider)

Claude Code `ANTHROPIC_BASE_URL` + açar ayarına baxır. `codetor-provider` bunları `~/.claude/settings.json`-a yazır.

## Açıq söhbətdən çıxmadan keçid (sınanıb 2026-12-18)
Claude Code `settings.json`-dakı `env`-i canlı oxuyur: ayarı dəyişəndən sonra söhbətdən çıxmaq lazım deyil, növbəti mesaj yeni provayderə gedir və söhbətin yaddaşı qalır.
1. İstifadəçi söhbətdə `! codetor-provider` yazır, provayder seçir, açarı gizli sahəyə yazır.
2. Skript üçüncü tərəf provayderlərdə `CLAUDE_CODE_DISABLE_ADVISOR_TOOL=1` də yazır (Anthropic-in server aləti `advisor` başqa provayderdə HTTP 422 verir).
3. Söhbət eyni pəncərədə davam edir. Geri qayıtmaq üçün `! codetor-provider off`.
Sınanıb (eyni prosesdə, yaddaş qaldı): Anthropic → DeepSeek və Anthropic → Gemini (`/connect gemini`). Başqa istiqamətlər sınanmayıb.

## Gemini / OpenAI: yerli çevirici (körpü)
Bu servislər Anthropic formatını bilmir. `codetor-provider use gemini|openai` paketdəki `codetor-bridge.mjs`-i (asılılıqsız Node, yalnız 127.0.0.1) arxa planda işə salır və Claude Code-u ora yönəldir. Settings-də real açar yox, təsadüfi yerli token olur. Körpü dayanıbsa: `! codetor-provider ensure`. `off` onu söndürür.
Öz OpenAI-formatlı ünvanı: `codetor-provider use <ad> <model> --openai https://.../v1` (açar əvvəl `key <ad>` ilə yazılır).

## Qayda (pozma)
- **Açarı heç vaxt özün yazma, istəmə, söhbətdə göstərmə.** İstifadəçi onu yalnız skriptin gizli sahəsinə yazır.
- Skripti istifadəçi özü işlətsin: `! codetor-provider` (söhbətdə `!` prefiksi ilə).
- Dəyişiklikdən sonra Claude Code-u yenidən açmaq lazımdır.

## Əmrlər
- `codetor-provider` — seç, ünvan/model/açar yaz, test sorğusu göndərilir, sonra yazılır.
- `codetor-provider status` — hazırda nə aktivdir (açar göstərilmir).
- `codetor-provider off` — köhnə ayarlara qayıdır (Anthropic).
- `codetor-provider list` — hazır provayderlər (pullu/pulsuz etiketi ilə).

Siyahıda modellər `FREE` ilə işarələnir (adı `-free` və ya `:free` ilə bitənlər). Bu etiket adlandırmaya əsaslanır, servisin pulsuzluq şərtlərini yoxlamır: şərtləri provayderin sənədindən oxu.

## Anthropic-in öz API açarı
- Siyahıda "Anthropic (öz API açarın)" var: açar `ANTHROPIC_API_KEY` kimi yazılır, ünvan dəyişmir. Claude abunəsi (`/login`) əvəzinə API açarı ilə işləmək üçündür; ödəniş API hesabından gedir.
- Aktiv rejimi `/status` ilə yoxla ("Anthropic base URL" sətri).

## Məhdudiyyətlər (istifadəçiyə düzgün de)
- Server **Anthropic formatında** (`/v1/messages`) cavab verməlidir. GPT və Gemini bu formatda danışmır: aralarına çevirici proksi (məs. LiteLLM) qoyulur.
- Claude Code Claude üçün yazılıb. Başqa modellərdə fayl redaktəsi və əmr çağırışları pis işləyə bilər. "Hər modeldə işləyir" demə.
- `providers.json`-dakı ünvanlar sınanmayıb, statusu "yoxlanmayıb"-dır. Real açarla yoxlanmayınca "işləyir" yazma.

## Xəta halları
- HTTP 401 → açar səhvdir və ya bu ünvana aid deyil.
- HTTP 404 → ünvanın sonunda `/v1/messages` yoxdur: servis Anthropic formatını dəstəkləmir (proksi lazımdır).
- Test keçdi, amma Claude Code işləmir → modelin adı səhvdir; `ANTHROPIC_MODEL`-i servisin verdiyi adla yaz.
