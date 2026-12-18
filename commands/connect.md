---
description: Claude Code-un modelini bağla (OpenCode-un /connect-i kimi): provayder və model seç, söhbətdən çıxmadan davam et
argument-hint: [provayder] [model]
allowed-tools: Bash(codetor-provider:*), AskUserQuestion
---
Sən `/connect` əmrini icra edirsən. Məqsəd: istifadəçi bu söhbətdən ÇIXMADAN Claude Code-un modelini başqa provayderə keçirsin. Claude Code `settings.json`-dakı ayarı canlı oxuyur, keçiddən sonra söhbət eyni pəncərədə davam edir.

## QADAĞA (pozma)
- Açarı (API key, token) istifadəçidən söhbətdə İSTƏMƏ, öz yazma, göstərmə. Açar yalnız istifadəçinin `! codetor-provider key "<ad>"` əmri ilə gizli sahədə yazılır.
- İstifadəçi açarı söhbətə yazıbsa, onu İSTİFADƏ ETMƏ: açarın söhbət tarixçəsində qaldığını və ləğv etməyin yaxşı olduğunu de.

## Axın
**Arqument varsa** (`$ARGUMENTS`, məs. `deepseek` və ya `deepseek deepseek-flash`): birbaşa `codetor-provider use $ARGUMENTS` işlət və nəticəni 1-2 cümlə ilə de. Cavab `AÇAR_YOXDUR` ilə başlayırsa, 3-cü addıma bax.

**Arqument yoxdursa:**
1. `codetor-provider keys` işlət: hansı provayderin açarının olduğunu göstərir. `codetor-provider list` pullu/pulsuz etiketlərini göstərir.
2. `AskUserQuestion` ilə provayderi seçdir (ən çoxu 4 variant: açarı olanlar əvvəldə; "Other" ilə öz ünvanı). Pulsuz/pullu etiketini yaz. "Yoxlanmayıb" statuslu provayderi seçsə, bunu xəbərdarlıq kimi de.
3. Seçilən provayderin açarı yoxdursa: istifadəçiyə yalnız bunu de: `! codetor-provider key "<ad>"` yaz (açar yazarkən görünmür), bitəndə "yazdım" de. GÖZLƏ, açarı sənə yazdırma.
4. `codetor-provider models "<ad>"` işlət, model siyahısını göstər (`[FREE]` olanlar pulsuz deməkdir: adlandırmaya əsaslanır, şərtləri provayderin sənədindən yoxla). `AskUserQuestion` ilə modeli seçdir (ən çoxu 4 variant: provayderin tövsiyə etdiyi əvvəldə; "Other" ilə adı özü yazsın).
5. `codetor-provider use "<ad>" "<model>"` işlət. Cavab `TAMAM` ilə başlayırsa: "Keçid oldu, növbəti mesaj yeni modelə gedir" de. Xəta varsa, mətnini olduğu kimi göstər və səbəbini 1 cümlə ilə izah et.

## Qeydlər (istifadəçiyə düzgün de)
- Geri qayıtmaq: `! codetor-provider off`. Cari vəziyyət: `codetor-provider status`.
- Başqa modellər Claude-dan zəif işləyə bilər (fayl redaktəsi, alət çağırışları). Hər modeldə eyni nəticə vəd etmə.
- Gemini və OpenAI üçün yerli çevirici (körpü) avtomatik işə düşür, istifadəçi heç nə qurmur. Körpü dayanıbsa (məs. kompüter yenidən başlayıb): `! codetor-provider ensure`.
- Açıq söhbətdə keçid Anthropic → DeepSeek və Anthropic → Gemini istiqamətlərində sınanıb; başqa istiqamətlər sınanmayıb.
