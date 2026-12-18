# GPT və Gemini ilə Claude Code (LiteLLM çeviricisi)

GPT və Gemini Anthropic formatında (`/v1/messages`) danışmır. Aralarına LiteLLM qoyulur: Claude Code ona Anthropic dilində yazır, o isə OpenAI/Gemini-yə çevirir.

**Sınanıb (2026-12-18, Mac, LiteLLM + real açarlar):** sadə sorğu və alət çağırışı (fayl yaratmaq + əmr işlətmək) həm `openai/gpt-5.4`, həm `gemini/gemini-flash-latest` ilə işlədi. Böyük layihələrdə keyfiyyət sınanmayıb.

## Quraşdırma
```sh
uv venv .venv && uv pip install --python .venv/bin/python 'litellm[proxy]'
```

`config.yaml`:
```yaml
model_list:
  - model_name: gpt-test
    litellm_params: {model: openai/gpt-5.4, api_key: os.environ/OPENAI_API_KEY}
  - model_name: gemini-test
    litellm_params: {model: gemini/gemini-flash-latest, api_key: os.environ/GEMINI_API_KEY}
litellm_settings: {drop_params: true, telemetry: false}
```

Açarlar yalnız mühit dəyişəni kimi verilir (fayla və git-ə yazılmır). LiteLLM master açarsız başlamır: təsadüfi birini yarat.
```sh
export LITELLM_MASTER_KEY="sk-$(openssl rand -hex 24)"
export OPENAI_API_KEY=...   GEMINI_API_KEY=...
.venv/bin/litellm --config config.yaml --host 127.0.0.1 --port 4000
```

Sonra `/connect`-də `use <ad> <model> --url http://127.0.0.1:4000` (açar = master açar). **Qeyd:** paketin öz çeviricisi artıq var (Gemini/OpenAI üçün avtomatik); LiteLLM yalnız alternativdir.

## Qeydlər
- Gemini model adları tez köhnəlir (`gemini-2.5-flash` yeni istifadəçilərə bağlandı). `-latest` alias-ı daha dayanıqlıdır.
- Claude Code tanımadığı modeli xəbərdarlıqla qəbul edir ("unrecognized_model") və 1M kontekst fərz edir; işləməyə mane olmur.
- Proksini yalnız 127.0.0.1-də işlət. Açıq şəbəkəyə çıxarsan master açarı güclü et.

## Alternativ: claude-code-router (Node)
İctimaiyyətdə geniş yayılmış üsul: `@musistudio/claude-code-router` (`ccr`), `~/.claude-code-router/config.json`-da provayder və model xəritəsi, `ccr start` + `ccr code`. Node ilə işləyir (Python/LiteLLM-dən yüngül), Codetor-un Linux mühitində Node artıq var. **Bizdə sınanmayıb**, Android-də (Alpine) işləməsi də yoxlanmayıb. Qeyd: bəzi bələdçilər açarı `config.json`-a yazmağı məsləhət görür, bundan çəkin: açarı mühit dəyişəni kimi ver.
