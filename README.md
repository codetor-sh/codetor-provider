# connect — `/connect` for Claude Code

Use GPT, Gemini, DeepSeek, your own Anthropic API key and 300+ other providers inside Claude Code — and switch between them **in the same conversation**. Going back to your own Claude account is one command.

Made for **macOS, Windows and Linux**; tested on macOS so far. Needs Node.js 18 or newer (`node --version`).

## What it does

Claude Code stays exactly as it is: same window, same tools, same conversation. Only the model that answers changes. This is useful when:

- your Claude plan limit is reached and you want to keep working on another model;
- a simple job can go to a cheaper or free model;
- you want to see how different models handle the same task.

## Install (one command)

Run this in a terminal:

```bash
claude plugin marketplace add https://github.com/codetor-sh/codetor-provider.git && claude plugin install connect@codetor
```

(On old Windows PowerShell 5, run the two commands one after the other instead of joining them with `&&`.)

Then start Claude Code again. A short note confirms the plugin is ready.

Prefer to stay inside Claude Code? Type these two lines instead, then restart it:

```
/plugin marketplace add https://github.com/codetor-sh/codetor-provider.git
/plugin install connect@codetor
```

## Use

1. Type `/connect`.
2. Pick a provider (arrow keys, or type to search).
3. First time only: paste that provider's API key into the key field. It is stored on your computer and never enters the chat.
4. Pick a model: the newest are on top, type to search (for example `astra`), or open the next page with "more models". Your next message goes to it — same conversation, same history.

| You want to | Type |
|---|---|
| Open the picker | `/connect` |
| Go back to your own Claude account | `/connect claude` |
| See where requests go now | `/connect status` |
| Keep the model in use as a favourite (type it again to remove it) | `/connect fav` |
| Switch to the next favourite; your own Claude account is the last stop | `/connect next` |
| See requests, tokens and estimated cost | `/connect usage` |
| Remove every change the plugin made | `/connect off` |
| Keep working on your API key when your Claude plan limit is reached | `/connect fallback on` |
| Delete a stored key | `/connect forget <provider>` |
| Update the plugin | `/connect update` |
| Remove the plugin | `/connect uninstall` |

Favourites and recently used models appear at the top of the picker, so switching back is two key presses.

### Change or delete an API key

1. Type `/connect` and pick the provider.
2. Below the model list, choose **Change API key**, paste the new key into the key field and press Enter. It replaces the old one, also for the conversation you are in.
3. Or choose **Delete API key** and press Enter again to confirm. If that provider was in use, Claude Code goes back to your own Claude account and the conversation stays.

The same by command: `/connect forget openai` deletes the key; `/connect` then asks for a new one. `/connect forget all` deletes every key.

- Paste a key only into the key field, never into the chat as a normal message.
- This deletes the key from your computer only. To stop the old key from working at all, also delete it on the provider's website (OpenAI: <https://platform.openai.com/api-keys>).
- If a provider still shows `✓ key` after deleting, the key comes from your shell (for example `OPENAI_API_KEY`). Remove it there.

### Models on your own computer

