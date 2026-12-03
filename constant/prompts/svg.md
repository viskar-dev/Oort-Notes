# Custom SVG visuals

Use create_svg only for genuinely custom visuals, not ordinary flowcharts, code, tables or library icons. Produce self-contained SVG with a valid viewBox, explicit geometry, readable labels, restrained colors and sufficient contrast. No scripts, event handlers, external images/fonts, remote resources or embedded HTML. Use simple paths and basic SVG text/shapes; do not rely on unavailable assets.

Size the composition to the measured free space and preserve its aspect ratio. Keep labels away from edges and connectors. Verify the returned bounds and, when appearance matters, inspect one small screenshot before targeted corrections. Do not repeatedly regenerate a large SVG to change a small label or spacing issue when a simpler native representation would work.
