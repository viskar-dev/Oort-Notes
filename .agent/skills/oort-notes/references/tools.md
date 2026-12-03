# Oort canvas tools — cheat sheet

Schemas in this file summarize the live tool definitions the MCP server
advertises (`tools/list`); the server's copy is authoritative. Errors are the
literal user-readable strings the tools raise — show them, don't paraphrase.

## Reads (always allowed, even in view mode)

- **get_canvas** — full outline of the open canvas: shape id/type/x/y/w/h,
  verbatim content (code source, LaTeX, table markdown, card text), pages-mode
  `sheet_index` per shape, canvas geometry (`canvas_type`, `page` with
  `width/height/gap/count`). Errors: `the canvas is in view mode...` only for
  writes; this tool never blocks.
- **get_selection** — same outlines for the currently selected shapes; empty
  when nothing is selected.
- **get_shape** — one shape's complete unclipped state `{ id }` (viewBox in
  the app default; errors: `shape "id"` does not refer to a shape on the
  active page).
- **get_screenshot** — canvas or selection image `{ max_width? }` (default
  1024). Use when the text outline isn't enough (visual layout questions).

## Blocks

| Tool | Key args | Notes |
| --- | --- | --- |
| create_note | `text` (light markdown + `$math$`), optional `x/y/side/width` | paragraphs, `- ` bullets, `1. ` lists, bold/italic/code |
| create_text | `text`, `heading?`, optional `x/y` | single-style label; no markdown |
| create_math_block | `latex` (no `$` fences), optional `x/y` | KaTeX |
| create_code_block | `code`, `language?`, optional `x/y` | languages: typescript, javascript, rust, python, java, c, cpp, go, html, css, json, bash, sql, plain |
| create_table | `markdown` (GFM table), optional `x/y` | cells may contain `$inline math$` |
| create_card | `title`, `body?`, `variant?` (note/info/tip/success/warning/danger), `icon?`, `badge?`, `x/y?` | accent callout |
| create_svg | `svg`, `name?`, `width?`, `x/y?` | self-contained; needs viewBox (or w+h). Errors: `invalid svg: needs a viewBox, or width and height` |

All returns carry the created id plus final `x/y/w/h` — chain the next block
from those. Empty placement args (`side`: left/right/above/below, default
below) are clamped into the compose region.

## Diagrams

- **create_diagram** — `{ title?, nodes[], edges[], direction?, x?, y?, side? }`
  with `nodes {id, label, shape? rect|round|diamond| note}` and
  `{from,to,label?}` edges. Placement is `below` by default. Errors:
  `"edges" must be an array`, `every node needs a non-empty "id"`, `node ids
  must be unique`, `nothing to create: the diagram is empty`.
- **convert_selection** — same nodes/edges (no `x/y/side` accepted: the
  diagram takes the selection's top-left). Destructive: MCP round-trip via
  `confirmed: true`. Errors: `nothing is selected: the user must select
  shapes on the canvas to convert them`, `convert cancelled by the user`,
  requires_confirmation when unconfirmed over MCP.

## Editing

- **create_shapes** — partial shapes `{type: geo|text|note|arrow|line|frame|
  svg-diagram, x?, y?, props?}`; `geo` needs numeric `w/h` in props. Errors:
  `geo shapes need numeric "w" and "h"`, `shape N: type must be one of ...`
- **update_shapes** — `{ updates: [{id, x?, y?, props?}] }`; top-level w/h on
  box blocks is moved under props automatically. Cards are better deleted and
  recreated than rewritten. Errors: `shape "id"...` per bad entry.
- **delete_shapes** — `{ ids: [] }`, destructive. Errors: `"ids" must be a
  non-empty array of shape ids`, `none of the ids refer to a shape on the
  active page`, `delete cancelled by the user`.

## Pages & canvases

- **add_page** — adds a sheet to a page canvas's topic stack. Multi-topic
  undecided → `requires_input` with `topics` (active one marked); re-send
  with `topic_id`. Off pages mode: `page-type canvases only`.
- **set_page_config** — `page_width?/page_height?` (200–20000) on the open
  page canvas; picks up on reopen.
- **create_notebook / create_chapter / list_canvases / open_canvas /
  get_active_canvas / save_canvas** — the notebook tree. `create_chapter`
  takes `canvas_type: infinite|page|scroll` (+ page size for page).
  `open_canvas` navigates the desktop app to the canvas.

## Shapes you'll see

Note/text blocks carry rich-text props; geometry comes from
`get_canvas`/`get_shape`. Frame nesting and camera moves are app-side — the
model never sends camera commands; `focus_viewport` (`ids?`, empty = all) is
the only view control.
