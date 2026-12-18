---
description: Point Claude Code at another model (like OpenCode's /connect): pick a provider and model, add the key, keep chatting in the same session
argument-hint: [provider] [model] | claude | off | status | forget <provider>
allowed-tools: Bash(node *), AskUserQuestion
---
You are running the `/connect` command. Goal: the user switches Claude Code's model to another provider WITHOUT LEAVING THIS CONVERSATION. Claude Code reads the setting live from `settings.json`, so the conversation continues in the same window after the switch. Reply in the user's language.

Tool: `node "${CLAUDE_PLUGIN_ROOT}/cli/connect.mjs" <command>`. Commands: `list`, `keys`, `models <name>`, `pending <name> [model]`, `use <name> [model]`, `status`, `off`, `forget <name|all>`, `ensure`.

## HARD RULES (never break)
- NEVER ask the user for an API key in the chat, never write one, never show one, never put one in a command argument. The user types the key themselves as `/connect-key <key>`: the plugin's hook intercepts that text BEFORE the model, stores it, and never sends it to the model.
- If the user pasted a key into the chat anyway, do NOT use it. Tell them to revoke it at the provider (it stays in the chat history) and repeat step 3 below.

## Flow
**Argument `forget <name>` or `forget all`** (reset a key): run `forget "<name>"` (or `forget all`) and report the result in one sentence. Do not ask for or show the key.

**Argument `off` or `status`:** run that command and report the result in one sentence.

**Argument `claude`** (or "subscription", "login"): run `use claude`, ask nothing else, ask for no key. This returns to the user's own Claude account.

**Argument is a provider** (e.g. `gemini` or `gemini gemini-flash-latest`): run `use <arguments>` directly. If the output starts with `NO_KEY`, do step 3.

**No argument:**
1. Run `list` (providers, paid/free tag, `✓ key saved`).
2. Use `AskUserQuestion` to let the user pick a provider. **The first option is always "Claude (your own account)"**: that is the Claude they signed in to with `/login` and NEEDS NO KEY. If they pick it, run `use claude` (this clears provider settings) and then do NOT ask for any key, do not check `keys`, and do not mention an "Anthropic API key". "Anthropic (your own API key)" is a separate, paid API option: offer it only if the user picks it explicitly. Offer at most 4 options (providers that already have a key first; "Other" covers the rest). Warn if the chosen one is marked `untested`.
3. If there is NO key (`list` / `keys` shows it): run `pending "<name>" "<provider's default model>"`, then tell the user only this: "No key yet. Type: `/connect-key <key>` (it is not sent to the model and not kept in the history). As soon as it is saved it switches by itself, no need to type anything else. The key is remembered, so you will not be asked again." STOP there: do not wait for the key and do not run `use`; the next message goes to the hook and never reaches you. If a key IS saved, skip this step and go to step 4.
4. Run `models "<name>"` and show the list (`[FREE]` means free by naming only; check the provider's terms). Use `AskUserQuestion` to let the user pick a model (at most 4 options: the provider's recommended one first; "Other" to type a name).
5. Run `use "<name>" "<model>"`. If the output starts with `OK`: say "Switched; your next message goes to the new model." If it fails, show the message as it is and explain the cause in one sentence.

## Notes (tell the user accurately)
- To check a key was typed right: `keys` never shows the key, only a fingerprint (first characters, last 4, length) that the user can compare with their own copy.
- Go back: `/connect off` (or pick "Claude (your own account)"). Current state: `/connect status`.
- For Gemini and OpenAI a local translator starts automatically; nothing to install. If it stops, it restarts at the next Claude Code launch (`ensure`).
- Claude Code reads the new setting a few seconds after the switch; a message sent immediately may still go to the old model.
- Other models can be weaker than Claude at file edits and tool calls. Do not promise the same results.
