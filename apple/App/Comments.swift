import SwiftUI
import UIKit
import WorkspaceKit

struct Discussion: Decodable {
  struct Message: Decodable, Identifiable {
    let id, author, body: String
  }

  let scope: UUID
  let mode, fileName, quote: String
  let attached, canWrite, canReveal: Bool
  let writeBlocked, draft, draftKey: String?
  let moreMessages: Bool?
  let messages: [Message]
  var key: String { draftKey ?? scope.wire }
}

/// An uncertain send must be retried with its original identity and body,
/// even if a reply changes the thread while the sheet is open.
final class Comments: ObservableObject {
  private struct Submission {
    let id = UUID()
    let text: String
  }
  private let workspace: Workbench
  private weak var controller: UIViewController?
  private var submissions: [String: Submission] = [:]
  private var drafts: [String: String] = [:]
  @Published private(set) var discussion: Discussion?
  @Published private(set) var busy = false
  @Published private(set) var failure: String?
  @Published private(set) var retry = false
  @Published var text = "" {
    didSet { if let discussion { drafts[discussion.key] = text } }
  }

  init(workspace: Workbench) { self.workspace = workspace }

  func apply(_ next: Discussion?, in navigation: Navigation) {
    let previous = discussion
    discussion = next
    guard let next else {
      controller?.dismiss(animated: true)
      controller = nil
      text = ""
      return
    }
    if previous?.scope != next.scope {
      busy = false
      failure = nil
      let attempt = submissions[next.key]
      retry = attempt != nil
      text = attempt?.text ?? drafts[next.key] ?? next.draft ?? ""
    }
    guard controller == nil else { return }
    guard navigation.presentedViewController == nil else {
      leave("web")
      return
    }
    let screen = UIHostingController(rootView: CommentSheet(comments: self))
    screen.isModalInPresentation = true
    if let sheet = screen.sheetPresentationController {
      sheet.detents = [.medium(), .large()]
      sheet.prefersGrabberVisible = true
      sheet.prefersScrollingExpandsWhenScrolledToEdge = true
    }
    controller = screen
    navigation.present(screen, animated: true)
  }

  func clear() {
    discussion = nil
    controller?.dismiss(animated: false)
    controller = nil
    drafts.removeAll()
    submissions.removeAll()
    text = ""
  }

  func leave(_ action: String) {
    guard let discussion, !busy else { return }
    busy = true
    let draft = text
    Task {
      do {
        _ = try await workspace.command("comment", scope: discussion.scope, ["action": action, "draft": draft])
      }
      catch {
        guard self.discussion?.scope == discussion.scope else { return }
        busy = false
        failure = error.localizedDescription
      }
    }
  }

  func post() {
    guard let discussion, !busy, discussion.canWrite, CommentInput(text).canPost else { return }
    let submission = submissions[discussion.key] ?? Submission(text: text)
    submissions[discussion.key] = submission
    failure = nil
    busy = true
    Task {
      do {
        _ = try await workspace.command(
          "comment",
          scope: discussion.scope,
          [
            "action": "send", "id": submission.id.wire, "body": submission.text,
          ]
        )
        guard submissions[discussion.key]?.id == submission.id else { return }
        submissions.removeValue(forKey: discussion.key)
        if drafts[discussion.key] == submission.text { drafts.removeValue(forKey: discussion.key) }
        guard self.discussion?.key == discussion.key else { return }
        text = ""
        retry = false
        busy = false
      }
      catch {
        guard self.discussion?.key == discussion.key else { return }
        busy = false
        retry = true
        failure = error.localizedDescription
      }
    }
  }
}

private struct CommentSheet: View {
  @ObservedObject var comments: Comments
  @FocusState private var composing: Bool

  var body: some View {
    NavigationStack {
      if let thread = comments.discussion {
        VStack(alignment: .leading, spacing: 8) {
          if !thread.messages.isEmpty || !thread.quote.isEmpty || thread.writeBlocked != nil {
            ScrollView {
              LazyVStack(alignment: .leading, spacing: 14) {
                if !thread.quote.isEmpty {
                  Text(thread.quote).font(.callout).foregroundStyle(.secondary).textSelection(.enabled)
                }
                if !thread.attached { Text("The passage has changed.").foregroundStyle(.secondary) }
                if thread.moreMessages == true {
                  Button("Show full discussion") { comments.leave("web") }
                }
                ForEach(thread.messages) { message in
                  VStack(alignment: .leading, spacing: 3) {
                    Text(message.author).font(.subheadline.bold())
                    Text(message.body).textSelection(.enabled)
                  }
                }
                if let reason = thread.writeBlocked { Text(reason).foregroundStyle(.secondary) }
              }.frame(maxWidth: .infinity, alignment: .leading)
            }
            .scrollDismissesKeyboard(.interactively)
          }
          if let message = comments.failure { Text(message).font(.callout).foregroundStyle(.red) }
          if thread.canWrite {
            let input = CommentInput(comments.text)
            TextEditor(text: $comments.text)
              .focused($composing)
              .font(.body)
              .padding(4)
              .scrollContentBackground(.hidden)
              .background(.quaternary, in: RoundedRectangle(cornerRadius: 12))
              .frame(minHeight: 48, idealHeight: 94, maxHeight: 150)
              .disabled(comments.busy || comments.retry)
              .accessibilityIdentifier("comment-composer")
              .accessibilityLabel(thread.mode == "compose" ? "Comment" : "Reply")
            if input.remaining <= 10_000 {
              Text("\(input.remaining.formatted()) characters remaining")
                .font(.footnote).foregroundStyle(input.remaining < 0 ? Color.red : Color.secondary)
            }
          }
        }
        .padding()
        .navigationTitle(thread.mode == "compose" ? "New comment" : "Discussion")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            Button("Done") { comments.leave("close") }.disabled(comments.busy)
          }
          ToolbarItem(placement: .primaryAction) {
            Menu {
              if thread.canReveal { Button("Show passage") { comments.leave("reveal") } }
              Button("More actions") { comments.leave("web") }
            } label: {
              Label("Comment actions", systemImage: "ellipsis")
            }.disabled(comments.busy)
          }
          if thread.canWrite {
            ToolbarItem(placement: .confirmationAction) {
              Button {
                comments.post()
              } label: {
                Label(
                  comments.retry ? "Retry" : "Post comment",
                  systemImage: comments.retry ? "arrow.clockwise" : "arrow.up.circle.fill"
                )
              }
              .disabled(comments.busy || !CommentInput(comments.text).canPost)
            }
          }
        }
        .onAppear { composing = thread.mode == "compose" && thread.canWrite }
      }
    }
  }
}
