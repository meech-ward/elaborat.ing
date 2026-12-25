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

  static func main() throws {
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
