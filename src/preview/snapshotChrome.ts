const OMIT_ROLES = new Set(['menu','menubar','dialog','alertdialog','toolbar','tooltip','listbox','combobox']);
const CHROME = new Set(['custom-component-controls','document-code-actions','project-image-actions','callout-controls','authoring-prop-control','authoring-insert','authoring-actions','authoring-block-menu']);
export function skipSnapshotChrome(element: Element): boolean {
  return OMIT_ROLES.has(element.getAttribute('role') ?? '') ||
    (element.getAttribute('class') ?? '').split(/\s+/).some(name => CHROME.has(name))
}
