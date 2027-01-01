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
  let canAttach: Bool?
  let writeBlocked, draft, draftKey: String?
  let moreMessages: Bool?
  let messages: [Message]
  var key: String { draftKey ?? scope.wire }
}

/// An uncertain send must be retried with its original identity and body,
/// even if a reply changes the thread while the sheet is open.
final class Comments: NSObject, ObservableObject, UISheetPresentationControllerDelegate {
  private struct Draft {
    let text: String
    let selection: NSRange

    init(_ text: String = "", selection: NSRange? = nil) {
      self.text = text
      self.selection = selection ?? NSRange(location: text.utf16.count, length: 0)
    }
  }

  private struct Submission {
    let id = UUID()
    let text: String
  }
  private let workspace: Workbench
  private weak var controller: UIViewController?
  // The state event can precede the command reply. Keep the composer until
  // both agree, then wait for UIKit to finish dismissing the sheet.
  private var receivedClose = false
  private var dismissing = false
  var blocksNavigation: Bool { discussion != nil || dismissing }
  private var submissions: [String: Submission] = [:]
  private var drafts: [String: Draft] = [:]
  @Published private(set) var discussion: Discussion?
  @Published private(set) var busy = false
  @Published private(set) var failure: String?
  @Published private(set) var retry = false
  @Published private(set) var expired = false
  @Published private(set) var text = ""
  var pendingReplyID: UUID? {
    guard retry, let discussion else { return nil }
    return submissions[discussion.key]?.id
  }

  var selection: NSRange {
    if let discussion, let draft = drafts[discussion.key] { return draft.selection }
    return NSRange(location: text.utf16.count, length: 0)
  }

  func edit(_ value: String, selection: NSRange, in scope: UUID) {
    guard let discussion, discussion.scope == scope, discussion.canWrite, !busy, !retry else { return }
    drafts[discussion.key] = Draft(value, selection: selection)
    if !text.utf8.elementsEqual(value.utf8) {
      text = value
      failure = nil
    }
  }

  init(workspace: Workbench) { self.workspace = workspace }

