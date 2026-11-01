// How a printed invoice sits on the paper. Both Print buttons on the Invoices page (one
// invoice, and every invoice for the month) build their print window from printDocument(),
// so this file is the one place the paper layout is decided. The app's other pages have no
// Print button; printed with Cmd+P they keep Chrome's own margins, because a 1-inch margin
// pushed the Entry and Settings screens onto a second page (checked 1 November 2026).
//
// 1 November 2026: invoices printed with 0.25 in of paper at the sides and as little as
// 0.15 in at the top, because the page margin was 0 and the only white space was two 12px
// paddings. Mark asked for a 1-inch margin on every side.
//
// The 16 empty margin boxes are part of the fix, not decoration. With "Headers and footers"
// ticked in Chrome's print dialog, Chrome writes its own date, window title, web address
// (about:blank, for these windows) and page number into the page margin. A 0 margin left
// it no room, so they never showed; a 1-inch margin would. An empty margin box tells Chrome
// the page fills that box itself, and with all 16 filled it prints none of its own. Checked
// in Chrome 156 by printing to PDF with headers and footers on.

/** The 16 boxes CSS places around a page's margin. */
export const MARGIN_BOXES = [
  'top-left-corner', 'top-left', 'top-center', 'top-right', 'top-right-corner',
  'right-top', 'right-middle', 'right-bottom',
  'bottom-right-corner', 'bottom-right', 'bottom-center', 'bottom-left', 'bottom-left-corner',
  'left-bottom', 'left-middle', 'left-top',
] as const;

/** The stylesheet of an invoice print window. */
export const PRINT_STYLES = `
  @page {
    size: letter;
    margin: 1in;
    ${MARGIN_BOXES.map((box) => `@${box} { content: ""; }`).join('\n    ')}
  }
  body { font-family: system-ui, -apple-system, sans-serif; font-size: 11px; margin: 0; }
  .invoice + .invoice { break-before: page; }
  div { break-inside: avoid; }
`;

/** A whole HTML document for a print window: the title, the stylesheet, and the invoices. */
export function printDocument(title: string, bodyHTML: string): string {
  return `<!DOCTYPE html>
<html>
  <head>
    <title>${title}</title>
    <style>${PRINT_STYLES}</style>
  </head>
  <body>${bodyHTML}</body>
</html>`;
}
