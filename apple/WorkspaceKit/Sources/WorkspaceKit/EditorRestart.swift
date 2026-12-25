/// A scene can resume a known clean editor once. If the same content keeps
/// stopping WebKit, leave the next attempt to the reader.
public struct EditorRestart: Sendable {
  private var last: ContinuousClock.Instant?

  public init() {}

  public func canResume(
    committedContent: Bool,
    dirty: Bool?,
    now: ContinuousClock.Instant = .now
  ) -> Bool {
    guard committedContent, dirty == false else { return false }
    guard let last else { return true }
    return last.duration(to: now) >= .seconds(60)
  }

  /// Count the restart when it happens, including after time in the background.
  public mutating func didResume(at now: ContinuousClock.Instant = .now) {
    last = now
  }
}
