import UIKit

/// Device controls are siblings of the editor, never children of its scroll view.
final class WorkspaceEdgeControls: UIView {
  var action: ((String) -> Void)?
  var documentDock: UIView? {
    didSet {
      oldValue?.removeFromSuperview()
      if let documentDock {
        addSubview(documentDock)
        for button in [focus, back, more, save, mode] { button.tintColor = .label }
      }
    }
  }
  var canvasLayout: ((CGRect, CGRect, CGRect, UIEdgeInsets) -> Void)?
  var pane: CGRect?
  var clearObstructions: ((CGRect, CGRect, UIRectEdge) -> CGRect)?
  private let focus = UIButton(type: .system)
  private let insert = UIButton(type: .system)
  var canInsert = false
  var typing = false
  private let mode = UIButton(type: .system)
  private let back = UIButton(type: .system)
  private let more = UIButton(type: .system)
  private let save = UIButton(type: .system)
  var canvas = false
  var showSave = false
  var saveEnabled = false
  var fileMenu: UIMenu? { didSet { more.menu = fileMenu } }
  // Hiding UIKit's side bar can change the safe area without changing
  // the pane. Keep Exit under the finger until the geometry changes.
  private var focusEntry: (area: CGRect, frame: CGRect)?
  var fullScreen = false {
    didSet {
      guard fullScreen != oldValue else { return }
      focusEntry = fullScreen && !isHidden && !focus.frame.isEmpty ? (controlArea, focus.frame) : nil
    }
  }
  struct Choice {
    let id: String
    let label: String
    let selected: Bool
  }
  var views: [Choice] = []
  private var shortcut: Choice? {
    guard views.count == 2, views.filter(\.selected).count == 1 else { return nil }
    return views.first { !$0.selected }
  }
  var available = false
  override init(frame: CGRect) {
    super.init(frame: frame)
    // The controls have fixed 48-point hit targets. Let UIKit magnify each
    // symbol on demand without letting it spill over the document.
    addInteraction(UILargeContentViewerInteraction())
    for button in [focus, mode, insert, back, more, save] {
      var configuration: UIButton.Configuration
      if #available(iOS 26.0, *) {
        configuration = .glass()
      }
      else {
        configuration = .tinted()
        configuration.background.visualEffect = UIBlurEffect(style: .systemMaterial)
      }
      configuration.cornerStyle = .capsule
      configuration.preferredSymbolConfigurationForImage = .init(pointSize: 18)
      button.configuration = configuration
      button.showsLargeContentViewer = true
      addSubview(button)
    }
    focus.addAction(UIAction { [weak self] _ in self?.action?("focus") }, for: .touchUpInside)
    insert.configuration?.image = UIImage(systemName: "plus")
    insert.accessibilityLabel = "Insert block"
    insert.addAction(UIAction { [weak self] _ in self?.action?("insert") }, for: .touchUpInside)
    mode.addAction(
      UIAction { [weak self] _ in
        guard let self, let shortcut else { return }
        action?(shortcut.id)
      },
      for: .touchUpInside
    )
    back.configuration?.image = UIImage(systemName: "chevron.backward")
    back.accessibilityLabel = "Back"
    back.addAction(UIAction { [weak self] _ in self?.action?("back") }, for: .touchUpInside)
    more.configuration?.image = UIImage(systemName: "ellipsis")
    more.accessibilityLabel = "File actions"
    more.showsMenuAsPrimaryAction = true
    save.configuration?.image = UIImage(systemName: "checkmark")
    save.accessibilityLabel = "Save"
    save.addAction(UIAction { [weak self] _ in self?.action?("save") }, for: .touchUpInside)
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
  func update() {
    isHidden = !available
    focus.configuration?.image = UIImage(
      systemName: fullScreen
        ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right"
    )
    focus.accessibilityLabel = fullScreen ? "Exit full screen" : "Full screen"
    focus.isHidden = typing && !fullScreen && !canvas
    insert.isHidden = fullScreen || !canInsert
    back.isHidden = fullScreen || !canvas
    more.isHidden = fullScreen || !canvas
    save.isHidden = fullScreen || !canvas || !showSave
    save.isEnabled = saveEnabled
    mode.isHidden = fullScreen || views.count < 2 || (!canvas && documentDock != nil)
    documentDock?.isHidden = fullScreen || canvas
    let identifier = canvas ? "Drawing view" : "Document view"
    mode.accessibilityIdentifier = identifier
    mode.accessibilityValue = views.first(where: \.selected)?.label
    if let shortcut {
      mode.menu = nil
      mode.showsMenuAsPrimaryAction = false
      mode.accessibilityLabel = "Show " + shortcut.label
      let symbol = shortcut.id == "view:source" ? "chevron.left.forwardslash.chevron.right" : "eye"
      mode.configuration?.image = UIImage(systemName: symbol)
    }
    else {
      mode.accessibilityLabel = identifier
      mode.configuration?.image = UIImage(systemName: "rectangle.split.2x1")
      mode.menu = UIMenu(
        children: views.map { choice in
          UIAction(title: choice.label, state: choice.selected ? .on : .off) { [weak self] _ in
            self?.action?(choice.id)
          }
        }
      )
      mode.showsMenuAsPrimaryAction = true
    }
    for button in [focus, mode, insert, back, more, save] {
      button.largeContentTitle = button.accessibilityLabel
    }
    setNeedsLayout()
  }
  private var controlArea: CGRect {
    let area = bounds.intersection(pane ?? bounds)
    // A tiled iPad detail can extend behind the translucent sidebar. Inset
    // and centre controls in the visible pane, using the same gutter on both sides.
    guard traitCollection.userInterfaceIdiom == .pad, !canvas else { return area }
    let safe = safeAreaInsets
    let visible = bounds.inset(by: UIEdgeInsets(top: 0, left: safe.left, bottom: 0, right: safe.right))
    let detail = area.intersection(visible)
    return detail.isEmpty ? area : detail
  }
  private var buttonBottom: CGFloat {
    if documentDock != nil {
      return min(controlArea.maxY - 14, bounds.maxY - max(14, safeAreaInsets.bottom - 20))
    }
    return min(controlArea.maxY - 16, bounds.maxY - safeAreaInsets.bottom)
  }

