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
    let image = UIImage(systemName: symbol)
    self.init(image: image, menu: menu)
    accessibilityLabel = label
    menuRepresentation = UIMenu(title: label, image: image, children: menu.children)
  }
}
