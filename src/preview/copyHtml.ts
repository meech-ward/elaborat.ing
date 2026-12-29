import { notionElementHidden, serializeNotionSnapshot } from "./notionSnapshot";

const escaped = (text: string) => text.replace(/[&<>"]/g, (character) => `&#${character.charCodeAt(0)};`);

/** What stands for an element in the copy: code without the bar over it, and nothing for what only a page can draw. */
function written(element: Element): string | undefined {
  if (element.localName === "svg" || element.localName === "canvas") return "";
  if (!element.matches(".document-code")) return undefined;
  const language = element.getAttribute("data-code-language") ?? "text";
  const code = element.querySelector("textarea")?.value ?? element.querySelector("code")?.textContent ?? "";
  return `<pre><code${language === "text" ? "" : ` class="language-${escaped(language)}"`}>${escaped(code)}</code></pre>`;
}

/**
 * What a drawing, table, component or code block shows, for other apps: its
 * words, tables, code, links and pictures, without the page's controls.
 */
export function shownIn(island: HTMLElement): DocumentFragment {
  const copy = document.createElement("template");
  const style = (element: Element) => (element.matches("td,th") ? (element.getAttribute("style") ?? "") : "");
  try {
    copy.innerHTML = serializeNotionSnapshot(island, { hidden: notionElementHidden, style, written });
  } catch {
    // Too large: other apps have the text of the copy.
  }
  return copy.content;
}
