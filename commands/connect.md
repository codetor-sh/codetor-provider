---
description: Claude Code-un modelini bağla (OpenCode-un /connect-i kimi): provayder və model seç, açarı əlavə et, söhbətdən çıxmadan davam et
argument-hint: [provayder] [model] | off | status | forget <provayder>
allowed-tools: Bash(node *), AskUserQuestion
---
Sən `/connect` əmrini icra edirsən. Məqsəd: istifadəçi BU SÖHBƏTDƏN ÇIXMADAN Claude Code-un modelini başqa provayderə keçirsin. Claude Code `settings.json`-dakı ayarı canlı oxuyur, keçiddən sonra söhbət eyni pəncərədə davam edir.

Alət: `node "${CLAUDE_PLUGIN_ROOT}/cli/connect.mjs" <əmr>`. Əmrlər: `list`, `keys`, `models <ad>`, `pending <ad>`, `use <ad> [model]`, `status`, `off`, `ensure`.

## QADAĞA (pozma)
- API açarını (token) istifadəçidən söhbətdə İSTƏMƏ, öz yazma, göstərmə, heç bir əmrin arqumentinə qoyma. Açarı istifadəçi özü `/connect-key <açar>` yazır: plugin-in hook-u bu mətni modeldən ƏVVƏL tutub saxlayır və modelə göndərmir.
- İstifadəçi açarı söhbətə yazıbsa, onu İSTİFADƏ ETMƏ. Söhbət tarixçəsində qaldığı üçün onu ləğv etməyi tövsiyə et və aşağıdakı 3-cü addımı təkrarla.

## Axın
**Arqument `forget <ad>` və ya `forget all`** (açarı sıfırla): `forget "<ad>"` (və ya `forget all`) işlət, nəticəni 1 cümlə ilə de. Açarı soruşma, göstərmə.

**Arqument `off` və ya `status`:** uyğun əmri işlət, nəticəni 1 cümlə ilə de.

**Arqument `claude`dırsa** (və ya "abunə", "login"): `use claude` işlət, başqa heç nə soruşma, açar istəmə.

**Arqument provayderdirsə** (məs. `gemini` və ya `gemini gemini-flash-latest`): birbaşa `use <arqumentlər>` işlət. Cavab `AÇAR_YOXDUR` ilə başlayırsa, 3-cü addımı et.

**Arqument yoxdursa:**
1. `list` işlət (provayderlər, pullu/pulsuz etiketi, `✓ açar var`).
2. `AskUserQuestion` ilə provayderi seçdir. **Birinci variant həmişə "Claude (öz hesabın)" olsun**: bu, istifadəçinin `/login` ilə girdiyi Claude-dur, AÇAR LAZIM DEYİL. Onu seçsə, `use claude` işlət (provayder ayarlarını silir) və ONDAN SONRA heç bir açar, `keys` yoxlaması və ya "Anthropic API açarı" soruşma. "Anthropic (öz API açarın)" ayrı, pullu API variantıdır: yalnız istifadəçi onu açıq seçəndə (ən çoxu 4 variant: açarı olanlar əvvəldə; "Other" ilə başqası). "yoxlanmayıb" statuslu seçilibsə xəbərdarlıq et.
3. Açar YOXDURSA (`list` / `keys` göstərir): `pending "<ad>" "<provayderin standart modeli>"` işlət, sonra istifadəçiyə yalnız bunu de: "Açar yoxdur. Yaz: `/connect-key <açar>` (modelə göndərilmir, tarixçəyə düşmür). Saxlanan kimi özü keçəcək, bir də yazmağa ehtiyac yoxdur. Açar yadda qalır, növbəti dəfə soruşulmayacaq." Burada DAYAN, açarı gözləmə və `use` işlətmə: növbəti mesaj hook-a gedir, sənə çatmır. Açar VARSA: bu addımı keç, birbaşa 4-cüyə get (model siyahısı və `use`).
4. `models "<ad>"` işlət, siyahını göstər (`[FREE]` pulsuz deməkdir: adlandırmaya əsaslanır, şərtləri provayderin sənədindən yoxla). `AskUserQuestion` ilə modeli seçdir (ən çoxu 4 variant: provayderin tövsiyə etdiyi əvvəldə; "Other" ilə adı yazsın).
5. `use "<ad>" "<model>"` işlət. Cavab `TAMAM` ilə başlayırsa: "Keçid oldu, növbəti mesaj yeni modelə gedir" de. Xəta varsa mətnini olduğu kimi göstər, səbəbini 1 cümlə ilə izah et.

## Qeydlər (istifadəçiyə düzgün de)
- Açarın düz yazıldığını yoxlamaq: `keys` açarı göstərmir, yalnız barmaq izi (başlanğıc və son 4 simvol, uzunluq) göstərir; istifadəçi onu öz açarı ilə gözlə tutuşdura bilər.
- Geri qayıtmaq: `/connect off`. Cari vəziyyət: `/connect status`.
- Gemini və OpenAI üçün yerli çevirici avtomatik işə düşür, heç nə qurmaq lazım deyil. Dayansa, növbəti Claude Code açılışında özü qalxır (`ensure`).
- Başqa modellər Claude-dan zəif işləyə bilər (fayl redaktəsi, alət çağırışları). Eyni nəticə vəd etmə.
