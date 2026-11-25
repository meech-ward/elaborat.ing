// The workbench explicitly downloads a Blob with an <a download>. Ask for one
// piece at a time so a project ZIP never becomes a single large bridge message.
export const chunkBytes = 192 * 1024
export const exportChunkEvent = "elaborating:export-chunk"

export function downloadInstallScript(origin: string, capability: string) {
  return `(() => {
    if (window !== window.top || location.protocol !== "https:" || location.origin !== ${JSON.stringify(origin)}) return;
    const bridge = window.ReactNativeWebView;
    if (!bridge) return;
    let active = null;
    const post = (message) => bridge.postMessage(JSON.stringify({ ...message, capability: ${JSON.stringify(capability)} }));
    const release = (item) => {
      active = null;
      item.controller.abort();
      if (item.reader?.readyState === 1) item.reader.abort();
      item.blob = null;
    };
    window.addEventListener("elaborating:export-invalidated:v1", () => {
      if (!active) return;
      const item = active;
      release(item);
      post({ type: "cancel", id: item.id });
    });
    document.addEventListener("click", async (event) => {
      if (!(event.target instanceof Element)) return;
      const anchor = event.target.closest("a[download]");
      if (!anchor || event.defaultPrevented || !anchor.href.startsWith("blob:" + location.origin + "/")) return;
      if (!(location.pathname === "/" || /^\\/(projects|s)\\//.test(location.pathname))) return;
      event.preventDefault();
      const id = crypto.randomUUID();
      if (active) { post({ type: "busy", id }); return; }
      const item = { id, blob: null, reader: null, controller: new AbortController() };
      active = item;
      try {
        const response = await fetch(anchor.href, { signal: item.controller.signal });
        if (active !== item) return;
        if (!response.ok) throw new Error();
        const blob = await response.blob();
        if (active !== item) return;
        item.blob = blob;
        post({ type: "begin", id, name: anchor.download, mime: item.blob.type, size: item.blob.size });
      } catch {
        if (active !== item) return;
        release(item);
        post({ type: "failed", id });
      }
    }, true);
    window.addEventListener(${JSON.stringify(exportChunkEvent)}, (event) => {
      const item = active;
      if (!item || item.id !== event.detail?.id) return;
      const offset = event.detail.offset;
      if (offset === null) { release(item); return; }
      if (!item.blob || !Number.isSafeInteger(offset) || offset < 0 || offset > item.blob.size) return;
      if (offset === item.blob.size) { post({ type: "share", id: item.id }); return; }
      const reader = new FileReader();
      item.reader = reader;
      reader.onload = () => {
        if (active !== item) return;
        const data = reader.result.slice(reader.result.indexOf(",") + 1);
        post({ type: "chunk", id: item.id, offset, data });
      };
      reader.onerror = () => {
        if (active !== item) return;
        release(item);
        post({ type: "failed", id: item.id });
      };
      reader.readAsDataURL(item.blob.slice(offset, offset + ${chunkBytes}));
    });
  })(); true;`
}
