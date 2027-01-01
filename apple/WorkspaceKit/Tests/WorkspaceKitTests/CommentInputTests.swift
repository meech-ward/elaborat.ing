import Testing
import WorkspaceKit

@Test func commentLimitCountsUnicodeScalars() {
  #expect(!CommentInput("  \n\t").canPost)
  #expect(CommentInput("e\u{301}🌍").count == 3)
  let full = String(repeating: "🌍", count: CommentInput.limit)
  #expect(CommentInput(full).canPost)
  #expect(!CommentInput(full + "!").canPost)
}

@Test func draftTransferCountsScalarsUpToTwiceThePostingLimit() {
  let draft = "🌍" + String(repeating: "a", count: CommentInput.limit * 2 - 1)
  #expect(!CommentInput(draft).canPost)
  #expect(CommentInput(draft).canTransferDraft)
  #expect(!CommentInput(draft + "!").canTransferDraft)
}
