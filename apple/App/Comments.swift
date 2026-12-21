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
final class Comments: NSObject, ObservableObject, UISheetPresentationControllerDelegate {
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
    guard controller == nil, !busy else { return }
    guard navigation.presentedViewController == nil else {
      leave("web")
      return
    }
    let screen = UIHostingController(rootView: CommentSheet(comments: self))
    if let sheet = screen.sheetPresentationController {
      sheet.delegate = self
      sheet.detents = [.medium(), .large()]
      sheet.prefersGrabberVisible = true
      sheet.prefersScrollingExpandsWhenScrolledToEdge = true
    }
    controller = screen
    navigation.present(screen, animated: true)
  }

  // A medium sheet expands over the keyboard but can snap back on dismissal.
  // Use a single large detent while typing so the grabber always works.
  func setComposing(_ active: Bool) {
    guard let sheet = controller?.sheetPresentationController else { return }
    sheet.animateChanges {
      sheet.detents = active ? [.large()] : [.medium(), .large()]
    }
  }

  func presentationControllerShouldDismiss(_ presentationController: UIPresentationController) -> Bool {
    !busy
  }

  func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
    guard controller === presentationController.presentedViewController else { return }
    controller = nil
    leave("close")
  }

  /// The navigation controller dismisses the disconnected sheet. Leave a
  /// copy available even for a new selection whose anchor died with WebKit.
  func interrupt() -> String? {
    let draft = text
    discussion = nil
    controller = nil
    busy = false
    text = ""
    return draft.isEmpty ? nil : draft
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
    let submission = submissions[discussion.key]?.id
    Task {
      do {
        _ = try await workspace.command("comment", scope: discussion.scope, ["action": action, "draft": draft])
        // More actions hands the draft and any pending send to the full discussion.
        // Respect subsequent edits, cancellation and posting in that composer.
        if action == "web", drafts[discussion.key] == draft, submissions[discussion.key]?.id == submission {
          drafts.removeValue(forKey: discussion.key)
          submissions.removeValue(forKey: discussion.key)
        }
      }
      catch {
        guard let current = self.discussion, current.scope == discussion.scope else { return }
        busy = false
        failure = error.localizedDescription
        // A swipe already removed the sheet. Restore the draft and the error
        // if the editor could not accept it, just as Done would keep them open.
        if controller == nil, let navigation = workspace.navigation, navigation.presentedViewController == nil {
          apply(current, in: navigation)
        }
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

  @Environment(\.verticalSizeClass) private var heightClass
  @Environment(\.dynamicTypeSize) private var textSize

  private func passage(_ quote: String) -> some View {
    Text(quote)
      .font(.callout)
      .textSelection(.enabled)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(12)
      .background(Color.accentColor.opacity(0.1))
      .overlay(alignment: .leading) { Rectangle().fill(.tint).frame(width: 3) }
  }

  private func messageRow(_ message: Discussion.Message) -> some View {
    HStack(alignment: .top, spacing: 10) {
      if !textSize.isAccessibilitySize {
        Text(message.author.prefix(1).uppercased())
          .font(.caption.bold())
          .foregroundStyle(.tint)
          .frame(width: 32, height: 32)
          .background(Color.accentColor.opacity(0.1), in: Circle())
          .accessibilityHidden(true)
      }
      VStack(alignment: .leading, spacing: 4) {
        Text(message.author).font(.subheadline.bold())
        Text(message.body).textSelection(.enabled)
      }
    }
  }

  private func composer(for thread: Discussion) -> some View {
    let input = CommentInput(comments.text)
    let newComment = thread.mode == "compose"
    let compact = heightClass == .compact || textSize.isAccessibilitySize
    return VStack(alignment: .leading, spacing: 4) {
      HStack(alignment: .bottom, spacing: 4) {
        TextField(newComment ? "Write a comment…" : "Reply…", text: $comments.text, axis: .vertical)
          .textFieldStyle(.plain)
          .lineLimit(1...(compact ? 2 : 5))
          .padding(.leading, 16)
          .padding(.vertical, 12)
          .focused($composing)
          .onChange(of: composing) { comments.setComposing($0) }
          .disabled(comments.busy || comments.retry)
          .accessibilityIdentifier("comment-composer")
          .accessibilityLabel(newComment ? "Comment" : "Reply")
        Button {
          comments.post()
        } label: {
          Label(
            comments.retry ? "Retry" : "Post comment",
            systemImage: comments.retry ? "arrow.clockwise.circle.fill" : "arrow.up.circle.fill"
          )
          .labelStyle(.iconOnly)
          .font(.system(size: 34))
          .frame(width: 44, height: 44)
          .contentShape(Rectangle())
        }
        .disabled(comments.busy || !input.canPost)
      }
      .padding(2)
      .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 24))
      if input.remaining <= 10_000 {
        Text("\(input.remaining.formatted()) characters remaining")
          .font(.footnote).foregroundStyle(input.remaining < 0 ? Color.red : Color.secondary)
      }
    }
    .layoutPriority(1)
  }

  var body: some View {
    NavigationStack {
      if let thread = comments.discussion {
        VStack(alignment: .leading, spacing: 8) {
          if !thread.messages.isEmpty || !thread.quote.isEmpty || thread.writeBlocked != nil {
            ScrollView {
              LazyVStack(alignment: .leading, spacing: 14) {
                if !thread.quote.isEmpty {
                  passage(thread.quote)
                }
                if !thread.attached { Text("The passage has changed.").foregroundStyle(.secondary) }
                if thread.moreMessages == true {
                  Button("Show full discussion") { comments.leave("web") }
                }
                ForEach(thread.messages) { messageRow($0) }
                if let reason = thread.writeBlocked { Text(reason).foregroundStyle(.secondary) }
              }.frame(maxWidth: .infinity, alignment: .leading)
            }
            .scrollDismissesKeyboard(.interactively)
          }
          if let message = comments.failure { Text(message).font(.callout).foregroundStyle(.red) }
          if thread.canWrite { composer(for: thread) }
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
        }
        .onAppear { composing = thread.mode == "compose" && thread.canWrite && !UIAccessibility.isVoiceOverRunning }
      }
    }
  }
}
