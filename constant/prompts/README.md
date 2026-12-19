# Canvas prompt library

Shared by the API-key agent, native ChatGPT agent and desktop MCP server. Markdown is embedded at compile time by `packages/core/src/ai/prompts.rs`; rebuild the desktop app after edits. MCP clients may need to reconnect to receive updated instructions.

| File | Purpose |
| --- | --- |
| `base.md` | Safety, tool selection, existing-content awareness and restrained visual style. |
| `pages.md` | Actual sheet dimensions, active-sheet bounds, margins and overflow handling. |
| `system-design.md` | Clear architecture and request/data-flow diagrams. |
| `notes.md` | Concise, structured notes and summaries. |
| `programming.md` | Mental models, short code examples and relevant diagrams. |
| `svg.md` | Self-contained, safe custom SVG visuals. |

The compact library is sent as one stable instruction prefix. The model applies only relevant playbooks; no brittle keyword router or additional model request is required. Keep the combined guidance below 1,200 whitespace-separated words (covered by a regression test). Do not put canvas content or per-user data in these files.

`get_canvas` supplies existing shapes, world-coordinate `page_bounds`, viewport, actual `canvas.page` geometry and `canvas.active_sheet`. Unknown bounds stay unknown. Prompt guidance improves decisions but does not enforce geometry: executors remain responsible for validation, and finite-sheet auto-placement still needs readback verification.
