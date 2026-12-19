# Page-aware layout

Read canvas.canvas_type, canvas.page (width, height, gap, count), canvas.active_sheet and existing shapes from get_canvas. Never assume A4, default dimensions, a blank canvas, or that the first sheet is active. active_sheet and page_bounds use canvas/world coordinates; a shape's x/y can be parent-local when parentId is present. Prefer page_bounds for collision and page-membership checks. If active_sheet is unavailable, inspect the viewport or ask which sheet to target rather than guessing.

For pages mode, sheet i begins at y = i * (height + gap), x = 0; indices are zero-based. Keep each block's full bounds inside its target sheet, leaving at least 40 units of margin. Respect existing content, including frames and their children; reserve measured space instead of placing over it. Automatic placement is not a non-overlap guarantee. Never place content in the gap between sheets.

If content does not fit, simplify the layout or add_page for the intended topic, re-read get_canvas, then continue on the new sheet using its actual bounds. Keep diagram components together; split large explanations into coherent sections across sheets. Do not shrink text until unreadable or move/delete existing content to manufacture space without permission. For infinite/scroll canvases, use the reported viewport and content bounds instead of inventing fixed sheets.
