import Testing
import WorkspaceKit

@Test func searchCountsUnicodeScalarsLikeTheWorkbench() {
  #expect(searchLimitNotice(for: "") == nil)
  let full = String(repeating: "🌍", count: 200)
  #expect(searchLimitNotice(for: full) == nil)
  #expect(searchLimitNotice(for: full + "!") != nil)
  let combining = String(repeating: "e\u{301}", count: 100)
  #expect(searchLimitNotice(for: combining) == nil)
  #expect(searchLimitNotice(for: combining + "e") != nil)
}
