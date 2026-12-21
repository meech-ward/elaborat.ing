import UIKit

/// Device controls are siblings of the editor, never children of its scroll view.
final class WorkspaceEdgeControls: UIView {
  var action: ((String) -> Void)?
  private let focus = UIButton(type: .system)
  private let insert = UIButton(type: .system)
  var canInsert = false
  private let mode = UIButton(type: .system)
  private let back = UIButton(type: .system)
  private let more = UIButton(type: .system)
  private let save = UIButton(type: .system)
  var canvas = false
  var showSave = false
  var saveEnabled = false
  var fileMenu: UIMenu? { didSet { more.menu = fileMenu } }
  var fullScreen = false
  var actions: [[String: Any]] = []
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
    mode.showsMenuAsPrimaryAction = true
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
      systemName: fullScreen ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right"
    )
    focus.accessibilityLabel = fullScreen ? "Exit full screen" : "Full screen"
    insert.isHidden = fullScreen || !canInsert
    back.isHidden = fullScreen || !canvas
    more.isHidden = fullScreen || !canvas
    save.isHidden = fullScreen || !canvas || !showSave
    save.isEnabled = saveEnabled
    let views = actions.filter { ($0["id"] as? String)?.hasPrefix("view:") == true }
    mode.isHidden = fullScreen || views.isEmpty
    let current = views.first { $0["checked"] as? Bool == true }
    let icon = canvas ? "pencil.tip.crop.circle" : "doc.richtext"
    mode.configuration?.image = UIImage(
      systemName: current?["id"] as? String == "view:source" ? "chevron.left.forwardslash.chevron.right" : icon
    )
    mode.accessibilityLabel = canvas ? "Drawing view" : "Document view"
    mode.accessibilityValue = current?["label"] as? String
    for button in [focus, mode, insert, back, more, save] {
      button.largeContentTitle = button.accessibilityLabel
    }
    mode.menu = UIMenu(
      children: views.compactMap { value in
        guard let id = value["id"] as? String, let title = value["label"] as? String else { return nil }
        return UIAction(title: title, state: value["checked"] as? Bool == true ? .on : .off) { [weak self] _ in
          self?.action?(id)
        }
      }
    )
    setNeedsLayout()
  }
  override func layoutSubviews() {
    super.layoutSubviews()
    let safe = safeAreaInsets
    let left = max(16, safe.left)
    let right = max(16, safe.right)
    let bottom: CGFloat = max(16, safe.bottom)
    focus.frame = CGRect(x: bounds.width - right - 48, y: bounds.height - bottom - 48, width: 48, height: 48)
    mode.frame = CGRect(x: left, y: bounds.height - bottom - 48, width: 48, height: 48)
    // In landscape the reading column is centered. Group the two editing
    // actions in the side gutter so Insert cannot cover the middle of a line.
    if bounds.width > bounds.height && mode.frame.minY - 56 >= safe.top + 8 {
      insert.frame = mode.frame.offsetBy(dx: 0, dy: -56)
    }
    else {
      insert.frame = CGRect(x: bounds.midX - 24, y: mode.frame.minY, width: 48, height: 48)
    }
    // The canvas hides system bars; keep floating circles clear of rounded
    // corners without reserving a full-height status/navigation bar.
    let top: CGFloat = 20
    back.frame = CGRect(x: max(20, left), y: top, width: 48, height: 48)
    more.frame = CGRect(x: bounds.width - max(20, right) - 48, y: top, width: 48, height: 48)
    save.frame = more.frame.offsetBy(dx: -56, dy: 0)
  }
  override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
    subviews.contains { !$0.isHidden && $0.frame.contains(point) }
  }
}
