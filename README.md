# connect — `/connect` for Claude Code

Like OpenCode's `/connect`: type `/connect` inside Claude Code, pick a provider and a model from a list, add your key, and keep chatting in the same session. The provider and model list comes from the open [models.dev](https://models.dev) catalogue (the same source OpenCode uses): about 300 providers and 10,000 models, with prices, tool-calling support and free models. Hand-tested so far: Anthropic, DeepSeek, Gemini and OpenAI; everything else is marked `untested`.

Works on Windows, macOS and Linux. Tested end to end on macOS and Linux (Ubuntu 22.04); **not yet tested on Windows**.

## Install
One line, in any terminal (Windows, macOS, Linux), then restart Claude Code:
```
claude plugin install connect --marketplace codetor-sh/codetor-provider
```
Inside Claude Code the same is `/plugin install connect --marketplace codetor-sh/codetor-provider`. Needs Node.js 18+ on the PATH; if it is missing, `/connect` says how to install it.

Update: `claude plugin marketplace update codetor && claude plugin update connect@codetor`, then restart Claude Code.

## Usage
- `/connect` opens a dialog **inside the terminal**, like OpenCode's: a search field, Popular and Other providers, then an `API key` field (only when no key is saved yet), then the model list with `Free` marks and context sizes. Arrows move, Enter selects, Esc closes. The key typed into the dialog goes to the plugin only: it is never sent to the model and never written to the chat or its logs. As in OpenCode, the key is visible while you type it.
- The dialog needs a Claude Code build with plugin modules (tested on 2.1.345). On older builds `/connect` falls back to a chat flow: Claude shows the list and you type the key as `/connect-key <key>`.
- Chat fallback: type `/connect-key <key>`. The plugin's hook intercepts the text before the model, stores it and blocks the prompt: the key never reaches the model and is scrubbed from the local logs. A fingerprint is shown after saving (first characters, last 4, length) so you can check you typed it right. If the key was waiting for a `/connect` choice, the switch happens right away.
- Popular providers come first, the rest are one search away: `/connect groq`, `/connect qwen`. Models are listed with free ones first (`[FREE]` = priced at zero in the catalogue), deprecated models and models without tool calling are hidden, and the last models you used are remembered.
- A provider also counts as connected if its usual environment variable is set (for example `GROQ_API_KEY`), like in OpenCode.
- `/connect gemini` is a shortcut. `/connect claude` returns to your own Claude account (no key needed). `/connect status` shows the current state, `/connect off` goes back, `/connect forget <provider>` (or `forget all`) deletes a saved key.

## How it works
- The catalogue is downloaded from `https://models.dev/api.json` and cached for an hour in `~/.claude/connect/models.json`. If the download fails, the cached copy (or just the hand-tested list) is used.
- Providers with an OpenAI-style API go through the local translator; providers needing special sign-in (GitHub Copilot, AWS Bedrock, Azure, Google Vertex) and ChatGPT/Codex-style subscription logins are not supported.
- Claude Code reads `env` from `settings.json` live, so when the setting changes the conversation moves to the new provider in the same window.
- Providers that speak Anthropic's format (DeepSeek, Anthropic, Kimi/GLM) are used directly.
- **Gemini and OpenAI** do not speak Anthropic's format: a small translator in the package (`bridge/codetor-bridge.mjs`, zero dependencies) starts automatically and listens on `127.0.0.1` only.
- `settings.json` never gets the real key when the translator is used, only a random local token. A backup is taken before the first change, and `/connect off` restores everything.

## What `127.0.0.1` is
Providers that speak Anthropic's format (DeepSeek, Kimi, GLM, Anthropic) are called directly. For the others (Gemini, OpenAI, Groq…) a small translator runs on your own computer at `http://127.0.0.1:<port>`; nothing is installed and nothing listens on the network. If it ever stops, it is started again by your next message. Behind a corporate proxy (`HTTPS_PROXY`), provider calls go through the proxy and `NO_PROXY` is set so this local address does not.

## Limitations
- A switch takes about 4 seconds: an open Claude Code window needs up to 3 seconds to pick up new settings, so the dialog waits before it says it is done.
- Other models can be weaker than Claude at file edits and tool calls.
- The translator stops when the computer restarts; it comes back at the next Claude Code launch.
- Tested: Anthropic, DeepSeek, Gemini (`gemini-flash-latest`), OpenAI (`gpt-5.4`). Every other catalogue provider is untested; free models are often weaker at tool calls.
- A bare `/connect` works through an ordinary command file the plugin writes on first launch (`~/.claude/commands/connect.md`); on the very first launch you can use `/connect:connect`.

## Tests
- `claude plugin test .` runs the dialog tests (search, key field, model list, switch; the key reaches only the CLI's standard input).
```
node tests/connect.test.mjs   # CLI: key store, switching, restore, key hook, log scrubbing, translator lifecycle
node tests/bridge.test.mjs    # translator: text, streaming, tool calls, Gemini signature, no key leaks
```
