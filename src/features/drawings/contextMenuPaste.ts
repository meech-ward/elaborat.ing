// Excalidraw's context-menu action reads the system clipboard directly. Its
// onPaste callback runs after native image insertion, so customize that one
// action through the typed menu state. Shapes and text still use its parser.
import type { ExcalidrawProps } from '@excalidraw/excalidraw/types';
import type { DrawingCanvasProps } from './types.ts';
import { canvasToScene } from './canvasView.ts';

type AppState = Parameters<NonNullable<ExcalidrawProps['onChange']>>[1];
type Menu = NonNullable<AppState['contextMenu']>;
type PasteTarget = { insert: NonNullable<DrawingCanvasProps['onImageFiles']> };
const managed = new WeakSet<Menu>();

// A copied export often wraps its shapes in edit metadata and a style
// sheet. Keep the drawing self-contained before the usual image inspection.
// Never mount the clipboard document, or fetch the export's fonts.
function copiedSvg(svg: string): string {
  if (/<!DOCTYPE|<!ENTITY|<\?(?!xml\s)/i.test(svg)) return svg;
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
  const root = doc.documentElement;
  if (root.localName !== 'svg' || doc.querySelector('parsererror')) return svg;
  for (const metadata of doc.querySelectorAll('metadata')) metadata.remove();
  if (!root.hasAttribute('viewBox')) {
    if (!root.hasAttribute('width')) root.setAttribute('width', '300');
    if (!root.hasAttribute('height')) root.setAttribute('height', '150');
  }
  const rules: CSSStyleRule[] = [];
  for (const style of doc.querySelectorAll('style')) {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(style.textContent ?? '');
    for (const rule of sheet.cssRules) {
      if (rule instanceof CSSFontFaceRule) continue;
      if (!(rule instanceof CSSStyleRule) || rules.length >= 128 || !/^[.#]?[a-z_][\w-]*$/i.test(rule.selectorText)) return svg;
      rules.push(rule);
    }
    style.remove();
  }
  // Inline styles come last, then IDs, classes and elements in decreasing
  // priority. Within one group the later rule wins.
  const specificity = (rule: CSSStyleRule) => rule.selectorText.startsWith('#') ? 2 : rule.selectorText.startsWith('.') ? 1 : 0;
  let remaining = 500_000;
  for (const rule of rules.reverse().sort((a, b) => specificity(b) - specificity(a))) {
    const css = rule.style.cssText;
    for (const element of doc.querySelectorAll(rule.selectorText)) {
      remaining -= css.length;
      if (remaining < 0) return svg;
      element.setAttribute('style', css + (element.getAttribute('style') ?? ''));
    }
  }
  return new XMLSerializer().serializeToString(doc);
}

// The canvas charts one series of at least two numbers, optionally labelled
// and with a header. A grid it cannot chart should keep its image instead.
function chartable(text: string): boolean {
  const lines = text.trim().split('\n');
  const delimiter = lines[0].trim().split('\t').length === 2 ? '\t' : ',';
  const rows = lines.map(line => line.trim().split(delimiter));
  const width = rows[0].length;
  if (rows.some(row => row.length !== width)) return false;
  const number = (value: string) => /^[-+]?[$€£¥₩]?[-+]?[\d.,]+%?$/.test(value);
  const series = (values: string[]) => values.length >= (number(values[0]) ? 2 : 3) && values.slice(1).every(number);
  return (width <= 2 && rows[0].some((_, i) => series(rows.map(row => row[i])))) ||
    (rows.length <= 2 && rows.some(series));
}

async function readClipboard(): Promise<File[] | ClipboardEvent | { error: string }> {
  const clipboard = navigator.clipboard;
  const event = new ClipboardEvent('paste', { clipboardData: new DataTransfer() });
  const transfer = event.clipboardData;
  if (!transfer) throw new Error('Clipboard unavailable');
  let items: ClipboardItems = [];
  try {
    items = await clipboard.read();
  } catch (error) {
    if (!clipboard?.readText) throw error;
    transfer.setData('text/plain', await clipboard.readText());
  }

  // MIME types on one item are alternate representations of that item.
  const imageItems = items.flatMap((item) => {
    const type = item.types.find((value) => value.startsWith('image/'));
    return type ? [{ item, type }] : [];
  });
  if (items.length === 1 && imageItems.length && items[0].types.includes('text/plain')) {
    // A spreadsheet often includes a picture of the same cells. Offer the
    // rows to the native chart parser without splitting up a batch of images.
    const text = await items[0].getType('text/plain').then(blob => blob.text()).catch(() => '');
    if (text && chartable(text)) {
      transfer.setData('text/plain', text);
      return event;
    }
  }
  if (imageItems.length) {
    const { MAX_IMAGE_INTENT_BYTES, MAX_IMAGE_INTENT_FILES } = await import('../images/transport.ts');
    if (imageItems.length > MAX_IMAGE_INTENT_FILES) return { error: 'Choose up to eight images at a time.' };
    const images: File[] = [];
    let total = 0;
    for (const { item, type } of imageItems) {
      const blob = await item.getType(type);
      total += blob.size;
      if (total > MAX_IMAGE_INTENT_BYTES) return { error: 'Choose up to 20 MiB of images at a time.' };
      images.push(new File([blob], 'Pasted image', { type }));
    }
    return images;
  }
  for (const item of items) {
    for (const type of ['text/plain', 'text/html']) {
      if (item.types.includes(type)) transfer.setData(type, await (await item.getType(type)).text());
    }
  }
  // The native handler also treats standalone SVG markup as an image.
  const svg = transfer.getData('text/plain').trim();
  if (svg.startsWith('<svg') && svg.endsWith('</svg>')) {
    const { MAX_IMAGE_INTENT_BYTES } = await import('../images/transport.ts');
    if (new Blob([svg]).size > MAX_IMAGE_INTENT_BYTES) return { error: 'Choose up to 20 MiB of images at a time.' };
    return [new File([copiedSvg(svg)], 'Pasted image.svg', { type: 'image/svg+xml' })];
  }
  return event;
}

export function drawingPasteMenu(menu: Menu, state: AppState, target: () => PasteTarget | null): Menu | null {
  if (managed.has(menu)) return null;
  const index = menu.items.findIndex((item) => item && typeof item === 'object' && item.name === 'paste');
  const native = menu.items[index];
  if (!native || typeof native !== 'object') return null;
  const position = canvasToScene({ x: menu.left, y: menu.top }, { zoom: state.zoom.value, scrollX: state.scrollX, scrollY: state.scrollY });
  const items = [...menu.items];
  items[index] = {
    ...native,
    async perform(_elements, _state, _formData, app) {
      if (!target()) return false;
      try {
        const data = await readClipboard();
        const current = target();
        // A save or another edit can replace the scene during the clipboard
        // prompt. Only the mounted, active, editable canvas can take the paste.
        if (!current) return false;
        if ('error' in data) return { captureUpdate: 'NEVER', appState: { errorMessage: data.error } };
        if (Array.isArray(data)) current.insert(data, position);
        else await app.pasteFromClipboard(data);
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return false;
        return { captureUpdate: 'NEVER', appState: { errorMessage: 'Clipboard access failed. Use the keyboard paste shortcut or upload an image.' } };
      }
      return false;
    },
  };
  const next = { ...menu, items };
  managed.add(next);
  return next;
}
