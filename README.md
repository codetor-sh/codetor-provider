# connect — Claude Code-da `/connect`

OpenCode-un `/connect`-i kimi: Claude Code-un içində `/connect` yaz, siyahıdan provayder və modeli seç, açarı əlavə et və söhbətdən çıxmadan davam et. Anthropic, DeepSeek, Gemini, OpenAI (və Kimi, GLM, OpenRouter) dəstəklənir.

Windows, macOS və Linux üçün nəzərdə tutulub (yalnız Node 18+ lazımdır, Claude Code ilə birlikdə var). **Yalnız macOS-da sınanıb.**

## Quraşdırma (Claude Code-un içində)
```
/plugin marketplace add codetor-sh/codetor-provider
/plugin install connect@codetor
```
Sonra Claude Code-dan çıx və yenidən gir. Hazırdır: `/connect`.

Lokal qovluqdan: `/plugin marketplace add /yol/codetor-provider`.

## İstifadə
- `/connect` — siyahı çıxır, provayderi və modeli seçirsən.
- Açar yoxdursa, Claude Code-un içində yaz: `/connect-key <açar>`. Plugin-in hook-u bu mətni modeldən əvvəl tutur, saxlayır və bloklayır: açar modelə getmir, jurnaldan silinir. Saxlananda barmaq izi göstərilir (başlanğıc, son 4 simvol, uzunluq) ki, düz yazdığını yoxlaya biləsən.
- `/connect gemini` — qısa yol. `/connect status`, `/connect off` — vəziyyət və geri qayıtmaq.

## Necə işləyir
- Claude Code `settings.json`-dakı `env`-i canlı oxuyur: ayar dəyişəndə söhbət eyni pəncərədə yeni provayderə keçir.
- DeepSeek, Anthropic və Kimi/GLM kimi Anthropic formatlı servislərə birbaşa qoşulur.
- **Gemini və OpenAI** Anthropic formatını bilmir: paketdəki kiçik çevirici (`bridge/codetor-bridge.mjs`, asılılıqsız) avtomatik işə düşür, yalnız `127.0.0.1`-də dinləyir.
- `settings.json`-a real açar yox, yerli token yazılır (çevirici istifadə olunanda). İlk dəyişiklikdən əvvəl yedək alınır, `/connect off` hər şeyi geri qaytarır.

## Məhdudiyyətlər
- **Keçiddən sonra bir neçə saniyə gözlə.** Claude Code ayarı dərhal yox, bir neçə saniyə sonra oxuyur: testdə keçiddən dərhal sonrakı mesaj hələ köhnə modelə getdi, 8 saniyə sonrakı isə yeni modelə. `/connect status` hansı modelin aktiv olduğunu göstərir.
- Başqa modellər Claude-dan zəif işləyə bilər (fayl redaktəsi, alət çağırışları).
- Çevirici kompüter yenidən başlayanda dayanır; növbəti Claude Code açılışında özü qalxır.
- Sınanıb: Anthropic, DeepSeek, Gemini (`gemini-flash-latest`), OpenAI (`gpt-5.4`). OpenRouter, Kimi, GLM açarsız sınanmayıb.
- Çılpaq `/connect` ilk açılışda plugin tərəfindən yazılan adi əmr faylı ilədir (`~/.claude/commands/connect.md`); ilk açılışda `/connect:connect` işlədə bilərsən.

## Testlər
```
node tests/connect.test.mjs   # CLI: açar anbarı, form, keçid, geri qaytarma, çevirici dövrü
node tests/bridge.test.mjs    # çevirici: mətn, axın, alət çağırışı, Gemini imzası, açar sızmaması
```
