import UIKit

/// Moving a navigation item to a different bar dismisses its search controller.
/// Preserve the filter without treating that UIKit dismissal as the user tapping Cancel.
@MainActor
final class SearchTransfer {
  private var text: String?
  private var editing = false
  var pending: Bool { text != nil }

  func capture(_ search: UISearchController) {
    guard !pending, search.isActive else { return }
    text = search.searchBar.text ?? ""
    editing = search.searchBar.searchTextField.isFirstResponder
  }

  func reset() {
    text = nil
    editing = false
  }

  // UIKit can finish dismissal either before or after viewDidAppear.
  // Wait for both events so a late dismissal cannot clear the restored filter.
  func restoreIfReady(_ search: UISearchController) {
    guard let text, !search.isBeingDismissed else { return }
    search.searchBar.text = text
    UIView.performWithoutAnimation { search.isActive = true }
    if editing { search.searchBar.becomeFirstResponder() }
    reset()
  }
}

/// A real project destination, independent of the persistent editor view.
final class WorkspaceProjectController: UITableViewController, UISearchResultsUpdating, UISearchControllerDelegate {
  struct Row: Equatable {
    let path: String
    let kind: String
  }

  struct Listing {
    let title, folder, query: String
    let rows: [Row]
    let total: Int
    let createKey: String
    let canManage, busy: Bool
    let error: String?
    var emptyMessage: String? = nil
  }

  enum Action {
    case open(String)
    case search(String)
    case more
    case reload
    case create(key: String, folder: String, kind: String, name: String)
  }

  var action: ((Action) -> Void)?
  var itemMenu: ((String, Bool) -> UIMenu?)?
  var importDocument: (() -> Void)?
  // The Swift host presents the creation menu outside of the scrolling table.
  var presentCreation: ((UIMenu?, Bool) -> Void)?
  private var canManage = false
  private var rows: [Row] = []
  private var openPath: String?
  private var sidebar = false

  func showSelection(_ path: String?, inSidebar: Bool) {
    guard path != openPath || sidebar != inSidebar else { return }
    openPath = path
    sidebar = inSidebar
    guard isViewLoaded else { return }
    for index in tableView.indexPathsForVisibleRows ?? [] where rows.indices.contains(index.row) {
      if let cell = tableView.cellForRow(at: index) {
        mark(cell, row: rows[index.row])
      }
    }
  }

  private func mark(_ cell: UITableViewCell, row: Row) {
    let current = openPath == row.path
    let pushes = !sidebar || row.kind == "folder"
    cell.accessoryType = current ? .checkmark : (pushes ? .disclosureIndicator : .none)
    if current {
      cell.accessibilityTraits.insert(.selected)
    }
    else {
      cell.accessibilityTraits.remove(.selected)
    }
  }
  private var folder = ""
  private var createKey = ""
  private var hasMore = false
  private var busy = false
  private var error: String?
  private var emptyMessage: String?
  private var query = ""
  private var hasQuery: Bool { !query.isEmpty }
  private var applyingState = false
  private var visible = false
  private var measuredHeights = [String: CGFloat]()
  private struct Position {
    let distance: CGFloat
    var path: String?
    var offset: CGFloat = 0
  }

  private var unfilteredScroll = Position(distance: 0)
  private var unfilteredHeights = [String: CGFloat]()
  private var pendingScroll: Position? = Position(distance: 0)
  private let search = UISearchController(searchResultsController: nil)
  private let transfer = SearchTransfer()

  func prepareForColumnChange() {
    transfer.capture(search)
  }

