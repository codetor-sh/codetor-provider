# GPT and Gemini with Claude Code (LiteLLM translator)

GPT and Gemini do not speak Anthropic's format (`/v1/messages`). LiteLLM sits in between: Claude Code talks to it in Anthropic's language and it translates to OpenAI/Gemini.

**Tested (2026-12-18, Mac, LiteLLM + real keys):** a simple prompt and a tool-call task (create a file + run a command) worked with both `openai/gpt-5.4` and `gemini/gemini-flash-latest`. Quality on large projects is untested.

**Note:** this package already ships its own translator (`bridge/codetor-bridge.mjs`), used automatically for Gemini and OpenAI. LiteLLM is only an alternative.

## Setup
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

Pass keys only as environment variables (never write them to a file or to git). LiteLLM will not start without a master key: generate a random one.
```sh
export LITELLM_MASTER_KEY="sk-$(openssl rand -hex 24)"
export OPENAI_API_KEY=...   GEMINI_API_KEY=...
.venv/bin/litellm --config config.yaml --host 127.0.0.1 --port 4000
```

Then in `/connect` use `use <name> <model> --url http://127.0.0.1:4000` (key = the master key).

## Notes
- Gemini model names go stale fast (`gemini-2.5-flash` was closed to new users). The `-latest` alias is more stable.
- Claude Code accepts an unknown model with a warning ("unrecognized_model") and assumes a 1M context; this does not stop it from working.
- Run the proxy on 127.0.0.1 only. If you expose it to a network, use a strong master key.

## Alternative: claude-code-router (Node)
A widely used approach: `@musistudio/claude-code-router` (`ccr`), with a provider and model map in `~/.claude-code-router/config.json`, then `ccr start` + `ccr code`. It runs on Node (lighter than Python/LiteLLM). **Not tested here**, and not checked on Android (Alpine). Some guides tell you to put the key into `config.json`; avoid that and pass the key as an environment variable.
