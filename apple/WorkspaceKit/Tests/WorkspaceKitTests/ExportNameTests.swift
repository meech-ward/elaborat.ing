import Testing
import WorkspaceKit

@Test func exportsStayInOneDirectoryAndKeepTheirType() {
  #expect(exportName("../folder/..") == "export")
  #expect(exportName("a\\..\u{0}file?#.mdx") == "_file__.mdx")
  #expect(exportName("/private/a/notes 01.mdx") == "notes 01.mdx")
  for ext in [".excalidraw.md", ".D2.json", ".zip", ".mdx"] {
    let name = exportName(String(repeating: "📄", count: 150) + ext)
    #expect(name.utf8.count <= 255)
    #expect(name.hasSuffix(ext))
    #expect(!name.contains("\u{fffd}"))
  }
}
