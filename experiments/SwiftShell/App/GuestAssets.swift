import Foundation
import Network
import UniformTypeIdentifiers
#if GUEST_FIXTURE
import os
#endif

/// The optional on-device fixture serves read-only build assets to WKWebView
/// on loopback. No project requests, accounts or saved data go to this service.
/// Keep the port stable so WebKit can reopen its IndexedDB after a relaunch.
final class GuestAssets {
    #if GUEST_FIXTURE
    nonisolated private static let firstStartupRequest = OSAllocatedUnfairLock(initialState: true)
    #endif
    static let origin = URL(string: "http://localhost:48475")!
    private let server: NWListener
    private let queue = DispatchQueue(label: "ing.elaborat.assets")
    private let directory: URL
    init(directory: URL) throws {
        self.directory = directory
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: 48475)
        parameters.allowLocalEndpointReuse = true
        server = try NWListener(using: parameters)
    }

    func start(_ result: @escaping @MainActor @Sendable (String?) -> Void) {
        let root = directory
        let queue = queue
        server.newConnectionHandler = { client in
            client.start(queue: queue)
            queue.asyncAfter(deadline: .now() + 15) { client.cancel() }
            Self.receive(client, data: Data(), root: root)
        }
        server.stateUpdateHandler = { state in
            switch state {
            case .ready: Task { @MainActor in result(nil) }
            case .failed(let failure): Task { @MainActor in result(failure.localizedDescription) }
            default: break
            }
        }
        server.start(queue: queue)
    }

    nonisolated private static func receive(_ client: NWConnection, data: Data, root: URL) {
        client.receive(minimumIncompleteLength: 1, maximumLength: 16384) { next, _, done, error in
            guard let next, !next.isEmpty, error == nil, data.count + next.count <= 16384 else {
                client.cancel()
                return
            }
            let request = data + next
            guard request.range(of: Data("\r\n\r\n".utf8)) != nil else {
                if !done { receive(client, data: request, root: root) } else { client.cancel() }
                return
            }
            let lines = String(decoding: request, as: UTF8.self).components(separatedBy: "\r\n")
            let fields = lines[0].split(separator: " ")
            guard fields.count == 3, fields[0] == "GET", lines.contains(where: { $0.lowercased() == "host: localhost:48475" }),
                  let path = fields[1].split(separator: "?").first?.removingPercentEncoding,
                  path.hasPrefix("/"), !path.contains(".."), !path.contains("\0") else {
                client.cancel()
                return
            }
            #if GUEST_FIXTURE
            // Only the isolated Apple fixture serves a transient maintenance response.
            if path == "/s/c5-startup.html" {
                let unavailable = firstStartupRequest.withLock { first in
                    defer { first = false }
                    return first
                }
                if unavailable {
                    let header = "HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n"
                    client.send(content: Data(header.utf8), completion: .contentProcessed { _ in client.cancel() })
                    return
                }
            }
            #endif
            let url = root.appendingPathComponent((path == "/" || path.hasPrefix("/projects/") || path == "/search" || path == "/sign-in" || path == "/sign-up") ? "index.html" : String(path.dropFirst()))
            let body = try? Data(contentsOf: url, options: .mappedIfSafe)
            let ext = url.pathExtension
            let mime = ["js":"text/javascript", "css":"text/css", "wasm":"application/wasm", "woff2":"font/woff2",
                        "html":"text/html", "json":"application/json"][ext]
                ?? UTType(filenameExtension: ext)?.preferredMIMEType ?? "application/octet-stream"
            let code = body == nil ? "404 Not Found" : "200 OK"
            let header = "HTTP/1.1 \(code)\r\nContent-Type: \(mime)\r\nContent-Length: \(body?.count ?? 0)\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n"
            client.send(content: Data(header.utf8) + (body ?? Data()), completion: .contentProcessed { _ in client.cancel() })
        }
    }

    deinit { server.cancel() }
}