  func apply(_ next: Discussion?, in navigation: Navigation) {
    guard let next else {
      guard discussion != nil else { return }
      if busy {
        receivedClose = true
        return
      }
      if retry {
        keepReplyLocally()
        return
      }
      discussion = nil
      busy = false
      text = ""
      guard let controller else {
        navigation.discussionClosed()
        return
      }
      dismissing = true
      self.controller = nil
      controller.dismiss(animated: true) { [weak self, weak navigation] in
        self?.dismissing = false
        navigation?.discussionClosed()
      }
      return
    }
    receivedClose = false
    expired = false
    let previous = discussion
    discussion = next
    if previous?.scope != next.scope {
      busy = false
      failure = nil
      let attempt = submissions[next.key]
      retry = attempt != nil
      let retained = drafts[next.key] ?? Draft(next.draft ?? "")
      let draft = attempt.map { Draft($0.text) } ?? retained
      drafts[next.key] = draft
      text = draft.text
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
    busy = false
    retry = false
    discussion = nil
    controller?.dismiss(animated: false)
    controller = nil
    drafts.removeAll()
    submissions.removeAll()
    text = ""
  }

  // The thread can disappear while its reply is unconfirmed. The draft
  // and submission outlive this sheet and are keyed to the original thread.
  private func keepReplyLocally() {
    workspace.navigation?.cancelDiscussionLink()
    expired = true
    failure = "This discussion is no longer available. Your reply may have been sent."
  }

  func leave(_ action: String) {
    guard let discussion, !busy else { return }
    if expired, let navigation = workspace.navigation {
      navigation.cancelDiscussionLink()
      retry = false
      apply(nil, in: navigation)
      return
    }
    let draft = text
    var command = ["action": action]
    if CommentInput(draft).canTransferDraft {
      command["draft"] = draft
    }
    else if action == "web" || action == "attach" {
      failure = "Shorten your draft before opening the full discussion."
      return
    }
    // Close and Reveal need only the discussion identity. Keep an oversized
    // draft and its selection in this window until the discussion reopens.
    busy = true
    receivedClose = false
    let submission = submissions[discussion.key]?.id
    Task {
      do {
        _ = try await workspace.command("comment", scope: discussion.scope, command)
        guard self.discussion?.scope == discussion.scope, let navigation = workspace.navigation else { return }
        busy = false
        // Don't follow a queued link away from an unresolved submission.
        // Closing still lets the user reopen it offline and retry the same ID.
        if submission != nil || action == "web" || action == "attach" { navigation.cancelDiscussionLink() }
        retry = false
        if receivedClose { apply(nil, in: navigation) }
        // More actions hands the draft and any pending send to the full discussion.
        // Respect subsequent edits, cancellation and posting in that composer.
        if action == "web", drafts[discussion.key]?.text == draft, submissions[discussion.key]?.id == submission {
          drafts.removeValue(forKey: discussion.key)
          submissions.removeValue(forKey: discussion.key)
        }
      }
      catch {
        guard let current = self.discussion, current.scope == discussion.scope else { return }
        busy = false
        failure = error.localizedDescription
        if retry && (receivedClose || action == "close") {
          keepReplyLocally()
          if controller == nil { leave("close") }
          return
        }
        // A swipe already removed the sheet. Restore the draft and the error
        // if the editor could not accept it, just as Done would keep them open.
        if controller == nil, let navigation = workspace.navigation, navigation.presentedViewController == nil {
          apply(current, in: navigation)
        }
      }
    }
  }

  func post() {
    guard let discussion, !expired, !busy, discussion.canWrite, CommentInput(text).canPost else { return }
    let previous = submissions[discussion.key]
    let submission = previous ?? Submission(text: text)
    submissions[discussion.key] = submission
    receivedClose = false
    failure = nil
    busy = true
    Task {
      do {
        let reply = try await workspace.request(
          "comment",
          [
            "action": "send", "scope": discussion.scope.wire, "id": submission.id.wire, "body": submission.text,
          ],
          as: CommandResult.self
        )
        guard submissions[discussion.key]?.id == submission.id else { return }
        if !reply.ok {
          if reply.expired == true, self.discussion?.scope == discussion.scope {
            busy = false
            retry = true
            keepReplyLocally()
            return
          }
          // An offline retry says nothing about the original submission.
          if previous == nil, reply.notSubmitted == true { submissions.removeValue(forKey: discussion.key) }
          throw WorkspaceFailure.message(reply.error ?? "Couldn’t post this comment.")
        }
        submissions.removeValue(forKey: discussion.key)
        if drafts[discussion.key]?.text == submission.text { drafts.removeValue(forKey: discussion.key) }
        guard self.discussion?.key == discussion.key else { return }
        text = ""
        retry = false
        busy = false
        if receivedClose, let navigation = workspace.navigation { apply(nil, in: navigation) }
      }
      catch {
        guard self.discussion?.key == discussion.key else { return }
        busy = false
        retry = submissions[discussion.key] != nil
        failure = error.localizedDescription
      }
    }
  }
}

private struct CommentSheet: View {
  @ObservedObject var comments: Comments
  @FocusState private var composing: Bool
  @State private var copiedReplyID: UUID?

  @Environment(\.verticalSizeClass) private var heightClass
  @Environment(\.dynamicTypeSize) private var textSize

