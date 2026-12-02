import type { Mark } from 'prosemirror-model';
import type { FluidProjection } from './fluidProjection';
import { fluidSchema } from './fluidSchema';

type SourceFrame = FluidProjection['mapping']['leaves'][number]['frames'][number];
type EncodedFrame = Omit<SourceFrame, 'mark'> & { mark: ReturnType<Mark['toJSON']> };

const encodeFrame = (frame: SourceFrame): EncodedFrame => ({ ...frame, mark: frame.mark.toJSON() });
const decodeFrame = (frame: EncodedFrame): SourceFrame => ({ ...frame, mark: fluidSchema.markFromJSON(frame.mark) });

/** Transfer only data. A mapped node must be the very node in the restored document. */
export function encodeProjection(projection: FluidProjection) {
  const { doc, mapping, ...rest } = projection;
  return {
    ...rest, doc: doc.toJSON(),
    leaves: mapping.leaves.map(leaf => ({ ...leaf, frames: leaf.frames.map(encodeFrame) })),
    nodes: mapping.nodes.map(({ node, frames, ...entry }) => ({
      ...entry, type: node.type.name, frames: frames?.map(encodeFrame),
    })),
  };
}

export function decodeProjection(encoded: ReturnType<typeof encodeProjection>): FluidProjection {
  const { doc: json, leaves, nodes, ...rest } = encoded;
  const doc = fluidSchema.nodeFromJSON(json);
  const byPosition = new Map<number, typeof doc>();
  doc.descendants((node, position) => { byPosition.set(position, node); });
  const mapped = nodes.map(({ type, frames, ...entry }) => {
    const node = byPosition.get(entry.pos);
    if (node?.type.name !== type) throw new Error('Invalid projection node mapping.');
    return { ...entry, node, frames: frames?.map(decodeFrame) };
  });
  const roots = mapped.filter(entry => byPosition.get(entry.pos) === doc.maybeChild(entry.root));
  return {
    ...rest, doc, mapping: {
      nodes: mapped, roots, leaves: leaves.map(leaf => ({ ...leaf, frames: leaf.frames.map(decodeFrame) })),
    },
  };
}
