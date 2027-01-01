import UIKit
import WebKit

extension Workbench: WKUIDelegate {
  private func alert(
    _ message: String,
    frame: WKFrameInfo,
    accept: String,
    cancel: Bool,
    initial: String? = nil,
    reply: @escaping (String?) -> Void
  ) {
    guard frame.isMainFrame, let navigation, navigation.presentedViewController == nil else {
      reply(nil)
      return
    }
    let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
    if let initial { alert.addTextField { $0.text = initial } }
    if cancel { alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in reply(nil) }) }
    alert.addAction(
      UIAlertAction(title: accept, style: .default) { [weak alert] _ in
        reply(alert?.textFields?.first?.text ?? "")
      }
    )
    navigation.present(alert, animated: true)
  }

  func webView(
    _ webView: WKWebView,
    runJavaScriptAlertPanelWithMessage message: String,
    initiatedByFrame frame: WKFrameInfo,
    completionHandler: @escaping @MainActor () -> Void
  ) {
    alert(message, frame: frame, accept: "OK", cancel: false) { _ in completionHandler() }
  }

  func webView(
    _ webView: WKWebView,
    runJavaScriptConfirmPanelWithMessage message: String,
    initiatedByFrame frame: WKFrameInfo,
    completionHandler: @escaping @MainActor (Bool) -> Void
  ) {
    alert(message, frame: frame, accept: "OK", cancel: true) { completionHandler($0 != nil) }
  }

  func webView(
    _ webView: WKWebView,
    runJavaScriptTextInputPanelWithPrompt prompt: String,
    defaultText: String?,
    initiatedByFrame frame: WKFrameInfo,
    completionHandler: @escaping @MainActor (String?) -> Void
  ) {
    alert(prompt, frame: frame, accept: "OK", cancel: true, initial: defaultText ?? "", reply: completionHandler)
  }
}
