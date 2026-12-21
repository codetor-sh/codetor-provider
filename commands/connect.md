---
description: Point Claude Code at another model (like OpenCode's /connect): pick a provider and model, add the key, keep chatting in the same session
argument-hint: [provider|text] [model] | free | claude | off | status | usage | fav | next | update | uninstall | fallback on|off | forget <provider>
allowed-tools: Bash(node *), AskUserQuestion
---
You are running the `/connect` command. Goal: the user switches Claude Code's model to another provider WITHOUT LEAVING THIS CONVERSATION. Claude Code talks to one local router and the router sends each request to the chosen provider, so a switch changes nothing on Claude Code's side: the same conversation continues, with no forked copy. Reply in the user's language.

Tool: `node "${CLAUDE_PLUGIN_ROOT}/cli/connect.mjs" <command>`. Commands: `list [free|all]`, `search <text>`, `recent`, `refresh`, `keys`, `models <name> [text] [--all]`, `pending <name> [model]`, `use <name> [model]`, `status`, `usage`, `fav`, `next`, `login chatgpt`, `off`, `fallback [on|off]`, `repair`, `forget <name|all>`, `ensure`.

## HARD RULES (never break)
- NEVER ask the user for an API key in the chat, never write one, never show one, never put one in a command argument. The user types the key themselves as `/connect-key <key>`: the plugin's hook intercepts that text BEFORE the model, stores it, and never sends it to the model.
- If the user pasted a key into the chat anyway, do NOT use it. Tell them to revoke it at the provider (it stays in the chat history) and repeat step 3 below.

## Flow
**Argument `forget <name>` or `forget all`** (reset a key): run `forget "<name>"` (or `forget all`) and report the result in one sentence. Do not ask for or show the key.

**Argument `off` or `status`:** run that command and report the result in one sentence. `off` removes every change the plugin made (plain Claude Code again); to only go back to the own Claude account and keep switching quick, use `claude`.

**Argument `usage`, `fav` or `next`:** run that command and show its output. `usage` lists requests, tokens and estimated cost per model; `fav` marks (or unmarks) the model in use as a favourite; `next` switches to the next favourite, with the own Claude account as the last stop.

**Output starts with `NOT_SIGNED_IN`:** run `login chatgpt` with a 330-second timeout (it opens the user's browser; tell them to finish there), then repeat the `use` command.

**Argument `update`:** run `update-check`. If the output starts with `UPDATE`, tell the user to run the command line it names in a terminal and then restart Claude Code (do not run it yourself). If it says `Up to date`, say so in one sentence.

**Argument `uninstall`:** run `cleanup` and show the terminal line it prints.

**Argument `fallback on` / `fallback off` / `fallback`:** run it and report the result in one sentence. When it is on and the own Claude plan limit is reached, requests continue on the stored Anthropic API key in the same conversation; that usage is billed to the key.

**Argument `free`** ("free", "pulsuz", "бесплатно"): run `list free` and show ONLY those free-tier providers (page them like step 2). Say honestly that "free" comes from the provider's own free tier or free models, that limits change, and that free models are often weaker at tool calls. Then continue with steps 3-5 for the chosen one.

**Argument `claude`** (or "subscription", "login"): run `use claude`, ask nothing else, ask for no key. This returns to the user's own Claude account in the same conversation.

**Argument is a provider** (e.g. `gemini` or `gemini gemini-flash-latest`): do NOT ask which model unless the user gave none AND a key is already saved; just run `use <arguments>`. If the output starts with `NO_KEY`, run `pending "<name>" "<model if the user gave one, else empty>"` (an empty model means the provider's default) and tell the user only: "No key yet. Paste your key as your NEXT message, just the key (or type `/connect-key <key>`). It is not sent to the model; as soon as it is saved it switches by itself." Then STOP (the next message goes to the hook).

**Argument is free text that is not an exact provider** (e.g. `groq`, `qwen`): run `search "<text>"` and let the user pick one of the matches with `AskUserQuestion` (up to 4; "Other" to type another name), then continue with step 3.

**No argument:**
1. Run `recent` and `list`. `list` shows "Popular" providers and a count of the others (the full catalogue of ~300 providers comes from models.dev, the same source OpenCode uses; `list all` prints every one, `search <text>` finds one).
2. Let the user pick a provider with `AskUserQuestion`, which shows AT MOST 4 options, so page the Popular list (every popular provider must be reachable; never hide any):
   - Page 1: "Claude (your own account)" (always first: the Claude they signed in to with `/login`, NEEDS NO KEY), then the most recent model from `recent` if there is one (picking it means `use "<provider>" "<model>"` and you are done), then the first popular providers, then "More providers…" as the last option.
   - Next pages: the next popular providers plus "More providers…" while any are left. When the Popular list is exhausted, tell the user they can type any other provider's name (or part of it) via "Other"; use `search` for it.
   - Put each option's tag in its description: `paid`, `free models: N` / `free tier`, `✓ key saved`, `untested`.
   - If they pick "Claude (your own account)": run `use claude` and then do NOT ask for any key, do not check `keys`, do not mention an "Anthropic API key". "Anthropic (your own API key)" is a separate, paid API option listed like any other provider.
   - Warn if the chosen provider is `untested`.
3. Model: run `models "<name>"` (it works WITHOUT a key; it shows the model list from the catalogue, free models first with `[FREE]`, deprecated models and models without tool calling hidden). Use `AskUserQuestion` to let the user pick a model (at most 4 options: the RECOMMENDED model first, then free ones; "Other" to type a name or part of one, and in that case run `models "<name>" "<text>"` to narrow it). `[FREE]` means priced at zero in the catalogue; limits and terms are the provider's.
4. If there is NO key (`list` shows no `✓ key`; a key from an environment variable also counts): run `pending "<name>" "<chosen model>"`, then tell the user only this: "No key yet. Paste your key as your NEXT message, just the key and nothing else (or type `/connect-key <key>`). It is intercepted before the model, not sent to it and not kept in the history. As soon as it is saved it switches by itself, no need to type anything else. The key is remembered, so you will not be asked again." STOP there: do not wait for the key and do not run `use`; the next message goes to the hook and never reaches you. If a key IS saved, go on to step 5.
5. Run `use "<name>" "<model>"`. If the output starts with `OK`: say "Switched; your next message goes to the new model." If it fails, show the message as it is and explain the cause in one sentence.

## Notes (tell the user accurately)
- A key pasted at any other time (no pending switch) is NOT intercepted and stays in the chat history: tell the user to revoke it and start again with `/connect`.
- To check a key was typed right: `keys` never shows the key, only a fingerprint (first characters, last 4, length) that the user can compare with their own copy.
- Go back to the own Claude account: `/connect claude` (or pick "Claude (your own account)"). Remove every change: `/connect off`. Current state: `/connect status`.
- "Free" models still need a key: the provider gives a free key after sign-up (no payment), and that key is what gets pasted.
- With "Anthropic (your own API key)" the Claude model is the one picked with `/model`.
- The local router starts automatically; nothing to install. If it stops, the next message restarts it (`ensure`).
- The very first switch needs a few seconds before Claude Code uses the router; later switches are instant.
- While another provider is in use, a yellow line above the prompt shows its model and name; Claude Code's own status line keeps the Claude model name. `/connect status` shows the same in text.
- Thinking level: `/effort` also applies to other models that support it; the closest level the model accepts is sent.
- Ollama and LM Studio on this computer need no key and are offered while they are running.
- Costs in `usage` are estimates from list prices; the provider's bill is what counts.
- Other models can be weaker than Claude at file edits and tool calls. Do not promise the same results.
