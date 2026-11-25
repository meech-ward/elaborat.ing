import bootstrap from './d2FrameRuntime.js?raw';
import type { D2Engine } from './d2EngineServe.ts';
import { fetchD2Asset, type D2EngineInit } from './d2EngineAssets.ts';

/**
 * Some WebKit workers have too little stack to start D2's Wasm. The same
 * Wasm runs on the main thread, in an opaque realm with no app or network
 * access. Only built-in runtime assets get evaluated.
 */
export function createD2Frame(init: D2EngineInit) {
  const frame = document.createElement('iframe');
  frame.title = 'Diagram engine';
  frame.hidden = true;
  frame.sandbox.add('allow-scripts');
  const nonce = crypto.randomUUID();
  frame.srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}' 'unsafe-eval'; form-action 'none'; base-uri 'none'"><script nonce="${nonce}">${bootstrap}</script>`;
  const channel = new MessageChannel();
  const pending = new Set<(reason: Error) => void>();
  const controller = new AbortController();
  let stopped = false;

  function send(message: object, transfer: Transferable[] = []): Promise<string> {
    if (stopped) return Promise.reject(new Error('The diagram engine stopped.'));
    return new Promise((resolve, reject) => {
      const reply = new MessageChannel();
      const stop = (error: Error) => { reply.port1.close(); pending.delete(stop); reject(error); };
      pending.add(stop);
      reply.port1.onmessageerror = () => stop(new Error('Invalid diagram engine reply.'));
      reply.port1.onmessage = ({ data }) => {
        if (typeof data?.value !== 'string') {
          stop(new Error(typeof data?.error === 'string' ? data.error : 'Invalid diagram engine reply.'));
          return;
        }
        reply.port1.close();
        pending.delete(stop);
        resolve(data.value);
      };
      try {
        channel.port1.postMessage(message, [reply.port2, ...transfer]);
      } catch (error) {
        stop(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  function dispose() {
    stopped = true;
    controller.abort();
    for (const stop of pending) stop(new Error('The diagram engine stopped.'));
    pending.clear();
    frame.onload = null;
    channel.port1.close();
    channel.port2.close();
    frame.remove();
  }
  const ready = new Promise<void>((resolve, reject) => {
    let timer: number;
    const stop = (error: Error) => { clearTimeout(timer); reject(error); };
    pending.add(stop);
    frame.onload = () => {
      frame.onload = null;
      const child = frame.contentWindow;
      if (!child) {
        stop(new Error('The diagram engine could not open.'));
        return;
      }
      // Only the small, synchronous bootstrap is timed. Wasm and diagram layout can take longer.
      timer = window.setTimeout(() => stop(new Error('The diagram engine could not connect.')), 10_000);
      channel.port1.onmessage = ({ data }) => {
        if (data !== 'connected') return;
        clearTimeout(timer);
        pending.delete(stop);
        channel.port1.onmessage = null;
        resolve();
      };
      // Its opaque origin requires '*'. Transfer to this particular child only.
      child.postMessage('d2-runtime', '*', [channel.port2]);
    };
    document.body.append(frame);
  });
  const runtime = (async (): Promise<D2Engine> => {
    const [, wasm, elk] = await Promise.all([
      ready,
      fetchD2Asset(init.wasmUrl, controller.signal).then(response => response.arrayBuffer()),
      fetchD2Asset(init.elkUrl, controller.signal).then(response => response.text()),
    ]);
    await send({ type: 'init', wasm, elk, wasmExec: init.wasmExec, setup: init.setup }, [wasm]);
    return { compile: request => send({ type: 'compile', request }) };
  })().catch(error => { dispose(); throw error; });
  return { runtime, dispose };
}
