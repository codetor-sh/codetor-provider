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

## Usage (Simple for everyone)
1. Type `/connect` inside Claude Code.
2. A clean window opens in your terminal:
   - Use **Arrow keys** to move up and down, **Type** to search any provider or model, and press **Enter** to select.
   - **To use your own Claude account (/login):** Select **"Claude (your own account, no key needed)"** at the very top of the list. It switches back instantly with zero prompts or key warnings.
   - **To use another LLM (Gemini, DeepSeek, OpenAI, etc.):** Select the provider. If it is your first time, a secure prompt appears asking for your API key. Type or paste your key there (it stays on your computer and never goes into the chat or chat history). Then select your model.
3. Keep chatting in the same session!

### How to go back or switch
- **Back to your Claude account:** Type `/connect` and pick **Claude** at the top, or run `/connect claude` (or `/connect off`).
- **Check current model:** `/connect status`.
- **Remove a saved key:** `/connect forget <provider>` (for example, `/connect forget Gemini`).
- **List models/providers:** `/connect list`.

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

## Troubleshooting (Common Questions)
- **Q: How do I know if Node.js is installed?**  
  A: Claude Code already runs on Node.js 18+, so `/connect` works out of the box. If Node is missing for any reason, the plugin tells you the exact install command for your system.
- **Q: What if I pasted a wrong API key?**  
  A: The plugin tests the key instantly. If it is rejected, it won't save it and will ask you to paste a valid one. You can also delete any saved key at any time with `/connect forget <provider>`.
- **Q: Does my API key go to the chat or server logs?**  
  A: Never. The key stays locally on your computer (`keys.json` with secure `0600` permissions) and is sent directly to the provider's API endpoint. It never appears in your chat messages or prompt history.
- **Q: How do I check which model is running right now?**  
  A: Type `/connect status`.