Start [Ollama](https://ollama.com) or [LM Studio](https://lmstudio.ai) (its local server) and open `/connect`: it is listed while it is running, with the models you installed. No key, no cost, and your conversation stays on your computer.

Claude Code sends long instructions, so the model needs a large context. For Ollama set `OLLAMA_CONTEXT_LENGTH=64000` and restart it; the plugin warns you when Ollama loaded a model with less than 32000. Small models are often too weak for coding.

### Thinking level

Claude Code's own `/effort` also works for other models. The plugin sends the level you chose, or the closest lower one the model accepts. Models without levels are left alone, and so are providers that speak Claude's own format, such as DeepSeek.

### Cost and limits

`/connect usage` shows requests, tokens and the estimated cost per model for the last 31 days. The yellow line shows what the provider in use has cost today. The numbers come from list prices, so the provider's own bill is what counts. When Claude reports how much of your plan is used, `/connect usage` shows that too.

## What stays and what changes

| Stays the same | Changes |
|---|---|
| The conversation and its history | The model that answers |
| File, terminal and search tools | The quality of the answers: other models can be weaker at coding |
| Your skills and subagents | Who receives the conversation (see Privacy) |
| Your Claude sign-in | Who bills the usage: the provider whose key you use |

Subagents also run on the model you picked, even if their file names a Claude model.

## How it works

1. The plugin starts a small router on your own computer.
2. Claude Code sends its requests to that router.
3. The router passes each request to the provider you picked. For GPT, Gemini and similar services it also translates the request and the answer between the two formats.

## Tested providers

| Provider | State |
|---|---|
| Claude (your own account) | tested |
| Anthropic (your own API key) | tested |
| OpenAI (GPT, Codex) | tested |
| Gemini (Google) | tested |
| DeepSeek | tested |
| Ollama, LM Studio (on your computer) | tested with a simulated server only |
| Kimi, OpenRouter, Groq, Cerebras, Mistral, NVIDIA, Z.ai and the rest of the catalogue | listed, not tested yet |

Skills and subagents were tested with GPT, Gemini and DeepSeek. Some models cannot call tools and do not work in Claude Code; they are hidden from the list.

## Good to know

- **Same conversation, no copies.** Claude Code always talks to one small local router; the router sends each request to the provider you picked. Switching does not touch Claude Code's sign-in, so the conversation is never forked.
- **Your Claude account keeps working.** With "Claude (your own account)" requests pass through unchanged, on your `/login`.
- **No Claude account?** The other providers work without one: you only need that provider's key. A Claude sign-in is needed only for Claude itself.
- **Your own settings stay yours.** The plugin clears only values it wrote; an `ANTHROPIC_API_KEY` in your shell keeps working after `/connect off` or after removal.
- **Plan limit reached?** `/connect fallback on` continues on your stored Anthropic API key in the same conversation (billed to that key). It is off unless you turn it on.
- **"Free" models still need a key.** The provider gives you a free key after sign-up; paste that one.
- **Codex and the newest GPT models work.** The router picks the OpenAI endpoint each model needs.
- **Anthropic with your own API key:** the Claude model is the one you pick with `/model`.
- **You always see what answers.** While another provider is in use, a yellow line above the prompt shows the model and the provider. Claude Code's own status line keeps its Claude model name.

## Install, update, remove — all commands

Run these in a terminal (not inside Claude Code). Restart Claude Code after each one.

| What | Command |
|---|---|
| **Install** | `claude plugin marketplace add https://github.com/codetor-sh/codetor-provider.git && claude plugin install connect@codetor` |
| **Update** | `claude plugin marketplace update codetor && claude plugin update connect@codetor` |
| **Turn off for a while** | `claude plugin disable connect@codetor` (back on: `claude plugin enable connect@codetor`) |
| **Remove** | `claude plugin uninstall connect@codetor && claude plugin marketplace remove codetor` |

**Updates:** the plugin looks for a new version every 5 minutes, also in windows that are just open. When there is one, a notice pops up in each of them, a yellow note appears above the prompt and once at start-up. Type `/connect update` inside Claude Code (or run the Update command above), then restart.

**Removing it:** the easiest way is to type `/connect uninstall` inside Claude Code: it puts Claude Code back to its plain setup, then removes the plugin. The terminal command works too: within about 15 seconds Claude Code is back to its plain setup, as if the plugin had never been there. To delete your stored keys too, type `/connect forget all` before removing.

## Trouble?

| What you see | What to do |
|---|---|
| `/connect` is not found | Restart Claude Code once after installing. |
| "Node.js is not installed on this computer" | The plugin shows the install command for your system. Run it, restart Claude Code, type `/connect`. Windows: `winget install OpenJS.NodeJS.LTS` · macOS: `brew install node` · Linux: `sudo apt install nodejs`. |
| "Check failed: HTTP 401" | The key was rejected. Type `/connect`, pick the provider and paste a valid key (**Change API key** below the models). |
| "Check failed: HTTP 402 / 429" | That API account has no credit or hit its limit. Pick another model or provider. |
| `tool_use.id: String should match pattern` in an old conversation | Run `/connect off`, close that conversation and reopen it with `claude --resume`. |
| "Check failed" when picking a model | The model or key was refused, or the model cannot use tools. Nothing was changed; pick another model or check the key. |
| "Credit balance too low" | Requests are going to an API key without credit. Type `/connect claude` to go back to your own account. |
| "Signed in, but requests still use ANTHROPIC_API_KEY" | Type `/connect claude`, then restart Claude Code. If it stays, remove `ANTHROPIC_API_KEY` from `env` in `~/.claude/settings.json` and from your shell profile. |
| "Started as API key … Copy to … and continue" | Claude Code asks this once when a conversation that began on an API key is opened with your account. Choose "Copy to … and continue". |
| Claude Code cannot connect after the plugin was removed | Rare: it was removed while its router was not running (for example right after a restart of the computer). Delete the `ANTHROPIC_BASE_URL` line from `env` in `~/.claude/settings.json`. |
| Anything else | `/connect off` always returns Claude Code to its plain setup. |

## Privacy

- **The provider you pick receives your conversation**, including the files the model reads. Keep this in mind with confidential projects.
- Keys are stored only on your computer, in the `connect` folder of the Claude Code config folder. The files are not encrypted, but only your user account can read them.
- Keys are never written to the chat, the logs or `settings.json`.
- The usage counter stores only numbers (requests, tokens, cost), on your computer. It never stores text from your conversation.
- The router listens on `127.0.0.1` only, so other computers cannot use it.
- Besides the provider, the plugin contacts only [models.dev](https://models.dev) (the model list) and GitHub (to check for a new version). No conversation or key is sent there.

## For developers

```bash
node tests/connect.test.mjs    # CLI: keys, switching, router lifecycle, repair
node tests/bridge.test.mjs     # router and translator: formats, streaming, tool calls
node tests/features.test.mjs   # local models, thinking level, favourites, usage, ChatGPT sign-in
claude plugin test .           # the in-terminal dialog
```
