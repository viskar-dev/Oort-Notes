const XML_NAMESPACE = 'http://www.w3.org/XML/1998/namespace';
const VERBATIM_ELEMENTS = new Set(['text', 'tspan', 'textPath', 'style', 'script', 'foreignObject']);

/** Pretty-print structural SVG markup for the editor, not the renderer.
 * Only element-only content is indented: mixed text, CDATA, xml:space and
 * embedded CSS/HTML must retain their original whitespace and meaning.
 * Invalid/incomplete source remains untouched so it can still be corrected. */
export function formatSvgForEditing(source: string): string {
  if (!source.trim()) return source;
  const document = new DOMParser().parseFromString(source, 'image/svg+xml');
  const root = document.documentElement;
  if (document.querySelector('parsererror') || root.localName !== 'svg' || document.doctype) return source;

  function indent(element: Element, depth: number) {
    if (VERBATIM_ELEMENTS.has(element.localName)
      || element.getAttributeNS(XML_NAMESPACE, 'space') === 'preserve') return;
    const children = Array.from(element.childNodes);
    // Whitespace in text-bearing SVG elements is visible. Never insert or
    // remove it, including around inline <tspan> and foreignObject content.
    if (children.some((child) => child.nodeType === Node.CDATA_SECTION_NODE
      || (child.nodeType === Node.TEXT_NODE && !!child.textContent?.trim()))) return;
    const structural = children.filter((child) => child.nodeType !== Node.TEXT_NODE);
    if (!structural.length) return;
    for (const child of children) {
      if (child.nodeType === Node.TEXT_NODE) element.removeChild(child);
    }
    for (const child of structural) {
      if (child.nodeType === Node.ELEMENT_NODE) indent(child as Element, depth + 1);
      element.insertBefore(document.createTextNode(`\n${'  '.repeat(depth + 1)}`), child);
    }
    element.appendChild(document.createTextNode(`\n${'  '.repeat(depth)}`));
  }

  indent(root, 0);
  return new XMLSerializer().serializeToString(document);
}
