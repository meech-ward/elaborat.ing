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
    guard current == nil, sheet == nil else {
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
    download?.cancel { _ in
      if let file { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
    }
    sheet?.dismiss(animated: false)
  }

  func download(
    _ download: WKDownload,
    decideDestinationUsing response: URLResponse,
    suggestedFilename: String
  ) async -> URL? {
    guard current === download else { return nil }
    do {
      let directory = FileManager.default.temporaryDirectory.appending(
        path: UUID().uuidString,
        directoryHint: .isDirectory
      )
      try FileManager.default.createDirectory(
        at: directory,
        withIntermediateDirectories: false,
        attributes: [.protectionKey: FileProtectionType.complete]
      )
      let file = directory.appending(path: exportName(suggestedFilename), directoryHint: .notDirectory)
      destination = file
      return file
    }
    catch {
      current = nil
      navigation?.showProblem("Couldn’t create a temporary file. Check available storage and try again.")
      return nil
    }
  }

  func downloadDidFinish(_ download: WKDownload) {
    guard download === current, let file = destination else { return }
    current = nil
    destination = nil
    guard let navigation, navigation.presentedViewController == nil else {
      try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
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
      try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
      self?.sheet = nil
      if error != nil { self?.navigation?.showProblem("The export couldn’t be shared. Try again.") }
    }
    navigation.present(sheet, animated: true)
  }

  func download(_ download: WKDownload, didFailWithError error: any Error, resumeData: Data?) {
    guard current === download else { return }
    current = nil
    if let file = destination { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
    destination = nil
    navigation?.showProblem("The export was interrupted. Download the file again to retry.")
  }
}
