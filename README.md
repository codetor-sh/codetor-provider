# connect — `/connect` for Claude Code

Bring OpenCode's `/connect` to Claude Code: pick any provider and model from a live catalogue, add your API key securely inside a clean terminal window, and keep chatting in the same session without restarting or losing context.

Works on **Windows, macOS, and Linux** (requires Node.js 18+, which ships with Claude Code).

---

## 🚀 Quick Install (One Command)

Run this once in any terminal, then restart Claude Code:
```bash
claude plugin install connect --marketplace codetor-sh/codetor-provider
```

*(Inside Claude Code, you can also run: `/plugin install connect --marketplace codetor-sh/codetor-provider`)*

---

## 🔄 How to Update

When a new version is released, update it instantly with this command (then restart Claude Code):
```bash
claude plugin marketplace update codetor && claude plugin update connect@codetor
```

---

## 💡 How to Use

1. **Open the dialog:** Type `/connect` inside Claude Code.
2. **Select your provider:** A clean interactive window opens in your terminal:
   - Use **Arrow keys** to move up/down.
   - **Type** to instantly search among 300+ providers and 10,000+ models from the live [models.dev](https://models.dev) catalogue.
   - Press **Enter** to pick.
3. **Switch to your own Claude account (/login):** Select **"Claude (your own account, no key needed)"** at the very top of the list. It switches back instantly with zero prompts.
4. **Use another LLM (Gemini, DeepSeek, OpenAI, etc.):** 
   - Select the provider.
   - If it is your first time, a secure prompt asks for your API key. Type or paste your key (it stays locally on your computer in `keys.json` with secure `0600` permissions and **never** enters chat history or prompts).
   - Select your model (Free models are marked with `[FREE]`, and recommended models appear first).
5. **Keep chatting:** The conversation continues seamlessly in the same window!

---

## 🎛️ Handy Commands & Shortcuts

- **Switch back to Claude:** `/connect claude` (or `/connect off`)
- **Check current model & provider:** `/connect status`
- **Remove a saved API key:** `/connect forget <provider>` (e.g., `/connect forget Gemini`)
- **List available providers/models:** `/connect list`

---

## 🔌 How it Works under the Hood

- **Direct Endpoints:** Providers using Anthropic's native format (DeepSeek, Kimi, GLM, Anthropic) are called directly.
- **Local Translator:** For OpenAI-compatible and Gemini endpoints, a zero-dependency lightweight translator runs locally on your machine at `http://127.0.0.1:<port>`. Nothing is installed globally, and no traffic leaves your machine except to the chosen provider's official API.
- **Self-Healing:** If the local bridge process ever stops, your next message automatically restarts it in the background.
- **Proxy Support:** Automatically respects corporate `HTTPS_PROXY` / `HTTP_PROXY` settings while exempting local addresses (`NO_PROXY`).

---

## 🧪 Running Tests

```bash
node tests/connect.test.mjs    # CLI logic, key store, switching, translator lifecycle
node tests/bridge.test.mjs     # Translator wire format, streaming, tool calls
```
