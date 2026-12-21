import Foundation
import Testing
import WorkspaceKit

@Test func projectHierarchyUsesDecodedFolderNames() throws {
  let id = try #require(UUID(uuidString: WorkspaceSite.localProject))
  let path = "/projects/\(WorkspaceSite.localProject)"
  #expect(WorkspaceRoute(path: "/") == .projects)
  #expect(WorkspaceRoute(path: "/", category: true) == .page("/"))
  #expect(WorkspaceRoute(path: "/search") == .page("/search"))
  #expect(WorkspaceRoute(path: path) == .project(id, file: nil))
  let route = WorkspaceRoute(path: path + "/Research%20notes/Q1/100%25%20%23.mdx")
  #expect(route == .project(id, file: "Research notes/Q1/100% #.mdx"))
  #expect(route.projectId == id)
  #expect(WorkspaceRoute(path: path).projectId == id)
  #expect(WorkspaceRoute(path: "/").projectId == nil)
  #expect(WorkspaceRoute(path: "/projects/invalid/secret.md").projectId == nil)
  #expect(route.ancestors == ["Research notes", "Research notes/Q1"])
}