  private func passage(_ quote: String) -> some View {
    Text(quote)
      .font(.callout)
      .fixedSize(horizontal: false, vertical: true)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(12)
      .contentShape(Rectangle())
      .textSelection(.enabled)
      .accessibilityLabel("Quoted passage")
      .accessibilityValue(Text(verbatim: quote))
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
        Text(message.body)
          .frame(maxWidth: .infinity, minHeight: 44, alignment: .topLeading)
          .contentShape(Rectangle())
          .textSelection(.enabled)
      }
    }
  }

  // Keep the passage above the keyboard when large text fills a short window.
  private var composerLines: Int {
    if heightClass == .compact { return textSize.isAccessibilitySize ? 1 : 2 }
    return textSize.isAccessibilitySize ? 2 : 5
  }

  private func composer(for thread: Discussion) -> some View {
    let input = CommentInput(comments.text)
    let newComment = thread.mode == "compose"
    return VStack(alignment: .leading, spacing: 4) {
      HStack(alignment: .bottom, spacing: 4) {
        CommentField(comments: comments, scope: thread.scope, lines: composerLines)
          .id(thread.scope)
          .mask(Rectangle().padding(.vertical, CommentField.inset))
          .overlay(alignment: .leading) {
            if comments.text.isEmpty {
              Text(newComment ? "Write a comment…" : "Reply…")
                .foregroundStyle(Color(uiColor: .placeholderText))
                .lineLimit(1)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
            }
          }
          .padding(.leading, 16)
          .focused($composing)
          .onChange(of: composing) { comments.setComposing($0) }
          .disabled(comments.busy || comments.retry)
          .onChange(of: thread.canWrite) { writable in
            if !writable { composing = false }
          }
          .accessibilityIdentifier("comment-composer")
          .accessibilityLabel(newComment ? "Comment" : "Reply")
        if !comments.expired {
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
          .disabled(comments.busy || !thread.canWrite || !input.canPost)
        }
      }
      .padding(2)
      .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 24))
      if input.remaining < 0 {
        Text("^[\(-input.remaining) character](inflect: true) over the limit")
          .font(.footnote).foregroundStyle(.red)
        if !input.canTransferDraft {
          Text("This draft stays in this window until you shorten it.")
            .font(.footnote).foregroundStyle(.secondary)
        }
      }
      else if input.remaining <= 10_000 {
        Text("^[\(input.remaining) character](inflect: true) remaining").font(.footnote).foregroundStyle(.secondary)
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
                if !thread.attached {
                  Text("The passage has changed.").foregroundStyle(.secondary)
                  if !comments.expired, thread.canAttach == true {
                    Button("Attach to new text") { comments.leave("attach") }.disabled(comments.busy)
                  }
                }
                if !comments.expired, thread.moreMessages == true {
                  Button("Show full discussion") { comments.leave("web") }
                }
                ForEach(thread.messages) { messageRow($0) }
                if let reason = thread.writeBlocked { Text(reason).foregroundStyle(.secondary) }
              }.frame(maxWidth: .infinity, alignment: .leading)
            }
            .scrollDismissesKeyboard(.interactively)
          }
          if let message = comments.failure { Text(message).font(.callout).foregroundStyle(.red) }
          if thread.canWrite || !comments.text.isEmpty { composer(for: thread) }
          if let id = comments.pendingReplyID {
            let copied = copiedReplyID == id
            Button {
              UIPasteboard.general.string = comments.text
              copiedReplyID = id
            } label: {
              Label(copied ? "Reply copied" : "Copy reply", systemImage: copied ? "checkmark" : "doc.on.doc")
            }.frame(minHeight: 44)
          }
        }
        .padding(.horizontal)
        .padding(.vertical, heightClass == .compact ? 4 : 16)
        .navigationTitle(thread.mode == "compose" ? "New comment" : "Discussion")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            Button {
              comments.leave("close")
            } label: {
              Label("Close discussion", systemImage: "xmark").labelStyle(.iconOnly)
            }.disabled(comments.busy)
          }
          if !comments.expired {
            ToolbarItem(placement: .topBarTrailing) {
              Menu {
                if thread.canReveal { Button("Show passage") { comments.leave("reveal") } }
                Button("More actions") { comments.leave("web") }
              } label: {
                Label("Comment actions", systemImage: "ellipsis")
              }.disabled(comments.busy)
            }
          }
        }
        .onAppear { composing = thread.mode == "compose" && thread.canWrite && !UIAccessibility.isVoiceOverRunning }
      }
    }
  }
}
