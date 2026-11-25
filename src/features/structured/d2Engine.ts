/**
 * The browser's application-owned D2 instance. A worker normally runs the
 * package's Go/Wasm and ELK engines. Some WebKit workers exhaust their stack
 * before Go can register D2, so those use an isolated main-thread realm.
 */
import wasmUrl from 'd2-engine:d2.wasm?url';
import elkUrl from 'd2-engine:elk.js?url';
import wasmExec from 'd2-engine:wasm_exec.js?raw';
import setup from 'd2-engine:setup.js?raw';
import type { D2CompileRequest } from './compiler.ts';
import { D2EngineClient } from './d2EngineClient.ts';
import { compileWithD2, D2StartupStackOverflow } from './d2EngineServe.ts';
import { createD2Frame } from './d2Frame.ts';

export class D2 {
  private readonly init = {
    wasmUrl: new URL(wasmUrl, location.href).href,
    elkUrl: new URL(elkUrl, location.href).href,
    wasmExec,
    setup,
  };
  private readonly client = new D2EngineClient(
    new Worker(new URL('./d2Engine.worker.ts', import.meta.url), { type: 'module' }), this.init,
  );
  private frame: ReturnType<typeof createD2Frame> | null = null;
  private disposed = false;

  /** The upstream package's disposal interface, also used by disposeSharedD2. */
  readonly worker = {
    terminate: () => {
      this.disposed = true;
      this.client.stop(new Error('The diagram engine stopped.'));
      this.frame?.dispose();
      this.frame = null;
    },
  };

  async compile(request: D2CompileRequest) {
    if (this.disposed) throw new Error('The diagram engine stopped.');
    if (!this.frame) {
      try {
        return await this.client.compile(request);
      } catch (error) {
        if (!(error instanceof D2StartupStackOverflow) || this.disposed) throw error;
        this.client.stop(error);
        if (!this.frame) {
          const frame = createD2Frame(this.init);
          this.frame = frame;
          // A transient asset load failure may be retried by the next compile.
          void frame.runtime.catch(() => { if (this.frame === frame) this.frame = null; });
        }
      }
    }
    return compileWithD2(await this.frame.runtime, request);
  }
}
