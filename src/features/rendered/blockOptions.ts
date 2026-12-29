import { isDocumentPath } from "../document/documentPaths";

export const ordinary = ["Paragraph", "Heading", "Bullet list", "Quote", "Divider", "Image"];

// An empty list means a file is required but none is available.
export function blockFiles(element: string, paths: readonly string[]): string[] | undefined {
  switch (element) {
    case "Drawing": return paths.filter(path => /\.excalidraw(?:\.md)?$/.test(path));
    case "Diagram": return paths.filter(path => /\.d2$/.test(path));
    case "Document": return paths.filter(isDocumentPath);
  }
}