  // A docked keyboard shortens the controls without changing the reading column.
  private var wideColumn: Bool {
    let column = pane ?? bounds
    return controlArea.width > column.height
  }

  var needsInsertInBar: Bool {
    let top = max(controlArea.minY, safeAreaInsets.top)
    return wideColumn && buttonBottom - 48 - 56 < top + 8
  }

  // In a floating iPad window, the system's window controls briefly cover
  // the top leading corner during a resize. Leave one button slot for them.
  private var windowControlsWidth: CGFloat {
    guard #available(iOS 26, *), traitCollection.userInterfaceIdiom == .pad,
      let window, let screen = window.windowScene?.screen
    else { return 0 }
    let frame = window.convert(window.bounds, to: screen.coordinateSpace)
    return frame.size == screen.bounds.size ? 0 : 56
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let safe = safeAreaInsets
    let area = controlArea
    guard !area.isEmpty else { return }
    func place(x: CGFloat, y: CGFloat, edge: UIRectEdge) -> CGRect {
      let frame = CGRect(x: x, y: y, width: 48, height: 48)
      return clearObstructions?(frame, area, edge) ?? frame
    }
    let left = max(area.minX + 16, safe.left)
    let right = min(area.maxX - 16, bounds.maxX - safe.right)
    let bottom = buttonBottom
    // The canvas reserves each lower corner beside its centered tool strip.
    // Applying the side bar's inset here would put Full screen over More tools.
    let lowerLeft = canvas && documentDock == nil ? area.minX + 16 : left
    let lowerRight = canvas ? area.maxX - 16 : right
    if let focusEntry, focusEntry.area == area {
      focus.frame = place(x: focusEntry.frame.minX, y: focusEntry.frame.minY, edge: .bottom)
    }
    else {
      focus.frame = place(x: lowerRight - 48, y: bottom - 48, edge: .bottom)
    }
    if let documentDock {
      let rightEdge = min(area.maxX - 14, bounds.maxX - safe.right)
      let leftEdge = max(area.minX + 14, safe.left)
      var exit = CGRect(x: rightEdge - 52, y: bottom - 52, width: 52, height: 52)
      if let focusEntry, focusEntry.area == area { exit = focusEntry.frame }
      focus.frame = clearObstructions?(exit, area, .bottom) ?? exit
      let width = min(documentDock.intrinsicContentSize.width, max(0, rightEdge - leftEdge - 60))
      // A horizontal group extends into the centred text column in a wide
      // reading pane. Stack vertically when the side gutter has enough room.
      let vertical = wideColumn && !typing && width > 52 && bottom - width >= max(safe.top, area.minY) + 16
      let size = vertical ? CGSize(width: 52, height: width) : CGSize(width: width, height: 52)
      let frame = CGRect(origin: CGPoint(x: leftEdge, y: bottom - size.height), size: size)
      documentDock.frame = clearObstructions?(frame, area, .bottom) ?? frame
    }
    mode.frame = place(x: lowerLeft, y: bottom - 48, edge: .bottom)
    // In landscape the reading column is centered. Group the two editing
    // actions in the side gutter so Insert cannot cover the middle of a line.
    if wideColumn && !needsInsertInBar {
      insert.frame = place(x: left, y: mode.frame.minY - 56, edge: .bottom)
    }
    else {
      insert.frame = place(x: area.midX - 24, y: bottom - 48, edge: .bottom)
    }
    // The canvas hides system bars; keep floating circles clear of rounded
    // corners without reserving a full-height status/navigation bar.
    let top = area.minY + 20
    back.frame = place(x: max(area.minX + 20 + windowControlsWidth, left), y: top, edge: .top)
    more.frame = place(x: min(area.maxX - 20, right) - 48, y: top, edge: .top)
    save.frame = place(x: more.frame.minX - 56, y: top, edge: .top)
    if canvas { canvasLayout?(area, back.frame, focus.frame, safe) }
  }
  override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
    subviews.contains { !$0.isHidden && $0.point(inside: $0.convert(point, from: self), with: event) }
  }
}
