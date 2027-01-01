import UIKit

extension UIBarButtonItem {
  // The Duo can move an icon into More when the keyboard shortens the
  // side toolbar. UIKit reads the menu title separately from the VoiceOver label.
  convenience init(label: String, symbol: String, enabled: Bool = true, handler: @escaping UIActionHandler) {
    let image = UIImage(systemName: symbol)
    let action = UIAction(title: label, image: image, attributes: enabled ? [] : .disabled, handler: handler)
    self.init(image: image, primaryAction: action)
    accessibilityLabel = label
    isEnabled = enabled
    menuRepresentation = action
  }

  convenience init(label: String, symbol: String, menu: UIMenu) {
    self.init(image: UIImage(systemName: symbol), menu: nil)
    accessibilityLabel = label
    updateMenu(menu)
  }

  func updateMenu(_ content: UIMenu) {
    menu = content
    menuRepresentation = UIMenu(title: accessibilityLabel ?? content.title, image: image, children: content.children)
  }
}
