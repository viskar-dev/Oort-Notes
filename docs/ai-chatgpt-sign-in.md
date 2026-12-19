# Native ChatGPT sign-in

Oort's desktop AI settings support OpenAI's documented **Sign in with ChatGPT for eligible open-source/local apps**. No Codex binary, OpenCode installation, external adapter service, management key, or client secret is required.

## User flow

1. In **Settings → AI**, select **ChatGPT account**. Provider selection is saved immediately.
2. Click **Continue with ChatGPT**. Oort creates a fresh authorization attempt and opens the system browser. The settings page also offers **Open browser**, **Copy link**, and **Cancel sign-in**.
3. Complete OpenAI's registration/consent screen. The browser returns to Oort's temporary loopback listener at `http://127.0.0.1:<port>/auth/callback`.
4. Review the saved account and plan permissions. First-time plan authorization shows **You're using your ChatGPT plan**.
5. Choose a model from that account's catalog. If you change it, use the **Save** button beside the model picker. The canvas assistant streams replies and executes the existing Oort canvas tools.

Use the account picker's saved registrations to switch accounts. The account's **⋯ menu** contains **Add another account**, **Sign in again**, and **Sign out**. Account labels retain a registration suffix because the same email can belong to separate workspace registrations. The picker appears only when multiple accounts are saved.

While signing in, **Open browser** and **Copy link** are available in a compact progress card. Expand **Show sign-in link** only if you need the full URL. Technical MCP connection details and external deletion permissions are under **Advanced**, separate from the built-in assistant.

If identity sign-in succeeds without ChatGPT plan permission, Oort keeps the identity but blocks inference. **Enable ChatGPT plan use** explicitly requests consent again. The API-key provider remains available and is never selected automatically after a ChatGPT failure.

Authorization links are temporary and specific to an attempt. Do not share them. They contain state and a PKCE challenge, not access or refresh tokens. Oort omits `id_token_hint` from links exposed to the webview or clipboard; returning users may therefore see OpenAI's account selector.

## Architecture

- `packages/core/src/ai/chatgpt/oauth.rs`: OAuth request construction, callback validation, RS256/JWKS identity verification, credential replacement, and revocation.
- `packages/core/src/ai/chatgpt/responses.rs`: public Responses HTTP/SSE transport, namespaced tools, complete-history replay, cancellation, and Oort's tool dispatch.
- `packages/core/src/ai/chatgpt/vault.rs`: authenticated AES-256-GCM envelope encryption.
- `apps/desktop/src-tauri/src/chatgpt/`: native callback listener, account lifecycle, protected storage, serialized refreshes, and Tauri commands.
- `apps/frontend/src/features/ai/components/ai-provider-settings.tsx`: provider selection, account picker, sign-in link, model picker, and plan-use notice.

Oort owns the agent loop and tool executor. It calls **`https://api.openai.com/v1/responses`**, not private ChatGPT `backend-api` endpoints. Every inference HTTP request has `store: false`, `stream: true`, full input history, and only supported request fields. Functions are grouped under the `oort` namespace. Encrypted reasoning items are retained for stateless continuation. Incomplete or failed streams never authorize pending tool execution.

## Authentication and storage

First registration uses the documented `dynamic_agent_client` entrypoint, Oort's own name, and a persistent UUIDv4 host ID. The issued client ID is retained with the verified subject and reused for that account; Oort never uses another app's client registration or credentials.

Each attempt has fresh state, nonce, and PKCE verifier. The listener is opened before the browser; the exact loopback URI is reused during exchange. State, callback path, duplicate parameters, returning client ID, JWT signature, issuer, audience, expiry, nonce, and returning subject are validated before replacing the saved account.

Access, refresh, and retained identity tokens are encrypted together in a versioned SQLite settings record. A random 256-bit encryption key lives only in the OS keychain. Large JWTs are not put directly into Windows Credential Manager entries. Credential records are never sent to the webview, written to browser storage, printed, or included in Oort share/backup archives.

Refresh happens before expiry using the saved issued client ID. A native operation lock and a cross-process file lock serialize rotation. Replacement responses are protected before subsequent identity verification, so a temporary JWKS fetch failure does not lose the rotated refresh token. New credentials become active only after validation. Temporary network errors preserve credentials, while confirmed terminal refresh errors clear unusable tokens but retain the account registration. Sign-out attempts remote refresh-token revocation before clearing local tokens. If revocation cannot be confirmed, Oort reports that fact and directs the user to ChatGPT settings.

Machine-protected credentials are not portable notes data. Losing access to the OS keychain does not grant permission to overwrite or expose an existing encrypted vault.

## Limits and verification

This integration follows OpenAI's preview rules for eligible open-source/local apps. Account, workspace, region, serving-route, and plan-usage restrictions still apply. Paid or remotely hosted deployments need the applicable OpenAI approval. The sign-in UI does not guarantee inference eligibility, and no usage-limit failure silently switches billing to an API key.

Use **Manage usage** to open `https://chatgpt.com/settings/usage`. Existing canvas confirmations and undo handling remain in effect; no shell or filesystem execution tools are exposed.

Automated tests use synthetic JWT signing keys, local HTTP streams, and isolated in-memory databases. They do not authorize a real OpenAI account or incur model usage. A real browser registration and eligible-account inference still require user authorization.

## Sources

- [OpenAI registration and sign-in](https://developers.openai.com/siwc/token-sharing-open-source/sign-in)
- [Account/session management and refresh](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions)
- [Public models and inference](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference)
- [Preview limitations](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations)
- [Errors and recovery](https://developers.openai.com/siwc/token-sharing-open-source/errors-and-recovery)
- [Function tools and namespaces](https://developers.openai.com/api/docs/guides/function-calling)
- [OpenID discovery](https://auth.openai.com/.well-known/openid-configuration)
