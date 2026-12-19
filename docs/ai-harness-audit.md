# MCP and agent harness audit

Date: 2026-12-16. Scope: both in-app providers, shared tool registry/dispatch, desktop MCP HTTP/shim/resources, frontend bridge, canvas executors, history and icon library.

## Conclusion

The harness has real instruction, state, geometry and execution-lifecycle defects. A larger prompt alone will not fix them. The existing shared registry is a good foundation: MCP and both in-app providers use the same tools, with caller-aware destructive confirmation. Keep that design.

This is a code audit, not a production performance benchmark. No real provider requests or account credentials were used. Findings below distinguish deterministic delays from possible network/model costs. No p50/p95, dollar savings or model-quality improvement has been measured.

## Confirmed findings and changes

| Priority | Evidence | Problem / impact | Status in this change |
| --- | --- | --- | --- |
| High | `apps/frontend/src/features/ai/ghost-store.ts`, `executors.ts::ghostDwell` | Each preview added 650 ms plus two animation frames before a mutation. Ten serial mutation calls could add at least 6.5 seconds of artificial delay. Animation frames had no fallback and can stall in hidden/minimized windows. | Default dwell is now zero. Opt-in previews have a 120 ms frame fallback and skip hidden documents. This removes configured waiting, not model/network latency. |
| Medium | `apps/frontend/src/features/ai/bridge.ts::handleCanvasCall` | Every read also awaited post-render settling, although the preceding mutation already settled. | Reads skip the post-mutation settle; mutations still settle. |
| High | `packages/core/src/ai/llm.rs::SYSTEM_PROMPT` | Mandatory plans, frames and approval between sections unnecessarily fragmented tasks. It incorrectly said other canvases/settings/internet were unavailable despite navigation/structure tools. It promised final geometry for every creation. | Instructions now match task scope, permit completing non-destructive work, encourage batches and distinguish estimated geometry. Capability wording is corrected. |
| High | `llm.rs::build_request_messages`, frontend `ai-store.ts::send` | Frontend history includes the current user request; the API-key loop appended it again. This wastes context and repeats instructions. | Deduplicated, matching the native Responses path. |
| High | `apps/frontend/src/features/ai/ai-store.ts::settleTurn` | Subtracting final event count from the streamed transcript could erase user prompts or prior turns when events were not streamed. | Replacement is now bounded by the latest user prompt, with regression coverage. |
| High | `llm.rs::run_agent_with_sink` | Completion failures were converted into successful return values containing system notes, bypassing normal error/retry semantics. | Completion errors propagate. The desktop's streamed events preserve completed tool work, and frontend retries remain blocked once any event has streamed. |
| Medium | `llm.rs::complete` | Outer timeout covered receiving HTTP headers, not necessarily reading the response body. | Request-level total timeout now also covers body transfer. |
| Medium | `executors.ts::screenshot` | `Math.max(1, scale)` prevented downsampling large canvases, despite the `max_width` argument. Replayed images can increase cost and latency. | Scale now permits downsampling and considers the longest side plus padding. |
| Medium | `executors.ts::createSvg` | Returned planned width was not included in the created shape props. Subsequent layout could reason from a width different from what rendered. | Width is now written alongside height. Other auto-sized blocks still need measured readback. |
| Low | `packages/core/src/ai/tools.rs::all_tools` / `tool_def` | Every lookup regenerated all JSON Schemas. This is avoidable CPU work, not evidence of a seconds-long bottleneck. | Schemas initialize once; callers still receive owned definitions. |
| Medium | `dispatch.rs::dispatch` | No tool timing was available to separate model waits from execution waits. | Opt-in metadata-only tool completion logs added. See measurement plan. |
| Feature | `packages/core/src/icons.rs`, frontend `canvas/icon-finder/icon-data.ts` | Ctrl+Alt+I used Iconify, but no AI registry tools exposed it. | Added `search_icons` and `create_icons`, shared by MCP and both in-app providers. |

## Remaining defects and architectural risks

These are recommendations, not claims that the underlying defects were fixed here.

### 1. Tool contracts and geometry are not consistently truthful — high

Evidence: `executors.ts::planPlacement`, `createNote`, `createTable`, `createShapes`; descriptions in `packages/core/src/ai/tools.rs`.

Automatic placement clamps an overflowed block backward into a full sheet; it does not guarantee non-overlap. Some dedicated creation paths also clamp explicitly supplied coordinates even though descriptions promise exact placement. Several creation results report estimates before auto-sizing rather than measured final boxes. The MCP-wide "never overlaps" instruction was removed, but individual legacy tool descriptions and implementations still require reconciliation.

Why this looks like poor understanding: the model plans from incorrect dimensions or placement guarantees, so reasonable subsequent calls can produce collisions. Prompt examples cannot repair wrong observations.

