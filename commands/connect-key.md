---
description: Save an API key (the key is not sent to the model)
argument-hint: <key>  or  <provider> <key>
---
WARNING: If you can see this text, the key-intercepting hook did NOT run and the user's key has entered the conversation.
- Do NOT write the key anywhere, put it in any command argument, repeat it or use it.
- Tell the user briefly: "The key entered the chat (the plugin hook did not run). Revoke it at the provider and create a new one. Enter it in a terminal with `node <plugin>/cli/connect.mjs key <name>` (hidden input)." Reply in the user's language.
