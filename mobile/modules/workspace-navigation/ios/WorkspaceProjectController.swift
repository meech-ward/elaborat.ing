import UIKit

/// A real project destination, independent of the persistent editor view.
final class WorkspaceProjectController: UITableViewController, UISearchResultsUpdating {
  var action: (([String: Any]) -> Void)?
  private var rows: [[String: Any]] = []
  private var folder = ""
  private var hasMore = false
  private var busy = false
  private var applyingState = false
  private var identity = ""
  private var pendingOffset: CGPoint?
  private var offsets: [String: CGPoint] = [:]
  private let search = UISearchController(searchResultsController: nil)

  init() { super.init(style: .plain) }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
  override func viewDidLoad() {
    super.viewDidLoad()
    tableView.keyboardDismissMode = .onDrag
    tableView.rowHeight = UITableView.automaticDimension
    tableView.estimatedRowHeight = 60
    tableView.accessibilityLabel = "Project files and folders"
    search.obscuresBackgroundDuringPresentation = false
    search.searchBar.placeholder = "Search project files"
    search.searchResultsUpdater = self
    navigationItem.searchController = search
    navigationItem.hidesSearchBarWhenScrolling = true
    if #available(iOS 26.0, *) {
      navigationItem.preferredSearchBarPlacement = .integratedButton
      tableView.topEdgeEffect.style = .soft
    }
    navigationItem.backButtonDisplayMode = .minimal
    definesPresentationContext = true
  }
  func update(_ data: [String: Any]) {
    loadViewIfNeeded()
    let project = data["projectId"] as? String ?? ""
    let nextFolder = data["folder"] as? String ?? ""
    let query = data["query"] as? String ?? ""
    let nextIdentity = project + ":" + nextFolder + ":" + query
    if nextIdentity != identity {
      offsets[identity] = tableView.contentOffset
      identity = nextIdentity
      pendingOffset = offsets[identity] ?? CGPoint(x: 0, y: -tableView.adjustedContentInset.top)
    }
    let previousRows = rows as NSArray
    rows = data["rows"] as? [[String: Any]] ?? []
    folder = nextFolder
    title = folder.isEmpty ? (data["title"] as? String ?? "Project") : folder.components(separatedBy: "/").last
    busy = data["busy"] as? Bool ?? false
    hasMore = rows.count < (data["total"] as? Int ?? 0)
    if !search.isActive && search.searchBar.text != query {
      applyingState = true
      search.searchBar.text = query
      applyingState = false
    }
    let notice = UILabel()
    notice.text = data["error"] as? String ?? (busy ? "Loading files…" : rows.isEmpty ? "No files in this folder." : nil)
    notice.textColor = .secondaryLabel
    notice.font = .preferredFont(forTextStyle: .body)
    notice.numberOfLines = 0
    notice.textAlignment = .center
    if #available(iOS 17.0, *) {
      tableView.backgroundView = nil
      if rows.isEmpty {
        let error = data["error"] as? String
        var configuration = busy ? UIContentUnavailableConfiguration.loading() : UIContentUnavailableConfiguration.empty()
        configuration.text = busy ? "Loading files…" : error == nil ? "No files in this folder" : "Couldn’t open project"
        configuration.secondaryText = error
        if error != nil {
          configuration.button.title = "Try again"
          configuration.buttonProperties.primaryAction = UIAction { [weak self] _ in self?.action?(["action": "reload"]) }
        }
        contentUnavailableConfiguration = configuration
      } else { contentUnavailableConfiguration = nil }
    } else { tableView.backgroundView = rows.isEmpty ? notice : nil }
    if !previousRows.isEqual(to: rows) || tableView.numberOfRows(inSection: 0) != rows.count + (hasMore ? 1 : 0) {
      tableView.reloadData()
    }
    if !busy, let offset = pendingOffset {
      tableView.layoutIfNeeded()
      tableView.setContentOffset(offset, animated: false)
      pendingOffset = nil
    }
  }
  override func viewWillAppear(_ animated: Bool) {
    super.viewWillAppear(animated)
    if let offset = offsets[identity] { tableView.setContentOffset(offset, animated: false) }
  }
  override func viewWillDisappear(_ animated: Bool) {
    offsets[identity] = tableView.contentOffset
    super.viewWillDisappear(animated)
  }
  func updateSearchResults(for searchController: UISearchController) {
    guard !applyingState else { return }
    action?(["action": "projectSearch", "id": searchController.searchBar.text ?? ""])
  }
  override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int { rows.count + (hasMore ? 1 : 0) }
  override func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
    let cell = tableView.dequeueReusableCell(withIdentifier: "file") ?? UITableViewCell(style: .subtitle, reuseIdentifier: "file")
    var content = cell.defaultContentConfiguration()
    content.textProperties.font = .preferredFont(forTextStyle: .body)
    content.textProperties.numberOfLines = 0
    if indexPath.row == rows.count {
      content.text = busy ? "Loading files…" : "Load more files"
      content.image = UIImage(systemName: "ellipsis")
      cell.accessoryType = .none
    } else {
      let row = rows[indexPath.row]
      let path = row["path"] as? String ?? ""
      let kind = row["kind"] as? String ?? "text"
      content.text = path.components(separatedBy: "/").last
      content.secondaryText = search.isActive ? path : nil
      content.image = UIImage(systemName: ["folder": "folder", "note": "doc.text", "diagram": "point.3.connected.trianglepath.dotted", "drawing": "pencil.tip.crop.circle", "image": "photo"][kind] ?? "doc")
      cell.accessoryType = .disclosureIndicator
    }
    cell.contentConfiguration = content
    return cell
  }
  override func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
    tableView.deselectRow(at: indexPath, animated: true)
    if indexPath.row == rows.count { action?(["action": "moreFiles"]); return }
    guard let path = rows[indexPath.row]["path"] as? String else { return }
    search.searchBar.resignFirstResponder()
    if rows[indexPath.row]["kind"] as? String == "folder" { search.isActive = false }
    action?(["action": "openFile", "id": path])
  }
}
