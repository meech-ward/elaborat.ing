import Foundation

/// Compile with the application's real decoders. No simulator, account or
/// separately maintained JSON representation is needed for this check.
@main
struct BridgeSample: Decodable {
  let guest: LibraryPage
  let account: LibraryPage
  let catalog: Catalog
  let files: FileListing.Page
  let kept: CommandResult

  @MainActor private static func checkBrowsingHistory() throws {
    let first = BrowsingHistory()
    let second = BrowsingHistory()
    let account = UUID()
    let project = UUID()
    let origin = "https://example.invalid"
    defer { first.forget(origin: origin, user: account.wire) }

    first.visit(project, file: "Unidentified.md", saved: true)
    precondition(first.identity == nil)
    first.select(origin: origin, account: account)
    second.select(origin: origin, account: account)
    guard let identity = first.identity else { throw CocoaError(.coderInvalidValue) }
    precondition(first.preferences.edits.isEmpty && first.preferences.visits.isEmpty)
    first.visit(project, file: "Bound.md", saved: true)
    first.preferences.fileOrder = .viewed
    first.setFavourite(project, saved: true, identity: identity)
    second.setFavourite(project, saved: true, identity: identity)
    precondition(first.preferences.favourites == [project])
    first.select(origin: origin, account: nil)
    first.select(origin: origin, account: account)
    precondition(first.preferences.favourites == [project])
    precondition(first.preferences.visits.map(\.path) == ["Bound.md"])
    precondition(first.preferences.edits.map(\.path) == ["Bound.md"])
    precondition(first.preferences.fileOrder == .viewed)
    first.select(origin: origin, account: UUID())
    precondition(first.preferences.edits.isEmpty && first.preferences.fileOrder == .name)
    first.select(origin: "https://another.invalid", account: account)
    first.setFavourite(project, saved: true, identity: identity)
    precondition(first.preferences.favourites.isEmpty)
    second.forget(origin: origin, user: account.wire)
    precondition(second.identity == nil && second.preferences.favourites.isEmpty)
  }

  @MainActor static func main() throws {
    try checkBrowsingHistory()
    let input = FileHandle.standardInput.readDataToEndOfFile()
    let sample = try JSONDecoder().decode(Self.self, from: input)
    guard sample.guest.kind == .guest, sample.account.kind == .account,
      sample.account.rows.count == 24, sample.account.total == 25,
      sample.account.rows.first?.id == sample.catalog.projectId,
      sample.account.rows.first?.categories == ["Trips"],
      sample.catalog.canKeepDraft == true, sample.kept.ok,
      sample.files.rows.count == 64, sample.files.total == 65
    else { throw CocoaError(.coderInvalidValue) }
    print("Guest, account, project, folder and draft responses decoded.")
  }
}
