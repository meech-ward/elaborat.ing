/* Trusted bootstrap in an opaque, network-isolated srcdoc. Vite embeds these bytes via ?raw. */
window.addEventListener('message', function connect(event) {
  if (event.source !== parent || event.data !== 'd2-runtime' || !event.ports[0]) return;
  window.removeEventListener('message', connect);
  const channel = event.ports[0];
  let runtime;
  channel.onmessage = async ({ data, ports }) => {
    const reply = ports[0];
    if (!reply) return;
    try {
      if (data.type === 'init' && !runtime) {
        // Only the trusted parent can send the pinned package's assets through this port.
        new Function(data.wasmExec).call(globalThis);
        const go = new globalThis.Go();
        new Function(data.elk).call(globalThis);
        new Function(data.setup).call(globalThis);
        const { instance } = await WebAssembly.instantiate(data.wasm, go.importObject);
        await new Promise(resolve => setTimeout(resolve, 0));
        const running = go.run(instance);
        await Promise.race([running, new Promise(resolve => setTimeout(resolve, 0))]);
        if (!globalThis.d2) throw new Error('The diagram engine did not start.');
        runtime = globalThis.d2;
        reply.postMessage({ value: '' });
      } else if (data.type === 'compile' && runtime && typeof data.request === 'string') {
        reply.postMessage({ value: await runtime.compile(data.request) });
      } else {
        throw new Error('The diagram engine has not started.');
      }
    } catch (error) {
      reply.postMessage({ error: error instanceof Error ? error.message : String(error) });
    } finally {
      reply.close();
    }
  };
  channel.postMessage('connected');
});
