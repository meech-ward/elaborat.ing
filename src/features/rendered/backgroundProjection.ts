import { projectFluidSource, type FluidProjection } from './fluidProjection';
import { decodeProjection } from './projectionTransport';
import type { ProjectionReply, ProjectionRequest } from './projection.worker';

let worker: Worker | undefined;
let idle: ReturnType<typeof setTimeout> | undefined;
let sequence = 0;
let unavailable = false;
const waiting = new Map<number, {
  resolve: (result: FluidProjection) => void;
  reject: (error: Error) => void;
  fallback: () => void;
}>();

function release() {
  clearTimeout(idle);
  worker?.terminate();
  worker = undefined;
}

function onWorkerFailure() {
  release();
  unavailable = true;
  for (const job of waiting.values()) job.fallback();
  waiting.clear();
}

export const projectForEditor: typeof projectFluidSource = (...args) => {
  // Small projections finish faster locally. Keep one compiler for large documents
  // across views, reclaiming its module graph when editing goes idle.
  if (args[0].length < 32_768 || unavailable || typeof Worker === 'undefined') return projectFluidSource(...args);
  clearTimeout(idle);
  if (!worker) {
    try {
      worker = new Worker(new URL('./projection.worker.ts', import.meta.url), { type: 'module', name: 'note-projection' });
    } catch {
      unavailable = true;
      return projectFluidSource(...args);
    }
    worker.onerror = onWorkerFailure;
    worker.onmessageerror = onWorkerFailure;
    worker.onmessage = ({ data }: MessageEvent<ProjectionReply>) => {
      const job = waiting.get(data.id);
      if (!job) return;
      waiting.delete(data.id);
      if (!waiting.size) idle = setTimeout(release, 30_000);
      if ('error' in data) job.reject(new Error(data.error));
      else {
        try { job.resolve(decodeProjection(data.projection)); }
        catch (error) { job.reject(error instanceof Error ? error : new Error(String(error))); }
      }
    };
  }
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    waiting.set(id, { resolve, reject, fallback: () => { void projectFluidSource(...args).then(resolve, reject); } });
    try { worker!.postMessage({ id, args } satisfies ProjectionRequest); }
    catch { onWorkerFailure(); }
  });
};
