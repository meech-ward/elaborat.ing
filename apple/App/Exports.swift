import OSLog
import UIKit
import WebKit
import WorkspaceKit

/// WebKit streams the workbench's own Blob into a unique private directory.
/// When the account changes, a queued download must never open a share sheet.
final class Exports: NSObject, WKDownloadDelegate {
  private weak var navigation: Navigation?
  private var current: WKDownload?
  private var destination: URL?
  private weak var sheet: UIActivityViewController?

  func start(_ download: WKDownload, presenter: Navigation) {
    guard current == nil, destination == nil else {
      download.cancel { _ in }
      presenter.showProblem("Finish sharing the current export before starting another.")
      return
    }
    navigation = presenter
    current = download
    download.delegate = self
  }

  func invalidate() {
    let file = destination
    destination = nil
    let download = current
    current = nil
    sheet?.dismiss(animated: false)
    sheet = nil
    if let download {
      download.cancel { _ in
        if let file { Self.discard(file) }
      }
    }
    else if let file {
      Self.discard(file)
    }
  }

  private nonisolated static func discard(_ file: URL) {
    Task {
      do { try await ExportFiles.shared.discard(file) }
      catch { Logger().error("Could not remove an export. Cleanup will retry at launch.") }
    }
  }

  func download(
    _ download: WKDownload,
    decideDestinationUsing response: URLResponse,
    suggestedFilename: String
  ) async -> URL? {
    guard current === download else { return nil }
    do {
      let file = try await ExportFiles.shared.reserve(suggestedFilename)
      guard current === download else {
        Self.discard(file)
        return nil
      }
      destination = file
      return file
    }
    catch {
      guard current === download else { return nil }
      current = nil
      navigation?.showProblem("Couldn’t create a temporary file. Check available storage and try again.")
      return nil
    }
  }

  func downloadDidFinish(_ download: WKDownload) {
    guard download === current, let file = destination else { return }
    current = nil
    guard let navigation else {
      invalidate()
      return
    }
    if let blocker = navigation.presentedViewController {
      invalidate()
      let problem = UIAlertController(
        title: "Couldn’t share this copy",
        message: "Finish the current task, then share again.",
        preferredStyle: .alert
      )
      problem.addAction(UIAlertAction(title: "Close", style: .cancel))
      blocker.present(problem, animated: true)
      return
    }
    let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
    self.sheet = sheet
    if !navigation.isNavigationBarHidden, let button = navigation.topViewController?.navigationItem.rightBarButtonItem {
      sheet.popoverPresentationController?.sourceItem = button
    }
    else {
      let view = navigation.viewIfLoaded ?? navigation.navigationBar
      sheet.popoverPresentationController?.sourceView = view
      sheet.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.maxX - 52, y: 52, width: 1, height: 1)
    }
    sheet.completionWithItemsHandler = { [weak self] _, _, _, error in
      Self.discard(file)
      guard let self, destination == file else { return }
      destination = nil
      self.sheet = nil
      if error != nil { self.navigation?.showProblem("The export couldn’t be shared. Try again.") }
    }
    navigation.present(sheet, animated: true)
  }

  func download(_ download: WKDownload, didFailWithError error: any Error, resumeData: Data?) {
    guard current === download else { return }
    current = nil
    if let destination { Self.discard(destination) }
    destination = nil
    navigation?.showProblem("The export was interrupted. Download the file again to retry.")
  }
}
