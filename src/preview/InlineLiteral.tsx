import { useState } from 'react';
import { LiteralField } from './LiteralField';
import { getSourceDraft, type DraftRegion } from './sourceDrafts';

/** A direct, in-place editor for one parent-authorized literal property. */
export function InlineLiteral({ value, label, onCommit, sourceRegion }: {
  value: string; label: string; onCommit: (value: string) => void;
  sourceRegion?: DraftRegion;
}) {
  // Still open when the component is made anew with what was typed.
  const [editing, setEditing] = useState(() => !!sourceRegion && getSourceDraft(sourceRegion, value)?.focused === true);
  return editing ? <LiteralField value={value} label={label} region={sourceRegion} onCommit={onCommit} onClose={() => setEditing(false)} /> : <button
    className="source-literal-trigger"
    type="button"
    aria-label={`Edit ${label}`}
    onClick={(event) => {
      event.preventDefault(); event.stopPropagation();
      setEditing(true);
    }}
  >{value || '\u00a0'}</button>;
}
