import UIKit

/// VoiceOver reads the save status with the filename, even when only one
/// line fits in a compact navigation bar.
final class DocumentTitle: UIStackView {
  var showDetails: (() -> Void)?

  override func accessibilityActivate() -> Bool {
    showDetails?()
    return showDetails != nil
  }

  @objc private func pressed() { showDetails?() }

  private var title = ""
  private let name = UILabel()
  private let status = UILabel()

  override init(frame: CGRect) {
    super.init(frame: frame)
    axis = .vertical
    alignment = .center
    isAccessibilityElement = true
    accessibilityTraits = [.header, .button]
    accessibilityHint = "Show save status"
    addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(pressed)))
    for label in [name, status] {
      label.adjustsFontForContentSizeCategory = true
      label.lineBreakMode = .byTruncatingMiddle
      label.isAccessibilityElement = false
      label.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
      addArrangedSubview(label)
    }
    name.font = .preferredFont(forTextStyle: .subheadline)
    status.font = .preferredFont(forTextStyle: .caption2)
    status.textColor = .secondaryLabel
  }

  @available(*, unavailable)
  required init(coder: NSCoder) { fatalError() }

  func apply(_ document: DocumentState) {
    title = document.title
    status.text = document.status
    accessibilityLabel = [document.title, document.status].compactMap(\.self).filter { !$0.isEmpty }.joined(
      separator: ", "
    )
    updateStatusVisibility()
  }

  override func layoutSubviews() {
    updateStatusVisibility()
    super.layoutSubviews()
  }

  private func updateStatusVisibility() {
    let hide =
      traitCollection.verticalSizeClass == .compact
      || traitCollection.preferredContentSizeCategory.isAccessibilityCategory
      || status.text?.isEmpty != false || name.font.lineHeight + status.font.lineHeight > 44
    if status.isHidden != hide { status.isHidden = hide }
    // Put the warning first so a long filename cannot crowd it off the bar.
    let text: String
    if hide, let value = status.text, !value.isEmpty, value != "Synced", value != "Saved locally" {
      text = value + " · " + title
    }
    else {
      text = title
    }
    if name.text != text { name.text = text }
  }
}
