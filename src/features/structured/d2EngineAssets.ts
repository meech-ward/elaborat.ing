/** Static package assets resolved by Vite. No user-supplied URLs enter the runtime. */
export type D2EngineInit = { wasmUrl: string; elkUrl: string; wasmExec: string; setup: string };

export async function fetchD2Asset(url: string, signal?: AbortSignal): Promise<Response> {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`${url} answered ${response.status}.`);
  return response;
}
