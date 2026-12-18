# connect — `/connect` for Claude Code

Like OpenCode's `/connect`: type `/connect` inside Claude Code, pick a provider and a model from a list, add your key, and keep chatting in the same session. Supports Anthropic, DeepSeek, Gemini and OpenAI (plus Kimi, GLM and OpenRouter, untested).

Meant for Windows, macOS and Linux (only Node 18+ is needed, which ships with Claude Code). **Only tested on macOS so far.**

## Install (inside Claude Code)
```
/plugin marketplace add codetor-sh/codetor-provider
/plugin install connect@codetor
```
Then quit Claude Code and start it again. Done: `/connect`.

From a local folder: `/plugin marketplace add /path/to/codetor-provider`.

To update, run in a terminal (outside Claude Code), then restart Claude Code:
```
claude plugin marketplace update codetor
claude plugin update connect@codetor
```

## Usage
- `/connect` shows the list; pick a provider and a model.
- If there is no key yet, type this inside Claude Code: `/connect-key <key>`. The plugin's hook intercepts the text before the model, stores it and blocks the prompt: the key never reaches the model and is scrubbed from the local logs. A fingerprint is shown after saving (first characters, last 4, length) so you can check you typed it right. If the key was waiting for a `/connect` choice, the switch happens right away.
- `/connect gemini` is a shortcut. `/connect claude` returns to your own Claude account (no key needed). `/connect status` shows the current state, `/connect off` goes back, `/connect forget <provider>` (or `forget all`) deletes a saved key.

## How it works
- Claude Code reads `env` from `settings.json` live, so when the setting changes the conversation moves to the new provider in the same window.
- Providers that speak Anthropic's format (DeepSeek, Anthropic, Kimi/GLM) are used directly.
- **Gemini and OpenAI** do not speak Anthropic's format: a small translator in the package (`bridge/codetor-bridge.mjs`, zero dependencies) starts automatically and listens on `127.0.0.1` only.
- `settings.json` never gets the real key when the translator is used, only a random local token. A backup is taken before the first change, and `/connect off` restores everything.

## Limitations
- **Wait a few seconds after a switch.** Claude Code picks up the setting after a few seconds, not instantly: in testing, a message sent right after the switch still went to the old model, one sent 8 seconds later went to the new one. `/connect status` shows which model is active.
- Other models can be weaker than Claude at file edits and tool calls.
- The translator stops when the computer restarts; it comes back at the next Claude Code launch.
- Tested: Anthropic, DeepSeek, Gemini (`gemini-flash-latest`), OpenAI (`gpt-5.4`). OpenRouter, Kimi and GLM are untested.
- A bare `/connect` works through an ordinary command file the plugin writes on first launch (`~/.claude/commands/connect.md`); on the very first launch you can use `/connect:connect`.

## Tests
```
node tests/connect.test.mjs   # CLI: key store, switching, restore, key hook, log scrubbing, translator lifecycle
node tests/bridge.test.mjs    # translator: text, streaming, tool calls, Gemini signature, no key leaks
```
