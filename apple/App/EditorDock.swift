import UIKit

/// A single material behind the reading actions. The editor owns scrolling,
/// selection, and history. The dock only sends commands for the current scope.
final class EditorDock: UIVisualEffectView {
  private let stack = UIStackView()
  private let mode = UIButton(type: .system)
  private let comments = UIButton(type: .system)
  let share = UIButton(type: .system)
  private let undo = UIButton(type: .system)
  private let redo = UIButton(type: .system)
  private let insert = UIButton(type: .system)
  private var destination: String?
  var send: ((String) -> Void)?

  init() {
    if #available(iOS 26, *) {
      super.init(effect: UIGlassEffect())
    }
    else {
      super.init(effect: UIBlurEffect(style: .systemMaterial))
    }
    clipsToBounds = true
    layer.cornerCurve = .continuous
    tintColor = .label
    stack.distribution = .fillEqually
    contentView.addSubview(stack)
    for button in [mode, comments, share, undo, redo, insert] {
      var style = UIButton.Configuration.plain()
      style.preferredSymbolConfigurationForImage = .init(pointSize: 18, weight: .medium)
      style.contentInsets = .zero
      button.configuration = style
      button.showsLargeContentViewer = true
    }
    mode.accessibilityIdentifier = "Document view"
    mode.addAction(
      UIAction { [weak self] _ in
        if let self, let destination { send?(destination) }
      },
      for: .touchUpInside
    )
    share.showsMenuAsPrimaryAction = true
    configure(share, "Share", "square.and.arrow.up")
    configure(comments, "Comments", "bubble.left.and.bubble.right", "comments")
    configure(undo, "Undo", "arrow.uturn.backward", "undo")
    configure(redo, "Redo", "arrow.uturn.forward", "redo")
    configure(insert, "Insert block", "plus", "insert")
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  private func configure(_ button: UIButton, _ title: String, _ image: String, _ id: String? = nil) {
    button.accessibilityLabel = title
    button.largeContentTitle = title
    button.configuration?.image = UIImage(systemName: image)
    if let id {
      button.addAction(UIAction { [weak self] _ in self?.send?(id) }, for: .touchUpInside)
    }
  }

  func apply(_ state: DocumentState, shareMenu: UIMenu?, editing: Bool, insertInBar: Bool) {
    let choices = state.actions.filter { $0.id.hasPrefix("view:") }
    let next = choices.first { $0.checked != true }
    destination = next?.id
    mode.accessibilityValue = choices.first { $0.checked == true }?.label
    if let next {
      configure(
        mode,
        "Show " + next.label,
        next.id == "view:source" ? "chevron.left.forwardslash.chevron.right" : "eye"
      )
    }
    mode.menu =
      choices.count > 2
      ? UIMenu(
        children: choices.map { choice in
          UIAction(title: choice.label, state: choice.checked == true ? .on : .off) { [weak self] _ in
            self?.send?(choice.id)
          }
        }
      ) : nil
    mode.showsMenuAsPrimaryAction = mode.menu != nil
    share.menu = shareMenu
    // A short landscape viewport moves the entire editing group into the
    // bar. Rebuild from the state, not animated isHidden values mid-rotation.
    var visible: [UIButton] = []
    if !editing {
      if next != nil { visible.append(mode) }
      if state.actions.contains(where: { $0.id == "comments" && $0.disabled != true }) { visible.append(comments) }
      if shareMenu != nil { visible.append(share) }
    }
    else if !insertInBar {
      if state.editingHistory == true { visible += [undo, redo] }
      if state.canInsert == true { visible.append(insert) }
    }
    guard stack.arrangedSubviews != visible else { return }
    for previous in stack.arrangedSubviews { previous.removeFromSuperview() }
    for button in visible { stack.addArrangedSubview(button) }
    invalidateIntrinsicContentSize()
    setNeedsLayout()
  }

  override var intrinsicContentSize: CGSize {
    let count = stack.arrangedSubviews.count
    return CGSize(width: count == 0 ? 0 : 8 + 48 * count, height: 52)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let vertical = bounds.height > bounds.width && bounds.width > 0
    layer.cornerRadius = min(bounds.width, bounds.height) / 2
    stack.axis = vertical ? .vertical : .horizontal
    stack.frame = vertical ? bounds.insetBy(dx: 0, dy: 4) : bounds.insetBy(dx: 4, dy: 0)
  }
}