  init() { super.init(style: .plain) }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
  override func viewDidLoad() {
    super.viewDidLoad()
    tableView.keyboardDismissMode = .onDrag
    tableView.rowHeight = UITableView.automaticDimension
    tableView.estimatedRowHeight = 44
    tableView.accessibilityLabel = "Project files and folders"
    search.obscuresBackgroundDuringPresentation = false
    search.searchBar.placeholder = "Search project files"
    search.searchResultsUpdater = self
    search.delegate = self
    navigationItem.hidesSearchBarWhenScrolling = true
    if #available(iOS 26.0, *) {
      if presentCreation == nil {
        navigationItem.searchController = search
        navigationItem.preferredSearchBarPlacement = .integratedButton
      }
      tableView.topEdgeEffect.style = .soft
    }
    navigationItem.backButtonDisplayMode = .minimal
    definesPresentationContext = true
  }
  private lazy var searchButton: UIBarButtonItem = {
    let button = UIBarButtonItem(
      image: UIImage(systemName: "magnifyingglass"),
      primaryAction: UIAction { [weak self] _ in
        guard let self else { return }
        self.navigationItem.hidesSearchBarWhenScrolling = false
        self.navigationItem.searchController = self.search
        self.updateButtons()
        self.navigationController?.navigationBar.layoutIfNeeded()
        self.search.searchBar.becomeFirstResponder()
      }
    )
    button.accessibilityLabel = "Search"
    return button
  }()

  private func updateButtons() {
    if let presentCreation {
      presentCreation(createKey.isEmpty ? nil : addButton.menu, !busy)
      return
    }
    var items = createKey.isEmpty ? [] : [addButton]
    if #unavailable(iOS 26.0), navigationItem.searchController == nil { items.append(searchButton) }
    navigationItem.rightBarButtonItems = items
    addButton.isEnabled = !busy
  }

  func didPresentSearchController(_ searchController: UISearchController) {
    if !transfer.pending { searchController.searchBar.becomeFirstResponder() }
  }

  func didDismissSearchController(_ searchController: UISearchController) {
    guard visible else { return }
    if transfer.pending {
      transfer.restoreIfReady(search)
      return
    }
    if #unavailable(iOS 26.0) {
      navigationItem.searchController = nil
      updateButtons()
    }
    if hasQuery { action?(.search("")) }
  }

  private func prompt(_ kind: String, title: String) {
    guard !busy, !createKey.isEmpty else { return }
    let key = createKey
    let directory = folder
    let alert = UIAlertController(title: title, message: nil, preferredStyle: .alert)
    alert.addTextField { field in
      field.placeholder = "Name"
      field.autocapitalizationType = .sentences
      field.autocorrectionType = .no
    }
    alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
    let create = UIAlertAction(title: "Create", style: .default) { [weak self, weak alert] _ in
      guard let self, let name = alert?.textFields?.first?.text else { return }
      self.action?(.create(key: key, folder: directory, kind: kind, name: name))
    }
    alert.addAction(create)
    alert.preferredAction = create
    present(alert, animated: true)
  }

  private lazy var addButton = makeAddButton()

  private func makeAddButton() -> UIBarButtonItem {
    let entries = [
      ("mdx", "New note", "doc.text"), ("drawing", "New drawing", "pencil.tip.crop.circle"),
      ("diagram", "New diagram", "point.3.connected.trianglepath.dotted"),
      ("folder", "New folder", "folder.badge.plus"),
    ]
    var actions = entries.map { kind, title, image in
      UIAction(title: title, image: UIImage(systemName: image)) { [weak self] _ in self?.prompt(kind, title: title) }
    }
    if canManage, let importDocument {
      actions.append(
        UIAction(title: "Import from Files", image: UIImage(systemName: "square.and.arrow.down")) { _ in
          importDocument()
        }
      )
    }
    let button = UIBarButtonItem(image: UIImage(systemName: "plus"), menu: UIMenu(children: actions))
    button.accessibilityLabel = "Add to project"
    return button
  }

  func update(_ data: Listing) {
    loadViewIfNeeded()
    let nextFolder = data.folder
    let nextQuery = data.query
    let nextRows = data.rows
    let rowsChanged = rows != nextRows
    let layoutChanged = query.isEmpty != nextQuery.isEmpty
    let nextBusy = data.busy
    let loadingChanged = nextBusy != busy
    if nextQuery != query {
      // Search results include a folder subtitle. Estimates from those taller
      // rows would move the saved file as UIKit measures the original list.
      if !hasQuery {
        unfilteredScroll = position
        unfilteredHeights = measuredHeights
      }
      query = nextQuery
      measuredHeights = hasQuery ? [:] : unfilteredHeights
      if !hasQuery { unfilteredHeights = [:] }
      pendingScroll = hasQuery ? Position(distance: 0) : unfilteredScroll
    }
    else if rowsChanged && visible && pendingScroll == nil && !tableView.isDragging {
      pendingScroll = position
    }
    rows = nextRows
    folder = nextFolder
    title = folder.isEmpty ? data.title : folder.components(separatedBy: "/").last
    busy = nextBusy
    createKey = data.createKey
    let nextManage = data.canManage
    if nextManage != canManage {
      canManage = nextManage
      addButton = makeAddButton()
    }
    updateButtons()
    error = data.error
    emptyMessage = data.emptyMessage
    navigationItem.prompt = rows.isEmpty ? nil : error
    hasMore = rows.count < data.total
    if !search.isActive && search.searchBar.text != query {
      applyingState = true
      search.searchBar.text = query
      applyingState = false
    }
    if rows.isEmpty || rowsChanged || layoutChanged || tableView.numberOfRows(inSection: 0) != rowCount {
      tableView.reloadData()
    }
    else if loadingChanged && hasMore {
      // Rebuilding the whole list discards measured row heights on every route change.
      let last = IndexPath(row: rows.count, section: 0)
      if tableView.cellForRow(at: last) != nil {
        tableView.reconfigureRows(at: [last])
      }
    }
    restoreScroll()
  }

  // Keep a visible row fixed across insertions, pagination and safe area changes.
  // When that file goes away, fall back to the distance from the list's start.
  private var position: Position {
    let distance = max(0, tableView.contentOffset.y + tableView.adjustedContentInset.top)
    guard distance > 0,
      let index = tableView.indexPathsForVisibleRows?.first(where: {
        rows.indices.contains($0.row) && tableView.rectForRow(at: $0).maxY > distance
      })
    else { return Position(distance: distance) }
    return Position(
      distance: distance,
      path: rows[index.row].path,
      offset: distance - tableView.rectForRow(at: index).minY
    )
  }

  private func restoreScroll() {
    guard visible, !busy, let anchor = pendingScroll else { return }
    pendingScroll = nil
    tableView.layoutIfNeeded()
    var distance = anchor.distance
    if let path = anchor.path, let index = rows.firstIndex(where: { $0.path == path }) {
      // Offscreen automatic-height rows can still be estimates. Let UIKit
      // resolve this row before applying the partial offset inside it.
      let row = IndexPath(row: index, section: 0)
      if tableView.cellForRow(at: row) == nil {
        tableView.scrollToRow(at: row, at: .top, animated: false)
        tableView.layoutIfNeeded()
      }
      let rect = tableView.rectForRow(at: row)
      distance = rect.minY + min(anchor.offset, max(0, rect.height - 1))
    }
    let top = -tableView.adjustedContentInset.top
    let bottom = tableView.contentSize.height + tableView.adjustedContentInset.bottom - tableView.bounds.height
    tableView.setContentOffset(CGPoint(x: 0, y: max(top, min(top + distance, bottom))), animated: false)
  }
  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    visible = true
    transfer.restoreIfReady(search)
    restoreScroll()
  }
  override func viewWillDisappear(_ animated: Bool) {
    if visible && !rows.isEmpty { pendingScroll = position }
    visible = false
    super.viewWillDisappear(animated)
  }
  func updateSearchResults(for searchController: UISearchController) {
    guard !applyingState, !transfer.pending, searchController.isActive else { return }
    action?(.search(searchController.searchBar.text ?? ""))
  }
  // UITableView's unavailable background can be visible yet absent from
  // the accessibility tree. Keep the primary action in the actual list.
  private var rowCount: Int { rows.isEmpty ? 1 : rows.count + (hasMore ? 1 : 0) }
  private var canStartNote: Bool { !busy && !hasQuery && !createKey.isEmpty }

  private func emptyRow() -> UITableViewCell {
    let cell = UITableViewCell(style: .subtitle, reuseIdentifier: nil)
    let message = error ?? emptyMessage ?? (hasQuery ? "No matching files" : "No files in this folder")
    var content = cell.defaultContentConfiguration()
    content.textProperties.numberOfLines = 0
    content.secondaryTextProperties.numberOfLines = 0
    if busy {
      content.text = "Loading files…"
      let spinner = UIActivityIndicatorView(style: .medium)
      spinner.startAnimating()
      cell.accessoryView = spinner
    }
    else if canStartNote || error != nil {
      let title = canStartNote ? "New note" : "Try again"
      content.text = title
      content.secondaryText = message
      content.image = UIImage(systemName: canStartNote ? "doc.badge.plus" : "arrow.clockwise")
      cell.accessibilityTraits = .button
      cell.accessibilityLabel = title
      cell.accessibilityHint = message
    }
    else {
      content.text = message
    }
    cell.contentConfiguration = content
    if busy || (!canStartNote && error == nil) { cell.selectionStyle = .none }
    return cell
  }

  // Automatic dimensions still track Dynamic Type and wrapped names. Reuse the
  // last measured height as the estimate when the split view changes width.
  // Otherwise unseen rows above the viewport compound into a large scroll jump.
  override func tableView(_ tableView: UITableView, estimatedHeightForRowAt indexPath: IndexPath) -> CGFloat {
    let name = rows.indices.contains(indexPath.row) ? rows[indexPath.row].path : nil
    if let name, let measured = measuredHeights[name] { return measured }
    let line = UIFont.preferredFont(forTextStyle: .body, compatibleWith: traitCollection).lineHeight
    return max(44, ceil(line) + 22) + 1 / max(1, traitCollection.displayScale)
  }

  override func tableView(_ tableView: UITableView, willDisplay cell: UITableViewCell, forRowAt indexPath: IndexPath) {
    if presentCreation != nil, !busy, error == nil, hasMore, indexPath.row == rows.count {
      DispatchQueue.main.async { [weak self] in
        guard let self, visible, !busy, hasMore, error == nil, rows.count == indexPath.row else { return }
        action?(.more)
      }
    }
    guard rows.indices.contains(indexPath.row), cell.bounds.height > 0
    else { return }
    measuredHeights[rows[indexPath.row].path] = cell.bounds.height
  }

  override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int { rowCount }
  override func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
    if rows.isEmpty { return emptyRow() }
    let cell =
      tableView.dequeueReusableCell(withIdentifier: "file")
      ?? UITableViewCell(style: .subtitle, reuseIdentifier: "file")
    var content = cell.defaultContentConfiguration()
    content.textProperties.font = .preferredFont(forTextStyle: .body)
    content.textProperties.numberOfLines = 0
    let label: String
    if indexPath.row == rows.count {
      label = busy ? "Loading files…" : "Load more files"
      content.text = label
      content.image = UIImage(systemName: "ellipsis")
      cell.accessoryType = .none
      cell.accessibilityTraits.remove(.selected)
    }
    else {
      let row = rows[indexPath.row]
      let path = row.path
      let kind = row.kind
      let name = path.components(separatedBy: "/").last ?? path
      content.text = name
      // In search results show the containing folder only. Repeating a
      // top-level filename on both lines obscures which row is which.
      let parent = path.split(separator: "/").dropLast().joined(separator: "/")
      content.secondaryText = hasQuery && !parent.isEmpty ? parent : nil
      let (symbol, type) =
        switch kind {
        case "folder": ("folder", "folder")
        case "note": ("doc.text", "note")
        case "diagram": ("point.3.connected.trianglepath.dotted", "diagram")
        case "drawing": ("pencil.tip.crop.circle", "drawing")
        case "image": ("photo", "image")
        case "text": ("doc", "text file")
        default: ("doc", "file")
        }
      content.image = UIImage(systemName: symbol)
      label = "\(name), \(type)"
      mark(cell, row: row)
    }
    cell.contentConfiguration = content
    cell.accessibilityLabel = label
    cell.accessibilityValue = content.secondaryText
    return cell
  }
  override func tableView(
    _ tableView: UITableView,
    contextMenuConfigurationForRowAt indexPath: IndexPath,
    point: CGPoint
  ) -> UIContextMenuConfiguration? {
    guard canManage, !busy, rows.indices.contains(indexPath.row),
      let menu = itemMenu?(rows[indexPath.row].path, rows[indexPath.row].kind == "folder")
    else { return nil }
    return UIContextMenuConfiguration(identifier: rows[indexPath.row].path as NSString, previewProvider: nil) { _ in
      menu
    }
  }

  override func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
    tableView.deselectRow(at: indexPath, animated: true)
    if rows.isEmpty {
      if canStartNote {
        prompt("mdx", title: "New note")
      }
      else if !busy && error != nil {
        action?(.reload)
      }
      return
    }
    guard indexPath.row <= rows.count else { return }
    if indexPath.row == rows.count {
      action?(.more)
      return
    }
    let path = rows[indexPath.row].path
    action?(.open(path))
    // Back needs the parent's visible query even after opening a subfolder.
    // Keep the search active and put away only the keyboard.
    if search.isActive { search.searchBar.resignFirstResponder() }
  }
}
