import { projectFluidSource } from './fluidProjection';
import { encodeProjection } from './projectionTransport';

export interface ProjectionRequest {
  id: number;
  args: Parameters<typeof projectFluidSource>;
}
export type ProjectionReply =
  | { id: number; projection: ReturnType<typeof encodeProjection> }
  | { id: number; error: string };

self.onmessage = async ({ data }: MessageEvent<ProjectionRequest>) => {
  try {
    const projection = await projectFluidSource(...data.args);
    self.postMessage({ id: data.id, projection: encodeProjection(projection) } satisfies ProjectionReply);
  } catch (error) {
    self.postMessage({ id: data.id, error: error instanceof Error ? error.message : String(error) } satisfies ProjectionReply);
  }
};
