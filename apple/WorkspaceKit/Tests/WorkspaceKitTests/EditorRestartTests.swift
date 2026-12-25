import Testing
import WorkspaceKit

@Test func onlyACommittedCleanDocumentCanRetryAndOnlyOnceInAMinute() {
  var restart = EditorRestart()
  let now = ContinuousClock.now
  #expect(!restart.canResume(committedContent: false, dirty: false, now: now))
  #expect(!restart.canResume(committedContent: true, dirty: nil, now: now))
  #expect(!restart.canResume(committedContent: true, dirty: true, now: now))
  #expect(restart.canResume(committedContent: true, dirty: false, now: now))
  let foreground = now.advanced(by: .seconds(120))
  restart.didResume(at: foreground)
  #expect(!restart.canResume(committedContent: true, dirty: false, now: foreground.advanced(by: .seconds(59))))
  #expect(restart.canResume(committedContent: true, dirty: false, now: foreground.advanced(by: .seconds(60))))
}
