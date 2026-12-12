import UIKit
import WebKit

struct DocumentState: Decodable, Equatable {
    struct Action: Decodable, Equatable {
        let id, label: String
        let checked, disabled: Bool?
    }
    let scope: UUID
    let path, title: String
    let status, surface: String?
    let dirty, saveEnabled: Bool
    let canInsert, sourceInput: Bool?
    let actions: [Action]
}

private struct Message: Decodable {
    let event: String
    let data: Payload?
    enum Payload: Decodable {
        case state(DocumentState), flag(Bool), catalog(Bool), failure(String)
        init(from decoder: Decoder) throws {
            let value = try decoder.singleValueContainer()
            if let flag = try? value.decode(Bool.self) { self = .flag(flag) }
            else if let text = try? value.decode(String.self) { self = .failure(text) }
            else if let state = try? value.decode(DocumentState.self) { self = .state(state) }
            else {
                struct Catalog: Decodable { let canCreate: Bool }
                self = .catalog(try value.decode(Catalog.self).canCreate)
            }
        }
    }
}

/// A single session owns the guest database and the mounted editors.
/// UIKit never asks the browser for its navigation history or copies note text.
@MainActor final class Workbench: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
    static let projectPath = "/projects/6c0ca1a0-0000-4000-8000-000000000001"
    let origin: URL
    let web: WKWebView
    var onCatalog: (() -> Void)?
    var onError: ((String) -> Void)?
    var onPresentation: (() -> Void)?
    private(set) var state: DocumentState?
    private(set) var ready = false
    private(set) var writable = false
    private(set) var focused = false
    private(set) var overlay = false
    private(set) var scrolled = false
    // The controller retains registered handlers for the WKWebView's lifetime.
    private final class Channel: NSObject, WKScriptMessageHandler {
        weak var destination: Workbench?
        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            destination?.userContentController(controller, didReceive: message)
        }
    }
    private var loadTimeout: Task<Void, Never>?

    init(origin: URL) throws {
        self.origin = origin
        let config = WKWebViewConfiguration()
        config.applicationNameForUserAgent = "ElaboratingMobile/SwiftLab"
        config.allowsInlineMediaPlayback = true
        guard let source = Bundle.main.url(forResource: "Workbench", withExtension: "js") else { throw Failure.unavailable }
        let script = try String(contentsOf: source, encoding: .utf8)
        config.userContentController.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        web = WKWebView(frame: .zero, configuration: config)
        super.init()
        web.navigationDelegate = self
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.scrollView.bounces = false
        web.scrollView.keyboardDismissMode = .interactive
        web.allowsBackForwardNavigationGestures = false
        web.isOpaque = false
        web.backgroundColor = .systemBackground
        let channel = Channel()
        channel.destination = self
        config.userContentController.add(channel, name: "workspace")
    }

    func start() {
        loadTimeout?.cancel()
        ready = false
        state = nil
        focused = false
        scrolled = false
        overlay = false
        web.load(URLRequest(url: origin.appendingPathComponent(Self.projectPath)))
        loadTimeout = Task { [weak self] in
            try? await Task.sleep(for: .seconds(20))
            guard !Task.isCancelled, let self, !ready else { return }
            onError?("The local workbench did not become available.")
        }
    }

    private func permitted(_ url: URL?) -> Bool {
        guard let url, url.scheme == origin.scheme, url.host == origin.host,
              url.port == origin.port else { return false }
        return url.path == Self.projectPath || url.path.hasPrefix(Self.projectPath + "/")
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void) {
        if let target = action.targetFrame, !target.isMainFrame || permitted(action.request.url) {
            decisionHandler(.allow)
        } else { decisionHandler(.cancel) }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        guard (error as NSError).code != NSURLErrorCancelled else { return }
        loadTimeout?.cancel()
        onError?(error.localizedDescription)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        ready = false
        onError?("The editor stopped. Reopen the project to recover locally saved changes.")
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, message.webView === web, permitted(web.url),
              let raw = message.body as? String, raw.utf8.count < 256_000,
              let report = try? JSONDecoder().decode(Message.self, from: Data(raw.utf8)) else { return }
        switch (report.event, report.data) {
        case ("catalog", .catalog(let canCreate)):
            loadTimeout?.cancel()
            ready = true
            writable = canCreate
            onCatalog?()
            return
        case ("editor", .state(let next)): state = next
        case ("editor", nil): state = nil
        case ("focus", .flag(let flag)): focused = flag
        case ("overlay", .flag(let flag)): overlay = flag
        case ("scroll", .flag(let flag)): scrolled = flag
        case ("failure", .failure(let text)): onError?(text); return
        default: return
        }
        onPresentation?()
    }

    func request(_ input: [String: Any]) async throws -> Any {
        guard permitted(web.url), let reply = try await web.callAsyncJavaScript(
            "return await window.shell.request(input)", arguments: ["input": input], in: nil, contentWorld: .page
        ), !(reply is NSNull) else { throw Failure.unavailable }
        return reply
    }
    enum Failure: LocalizedError {
        case unavailable
        var errorDescription: String? { "Couldn’t access the project. Close any open menus and try again." }
    }

    func send(_ id: String) {
        guard let state else { return }
        web.callAsyncJavaScript("window.shell.command(scope, id)",
            arguments: ["scope": state.scope.uuidString.lowercased(), "id": id], in: nil, in: .page)
    }

    func layout(_ box: [String: Any]) {
        web.callAsyncJavaScript("window.shell.layout(box)", arguments: ["box": box], in: nil, in: .page)
    }
}
