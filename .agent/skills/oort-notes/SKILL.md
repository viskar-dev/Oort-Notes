---
name: oort-notes
description: "Drive the Oort Notes desktop app's canvas through its hosted MCP server. Oort is a notebooks/canvas study app where each canvas is a tldraw whiteboard that holds smart blocks (notes with light markdown, code, LaTeX, tables, callout cards, node/arrow diagrams) and can be paginated like PDF sheets. Use when the user asks to work with Oort or their notes app - reading canvas content, creating or editing notes/blocks/diagrams, converting a selection into a diagram, organizing notebooks, canvases or pages, or exporting anything on the canvas. Not for generic tldraw or other note apps."
---

# Oort Notes automation

Automate Oort's open canvas over the canvas MCP tools. Read-side tools (`get_*`)
always work; write-side tools are rejected while the canvas is in view mode.

## First moves

1. `get_active_canvas` — confirm a canvas is open and which one. If nothing is
   open, `list_canvases` and ask the user which to `open_canvas`.
2. `get_canvas` — read the compact outline before any edit: real shape ids,
   types, text, positions, page geometry. Never assume ids or coordinates.
3. Only then create/edit. Chain positions from the `x/y/w/h` the tools return.

## Core rules

- **Ids come only from tool results.** `update_shapes`/`delete_shapes` with
  invented or stale ids fail. To rework a shape: `get_shape` → delete →
  re-create with the same id.
- **Placement**: omit `x/y` and the tool places the block deterministically
  beside existing content (`side`: below/left/right/above, clamped inside the
  open region — pass `side`, never guessed coordinates). Explicit `x/y` is
  honored exactly and never clamped — only pass coords you measured from a
  previous tool result. `convert_selection` ignores `x/y` (it takes the
  selection's own top-left).
- **One block per content kind.** Real code → `create_code_block` (not code in
  a note). Tabular data → `create_table`. Formulas → `create_math_block`
  (LaTeX without `$` delimiters). Warnings/tips/definitions → `create_card`.
  Formatted prose → `create_note` (light markdown: bullets, bold, `code`,
  `$inline math$` and `$$display math$$`).
- **Diagrams from structure**: `create_diagram` with `nodes {id,label,shape}`
  and `edges {from,to,label}` — `shape` is `rect|round|diamond|note`; layers
  are laid out automatically (`direction`: down/right).
- **Selection → diagram**: `convert_selection` replaces the user's live
  selection with a diagram you designed from its content. Read the selection
  first, design nodes/edges, call it. It fails when nothing is selected, and
  the selected shapes are deleted once the diagram exists.

## Confirmation round-trip (destructive tools)

`delete_shapes` and `convert_selection` are destructive.

- Over MCP an unconfirmed call returns `{"status": "requires_confirmation",
  "prompt": ...}` — surface the prompt in your own UI, get the user's yes,
  then re-send the identical call plus `"confirmed": true`.
- If the app's policy is `auto_confirm` the call just runs.
- In-app (desktop chat) the user confirms via the card and `confirmed` is
  never accepted from the model.

## Decisions the tool asks back for

`add_page` on a multi-topic page canvas returns
`{"status": "requires_input", "input": "topic_id", "topics": [...]}` — ask the
user (or use the topic marked `"active": true` when intent is clear) and
re-send with `topic_id`.

## Typical recipes

- *"Make a summary sheet of X"* → ensure a page canvas exists
  (`create_chapter` with `canvas_type: 'page'` if needed), then stack blocks
  with placement allowed; `create_card` for the headline, `create_code_block`
  for the snippet, `create_table` for comparisons.
- *"Turn this into a diagram"* → `get_selection`, design nodes/edges,
  `convert_selection`, confirm when prompted.
- *"Fix the layout / tidy the canvas"* → `get_canvas`, plan coordinates,
  `update_shapes` with ids + x/y (or explicit x/y creates), `focus_viewport`
  at the end.
- *"New notebook / canvas / page"* → `create_notebook`, `create_chapter`,
  `open_canvas` (opening is a real navigation, tell the user), `add_page`.

## References

- [references/tools.md](references/tools.md) — per-tool cheat sheet: argument
  names/types/defaults, return shapes, and the user-readable error strings the
  tools raise (read it before writing a precise call or when debugging a
  failure).
