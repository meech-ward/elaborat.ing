import { FileText, Shapes, Workflow } from "lucide-react";
import { StartCard, StartCards } from "@/features/design-system";
import type { NewEntryKind } from "./newEntries";

/** The files a project can start with. Choosing one asks for its name, as the New file menu does. */
export function NewFileCards({ onChoose, className }: { onChoose: (kind: NewEntryKind) => void; className?: string }) {
  return (
    <StartCards label="Create a file" className={className}>
      <StartCard kind="note" icon={FileText} name="New note" onClick={() => onChoose("mdx")}>
        Write with headings, lists, tables and embeds
      </StartCard>
      <StartCard kind="drawing" icon={Shapes} name="New drawing" onClick={() => onChoose("drawing")}>
        Sketch freely on a canvas
      </StartCard>
      <StartCard kind="diagram" icon={Workflow} name="New diagram" onClick={() => onChoose("diagram")}>
        Describe it in text and it is drawn for you
      </StartCard>
    </StartCards>
  );
}
