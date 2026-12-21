import Testing
import WorkspaceKit

@Test func commentLimitCountsUnicodeScalars() {
  #expect(!CommentInput("  \n\t").canPost)
  #expect(CommentInput("e\u{301}🌍").count == 3)
  let full = String(repeating: "🌍", count: CommentInput.limit)
  #expect(CommentInput(full).canPost)
  #expect(!CommentInput(full + "!").canPost)
}
