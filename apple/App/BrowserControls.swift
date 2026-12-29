import UIKit

/// A sibling of the table, so rubber-banding, search and Dynamic Type never move the buttons with a row.
final class BrowserControls: UIView {
  let search = UIButton(type: .system)
  let create = UIButton(type: .system)

  init(in parent: UIView, table: UITableView, searchLabel: String, createLabel: String) {
    super.init(frame: parent.bounds)
    autoresizingMask = [.flexibleWidth, .flexibleHeight]
    parent.addSubview(self)
    table.contentInset.bottom = 84
    if #available(iOS 26, *) {
      table.topEdgeEffect.style = .soft
      table.bottomEdgeEffect.style = .soft
    }
    for (button, label, name) in [(search, searchLabel, "magnifyingglass"), (create, createLabel, "square.and.pencil")]
    {
      var style: UIButton.Configuration
      if #available(iOS 26, *) {
        style = .glass()
      }
      else {
        style = .tinted()
        style.background.visualEffect = UIBlurEffect(style: .systemMaterial)
      }
      style.cornerStyle = .capsule
      style.image = UIImage(systemName: name)
      style.preferredSymbolConfigurationForImage = .init(pointSize: 20, weight: .medium)
      button.tintColor = .label
      button.configuration = style
      button.accessibilityLabel = label
      button.showsLargeContentViewer = true
      button.largeContentTitle = label
      addSubview(button)
    }
    addInteraction(UILargeContentViewerInteraction())
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override func layoutSubviews() {
    super.layoutSubviews()
    let safe = safeAreaInsets
    let gap: CGFloat = traitCollection.verticalSizeClass == .compact ? 12 : 14
    let bottom = bounds.maxY - max(gap, safe.bottom - 20)
    search.frame = CGRect(x: max(safe.left, gap), y: bottom - 52, width: 52, height: 52)
    create.frame = CGRect(x: bounds.width - max(safe.right, gap) - 52, y: bottom - 52, width: 52, height: 52)
  }

  override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
    subviews.contains { !$0.isHidden && $0.frame.contains(point) }
  }
}

final class BrowserHeading: UIStackView {
  let label = UILabel()

  init(_ title: String) {
    super.init(frame: .zero)
    axis = .horizontal
    alignment = .center
    isLayoutMarginsRelativeArrangement = true
    directionalLayoutMargins = .init(top: 0, leading: 2, bottom: 0, trailing: 0)
    label.font = .preferredFont(forTextStyle: .headline)
    label.adjustsFontForContentSizeCategory = true
    label.numberOfLines = 0
    label.text = title
    label.accessibilityTraits = .header
    addArrangedSubview(label)
  }

  @available(*, unavailable)
  required init(coder: NSCoder) { fatalError() }

  @discardableResult func addButton(_ name: String, image: String) -> UIButton {
    let button = UIButton(type: .system)
    button.accessibilityLabel = name
    button.tintColor = .secondaryLabel
    button.setImage(
      UIImage(systemName: image, withConfiguration: UIImage.SymbolConfiguration(pointSize: 16, weight: .medium)),
      for: .normal
    )
    button.widthAnchor.constraint(equalToConstant: 44).isActive = true
    button.heightAnchor.constraint(equalToConstant: 44).isActive = true
    addArrangedSubview(button)
    return button
  }
}