Next: make explicit positioning semantics consistent; reject overflow or return a structured `needs_space` response; return measured post-render geometry, or explicitly label estimates. Add finite-sheet and overflow regression tests. Do not blindly parallelize geometry-dependent writes.

### 2. Cross-turn working state is lost — high

Evidence: `apps/frontend/src/features/ai/ai-store.ts::historyOf`; `packages/core/src/ai/chatgpt/responses.rs::run_agent`.

Only the last 40 user/assistant text events survive into subsequent turns. Tool outcomes, IDs, failed attempts and layout decisions do not survive as structured memory. Within a turn, full results are replayed; between turns, the model must rediscover state. This is a plausible source of apparent forgetting, not proof that the model cannot understand the request.

Next: retain a bounded working summary containing task, constraints, active canvas/topic, relevant shape IDs, completed steps and unresolved issues. Re-read live shapes before editing. Treat summaries and canvas text as untrusted data; do not promote them into standing instructions.

### 3. Bridge readiness, timeout and cancellation need a coherent lifecycle — high

Evidence: `apps/frontend/src/features/ai/use-ai-bridge.ts`; `apps/desktop/src-tauri/src/ai_bridge.rs`; `packages/core/src/ai/bridge.rs`; `apps/desktop/src-tauri/src/ai_commands.rs`.

- Canvas pinning happens before listener registration, and an awaited registry check delays registration. Calls can arrive before the listener is ready.
- A dropped/timeout receiver does not clean the desktop pending map immediately. A late confirmation or executor may continue after the caller has timed out.
- Partially registered listeners can escape cleanup when unmount races registration.
- Stop is primarily checked at boundaries, not a complete cancellation mechanism for in-flight work. Shared cancellation state deserves concurrency review.

Next: listener registration before publishing readiness; immediate ownership of each unlisten handle; scoped call IDs with deadline/abort propagation; pending-map cleanup guards; revalidation immediately before writes. Do not simply raise timeouts: that hides lifecycle defects and lengthens failures.

### 4. MCP result semantics and HTTP hardening need attention — high/medium

Evidence: `apps/desktop/src-tauri/src/ai_mcp.rs::call_tool`, `list_tools`, `auth_layer`, `check_auth`.

- Successful results are always JSON text, including screenshot base64. Return native MCP image content for screenshots instead of burying large image strings in text.
- Execution failures generally become JSON-RPC errors. Keep protocol errors for invalid requests; return execution errors as tool results with `isError` so clients can reason and recover.
- Tool metadata lacks read-only/destructive annotations. Add accurate hints; annotations are not an authorization boundary.
- Valid-token requests do not validate `Origin`; add an explicit origin policy for the deployment model, including any supported tunnel origins.
- Query-string bearer tokens can leak through URL history/logs. Prefer authorization headers where the client supports them; retain query compatibility only deliberately. Never log connection URLs or tokens.
- Internal tools are hidden from discovery, but discovery hiding alone is not access control. Explicitly decide which entry points may call internal tools.

### 5. Context and output budgets are missing — medium

Evidence: `executors.ts::getCanvas`, `canvas-outline.ts::outlineShapes`, model loops in `llm.rs` and `chatgpt/responses.rs`.

`get_canvas` returns every current-page shape; some content types can contribute large text bodies. Full tool outputs and screenshot images can be replayed across model steps. Both loops execute requested tools serially. API-key completions are not text-streamed like native Responses.

Next: paginate/filter outlines, cap per-shape text with explicit truncation metadata, fetch full content only with `get_shape`, retain only necessary images, and budget total calls/tokens/time. Parallelize independent reads first; keep dependent mutations ordered. Prefer a batch operation to many single-object calls. Streaming improves perceived latency but does not itself reduce completion time or token cost.

## Do we need a prompt library?

**Yes to a small versioned task-playbook library; no to a large prompt framework or injecting every playbook into every request.** Fix execution and contracts first. MCP clients bring their own model and conversation; server instructions cannot guarantee that every external client follows a workflow.

Suggested structure:

| Layer | Content |
| --- | --- |
| Stable system policy | Safety, capability boundaries, read-before-write, truthful completion, destructive confirmation. |
| Tool descriptions | Exact argument semantics, result guarantees, limits and recoverable errors; generated from the same contracts where possible. |
| Selected task playbook | One short workflow selected by intent, not a stack of unrelated instructions. |
| Working state | Bounded task/constraint/progress summary plus current live canvas observations. |

Start with four tested playbooks:

