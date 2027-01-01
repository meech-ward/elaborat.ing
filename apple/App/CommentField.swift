import SwiftUI
import UIKit

/// UITextView reports both the caret and selected ranges on every supported iOS version.
/// Restore once per discussion. Assigning a range on each redraw would interrupt marked text.
struct CommentField: UIViewRepresentable {
  static let inset: CGFloat = 12

  @ObservedObject var comments: Comments
  let scope: UUID
  let lines: Int

  func makeCoordinator() -> Coordinator { Coordinator(comments: comments, scope: scope) }

  func makeUIView(context: Context) -> UITextView {
    let view: UITextView
    if #available(iOS 26, *) {
      view = UITextView()
    }
    else {
      // On iOS 18, TextKit 2 can show only a caret for a very long paragraph.
      // Choose the layout engine before typing so the selection never moves.
      view = UITextView(usingTextLayoutManager: false)
    }
    view.font = .preferredFont(forTextStyle: .body)
    view.adjustsFontForContentSizeCategory = true
    view.backgroundColor = .clear
    view.textContainerInset = .zero
    view.contentInsetAdjustmentBehavior = .never
    view.contentInset = UIEdgeInsets(top: Self.inset, left: 0, bottom: Self.inset, right: 0)
    view.textContainer.lineFragmentPadding = 0
    view.text = comments.text
    view.selectedRange = comments.selection
    view.delegate = context.coordinator
    return view
  }

  func updateUIView(_ view: UITextView, context: Context) {
    let editable = context.environment.isEnabled && comments.discussion?.canWrite == true
    if view.isEditable != editable {
      view.isEditable = editable
      view.isSelectable = true
    }
    if !view.text.utf8.elementsEqual(comments.text.utf8), view.markedTextRange == nil {
      view.text = comments.text
      view.selectedRange = comments.selection
    }
  }

  func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
    guard let width = proposal.width, width.isFinite, let font = uiView.font else { return nil }
    let content = uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
    let textHeight = min(content.height, font.lineHeight * CGFloat(lines))
    return CGSize(width: width, height: max(44, ceil(textHeight) + 2 * Self.inset))
  }

  final class Coordinator: NSObject, UITextViewDelegate {
    let comments: Comments
    let scope: UUID

    init(comments: Comments, scope: UUID) {
      self.comments = comments
      self.scope = scope
    }

    func textViewDidChange(_ view: UITextView) {
      comments.edit(view.text, selection: view.selectedRange, in: scope)
    }

    func textViewDidChangeSelection(_ view: UITextView) {
      guard view.isFirstResponder else { return }
      comments.edit(view.text, selection: view.selectedRange, in: scope)
    }
  }
}
