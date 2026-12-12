import UIKit

/// UIKit owns search presentation, menus and text-entry alerts. No overlay imitation.
final class WorkspaceLibraryControls: NSObject, UISearchResultsUpdating, UISearchControllerDelegate {
  var action: (([String: Any]) -> Void)?
  let search = UISearchController(searchResultsController: nil)
  private weak var controller: UIViewController?
  private var configured = false
  private var applyingState = false

  func install(on controller: UIViewController, data: [String: Any]) {
    self.controller = controller
    if !configured {
      configured = true
      search.obscuresBackgroundDuringPresentation = false
      search.searchBar.placeholder = "Search projects"
      search.searchResultsUpdater = self
      search.delegate = self
      controller.definesPresentationContext = true
    }
    let account = data["account"] as? Bool ?? false
    controller.navigationItem.searchController = account ? search : nil
    if #available(iOS 26.0, *) { controller.navigationItem.preferredSearchBarPlacement = .integratedButton }
    controller.navigationItem.hidesSearchBarWhenScrolling = true
    let query = data["query"] as? String ?? ""
    if !search.isActive && search.searchBar.text != query {
      applyingState = true
      search.searchBar.text = query
      applyingState = false
    }
    var items: [UIMenuElement] = []
    if account {
      items.append(UIAction(title: "New project", image: UIImage(systemName: "plus")) { [weak self] _ in self?.createProject() })
      items.append(UIAction(title: "Manage projects", image: UIImage(systemName: "folder.badge.gearshape")) { [weak self] _ in self?.action?(["action": "manageProjects"]) })
    }
    items.append(UIAction(title: "Open workspace link", image: UIImage(systemName: "link")) { [weak self] _ in self?.openLink() })
    items.append(UIAction(title: "Reload", image: UIImage(systemName: "arrow.clockwise")) { [weak self] _ in self?.action?(["action": "reload"]) })
    let menu = UIBarButtonItem(image: UIImage(systemName: "ellipsis"), menu: UIMenu(children: items))
    menu.accessibilityLabel = "Project actions"
    var buttons = [menu]
    if #unavailable(iOS 26.0), account {
      controller.navigationItem.searchController = search.isActive ? search : nil
      let find = UIBarButtonItem(image: UIImage(systemName: "magnifyingglass"), primaryAction: UIAction { [weak self] _ in
        guard let self else { return }
        self.controller?.navigationItem.searchController = self.search
        self.search.isActive = true
      })
      find.accessibilityLabel = "Search projects"
      buttons.insert(find, at: 0)
    }
    let categories = data["categories"] as? [[String: String]] ?? []
    if account && !categories.isEmpty {
      let selected = data["category"] as? String ?? ""
      let choices = [["id": "", "name": "All projects"]] + categories
      let entries = choices.map { category in
        UIAction(title: category["name"] ?? "", state: category["id"] == selected ? .on : .off) { [weak self] _ in
          self?.action?(["action": "category", "id": category["id"] ?? ""])
        }
      }
      let filter = UIBarButtonItem(image: UIImage(systemName: selected.isEmpty ? "line.3.horizontal.decrease" : "line.3.horizontal.decrease.circle.fill"), menu: UIMenu(title: "Categories", children: entries))
      filter.accessibilityLabel = "Filter projects by category"
      buttons.append(filter)
    }
    controller.navigationItem.rightBarButtonItems = buttons
  }
  func updateSearchResults(for searchController: UISearchController) {
    guard !applyingState else { return }
    action?(["action": "searchProjects", "id": searchController.searchBar.text ?? ""])
  }
  private func createProject() {
    let alert = UIAlertController(title: "New project", message: nil, preferredStyle: .alert)
    alert.addTextField { $0.placeholder = "Project title"; $0.autocapitalizationType = .sentences }
    alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
    alert.addAction(UIAlertAction(title: "Create", style: .default) { [weak self, weak alert] _ in
      self?.action?(["action": "createProject", "id": alert?.textFields?.first?.text ?? ""])
    })
    controller?.present(alert, animated: true)
  }
  func didDismissSearchController(_ searchController: UISearchController) {
    if #unavailable(iOS 26.0) { controller?.navigationItem.searchController = nil }
    controller?.view.setNeedsLayout()
  }
  func openLink(on presenter: UIViewController? = nil) {
    let alert = UIAlertController(title: "Open workspace link", message: nil, preferredStyle: .alert)
    alert.addTextField { $0.placeholder = "Workspace link"; $0.keyboardType = .URL; $0.autocapitalizationType = .none; $0.autocorrectionType = .no }
    alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
    alert.addAction(UIAlertAction(title: "Open", style: .default) { [weak self, weak alert] _ in
      self?.action?(["action": "openLink", "id": alert?.textFields?.first?.text ?? ""])
    })
    (presenter ?? controller)?.present(alert, animated: true)
  }
}