1. **Edit selected content:** read selection → inspect full state as needed → minimal update → verify changed content/geometry.
2. **Create a visual layout:** read bounds/sheet → choose hierarchy and spacing → batch primitives/icons → measure → resolve collisions → optional single screenshot verification.
3. **Create a diagram:** extract nodes/relationships → use structural diagram tool → label/check edges → focus once. Avoid hand-authored SVG unless needed.
4. **Organize notes/navigation:** list existing structure first → reuse requested destinations → create only missing items → open only when requested.

Keep playbooks in source control with versions and regression tasks. Add MCP prompt discovery only if external clients need user-selectable workflows; exposing prompts is not required for tools to work. Do not let the model rewrite its own trusted library.

## Cost-effective optimization order

1. **Correctness and task completion first.** Wrong geometry and lost state cause retries, additional reads and user corrections.
2. **Remove artificial waits and unnecessary round trips.** Default preview dwell is removed; use icon/shape batches. Keep schema ordering stable for cache-friendly prefixes.
3. **Bound observations.** Compact outlines, requested full-shape reads, short search results and appropriately sized screenshots. Never feed raw icon SVG bodies to the model.
4. **Reduce unnecessary generation.** Short task-specific instructions and final summaries; no mandatory planning speech for trivial edits or repeated approvals for safe work.
5. **Evaluate model routing.** A cheaper model for simple edits, a stronger model for complex visual reasoning, escalation after measured failure. Do not route destructive work around confirmation.
6. **Only then evaluate advanced context/session reuse.** Current Responses replay is stateless; session reuse can simplify replay but needs provider-specific documentation, retention/privacy decisions and measured tests. It is not automatically free input.

No model should be advertised as cheaper based solely on per-token pricing: measure total tokens, retries, verified completion and cost per successful task. ChatGPT-plan usage also has account limits and is not equivalent to an API dollar cost.

## Measurement plan

Tool timing is now opt-in via `OORT_AI_METRICS=1` with a tracing subscriber that enables `oort_ai_metrics=info`. Each event whitelists only registry tool name, elapsed milliseconds and success. It includes dispatch/bridge/confirmation time, so separate user-confirmation waits when analyzing it. It does not log arguments, prompts, outputs, images, errors, HTTP headers or credentials. Do not enable HTTP-library debug logging to obtain these metrics.

This first hook is not full observability. Add provider usage and turn-level spans before claiming cost or latency improvements:

- Turn total; model request duration and TTFT where text streams; dispatch/bridge/render duration; confirmation time; retries and call counts.
- Input, cached-input, output and reasoning tokens when returned by the provider; explicit unknown values otherwise.
- Provider/model, task class, playbook version, success/undo/recovery outcome. Avoid user-content telemetry.
- Representative tasks: simple edit, selected-content rewrite, 10-block layout, icon-rich design, large outline, diagram, full finite sheet, hidden window, cancellation, bridge timeout, and provider failure after a mutation.
- Report p50/p95 by task/provider, verified completion rate, calls per task, tokens per successful task, and API cost from actual applicable pricing. Use the same tasks/models before and after changes.

## Icon tool contract

- `search_icons({query, limit?})`: trimmed query up to 200 bytes; default 12 identifiers, maximum 24. The proxy requests 32 upstream results (Iconify's minimum) and slices the compact response. `returned` is the number returned, not a global search total.
- `create_icons({icons: [{icon, x, y, width?}]})`: 1–24 entries; validated `prefix:name`; finite explicit positions; width 24–512, default 56. Artwork is fetched once per collection per batch through existing deduplicated/sanitized icon loading. All artwork is prepared before any mutation. Returns native icon IDs/geometry without artwork bodies.
- The existing `create_shapes` restriction on arbitrary icon props remains intact. View mode is enforced. Native icon metadata is retained, so these behave like finder-inserted icons.
- Uncached searches/artwork require network access. Search/tool availability does not imply general web browsing.

## Verification

- Frontend: TypeScript project build and targeted lint passed; all 133 tests passed across 14 files.
- Core: 30 library tests, 22 AI integration tests and 12 ChatGPT integration tests passed using an isolated Cargo target.
- Regression coverage includes icon registry/routing/validation/batching, missing artwork, view mode, transcript preservation, duplicate requests, read settling, stalled animation frames and screenshot downsampling.
- Live model quality/cost, real Iconify availability, live MCP client interoperability and a full desktop build were not verified in this audit. The desktop MCP edit changes instruction text only.

## Documentation references

- [Iconify search API](https://iconify.design/docs/api/search.html): search limit minimum 32, default 64, maximum 999.
- [OpenAI latency optimization](https://developers.openai.com/api/docs/guides/latency-optimization): measure p50/p95 and tokens; reduce requests and unnecessary generation.
- [MCP tools specification](https://modelcontextprotocol.io/specification/2025-06-18/server/tools): image content, execution-error results and annotations.
