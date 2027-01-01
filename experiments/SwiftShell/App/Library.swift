import UIKit

/// The experiment uses the app’s offline guest project. The folder contents
/// come from the live workspace, including files created during this run.
final class Library: UITableViewController, UISearchResultsUpdating {
    private let search = UISearchController(searchResultsController: nil)
    private let workbench: Workbench
    private let projectName = "Local project"
    private var matches = true

    init(_ workbench: Workbench) {
        self.workbench = workbench
        super.init(style: .insetGrouped)
        title = "Projects"
        navigationItem.backButtonDisplayMode = .minimal
    }
    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        search.searchResultsUpdater = self
        search.obscuresBackgroundDuringPresentation = false
        search.searchBar.placeholder = "Search projects"
        navigationItem.searchController = search
        navigationItem.hidesSearchBarWhenScrolling = true
        if #available(iOS 26, *) { navigationItem.preferredSearchBarPlacement = .integratedButton }
        definesPresentationContext = true

        let menu = UIMenu(children: [
            UIAction(title: "Open local project", image: UIImage(systemName: "folder")) { [weak self] _ in self?.enter() },
            UIAction(title: "About this build", image: UIImage(systemName: "info.circle")) { [weak self] _ in
                let info = UIAlertController(title: "Swift prototype", message: "Only this installation can see your trial files. No account or cloud sync is connected.", preferredStyle: .alert)
                info.addAction(UIAlertAction(title: "Done", style: .default))
                self?.present(info, animated: true)
            }
        ])
        navigationItem.rightBarButtonItem = UIBarButtonItem(image: UIImage(systemName: "ellipsis.circle"), menu: menu)
        navigationItem.rightBarButtonItem?.accessibilityLabel = "Project actions"
        workbench.onError = { [weak self] text in self?.showFailure(text) }
        workbench.onCatalog = { [weak self] in
            guard let self else { return }
            for folder in navigationController?.viewControllers.compactMap({ $0 as? Folder }) ?? [] { folder.refresh() }
        }
        workbench.start()
    }

    private func showFailure(_ message: String) {
        guard let nav = navigationController, nav.presentedViewController == nil else { return }
        let alert = UIAlertController(title: "Can’t open the editor", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Try again", style: .default) { [weak self] _ in
            nav.popToRootViewController(animated: true)
            self?.workbench.start()
        })
        alert.addAction(UIAlertAction(title: "Close", style: .cancel))
        nav.present(alert, animated: true)
    }

    private func enter() {
        guard navigationController?.topViewController === self else { return }
        navigationController?.pushViewController(Folder(workbench, path: ""), animated: true)
    }

    func updateSearchResults(for searchController: UISearchController) {
        let query = (searchController.searchBar.text ?? "").trimmingCharacters(in: .whitespaces)
        matches = query.isEmpty || projectName.localizedStandardContains(query)
        tableView.reloadData()
        contentUnavailableConfiguration = matches ? nil : UIContentUnavailableConfiguration.search()
    }

    override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int { matches ? 1 : 0 }
    override func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        let cell = UITableViewCell(style: .subtitle, reuseIdentifier: nil)
        var row = cell.defaultContentConfiguration()
        row.text = projectName
        row.secondaryText = UIDevice.current.userInterfaceIdiom == .pad ? "On this iPad" : "On this iPhone"
        row.image = UIImage(systemName: "folder.fill")
        cell.contentConfiguration = row
        cell.accessoryType = .disclosureIndicator
        cell.accessibilityLabel = projectName
        return cell
    }
    override func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        tableView.deselectRow(at: indexPath, animated: true)
        enter()
    }
}

/// One persistent table per level. A pop reveals the previous rows, search
/// query and scroll position immediately, even while WebKit is busy.
final class Folder: UIViewController {
    private let files = WorkspaceProjectController()
    private let workbench: Workbench
    private let path: String
    private var query = ""
    private var rows: [[String: String]] = []
    private var total = 0
    private var requestID = 0
    private var creating = false

    init(_ workbench: Workbench, path: String) {
        self.workbench = workbench
        self.path = path
        super.init(nibName: nil, bundle: nil)
        files.action = { [weak self] event in self?.handle(event) }
    }
    required init?(coder: NSCoder) { fatalError() }
    override var navigationItem: UINavigationItem { files.navigationItem }

    override func viewDidLoad() {
        super.viewDidLoad()
        addChild(files)
        files.view.frame = view.bounds
        files.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(files.view)
        files.didMove(toParent: self)
        setContentScrollView(files.tableView, for: .top)
        definesPresentationContext = true
        render(loading: true)
        refresh()
    }

    private func render(loading: Bool = false, error: String? = nil) {
        var data: [String: Any] = ["folder": path, "query": query, "title": "Local project",
            "rows": rows, "total": total, "busy": loading || creating,
            "createKey": workbench.writable ? "guest" : ""]
        data["error"] = error
        files.update(data)
    }

    func refresh(more: Bool = false) {
        guard isViewLoaded, workbench.ready else { return }
        requestID += 1
        let id = requestID
        let offset = more ? rows.count : 0
        let input: [String: Any] = ["action": "browse", "folder": path, "query": query, "offset": offset]
        Task {
            do {
                let value = try await workbench.request(input)
                guard id == requestID else { return }
                guard let page = value as? [String: Any], let names = page["rows"] as? [[String: String]],
                      let count = page["total"] as? Int else { throw Workbench.Failure.unavailable }
                rows = more ? rows + names : names
                total = count
                render()
            } catch { if id == requestID { render(error: error.localizedDescription) } }
        }
    }

    private func handle(_ event: [String: Any]) {
        guard let action = event["action"] as? String else { return }
        let id = event["id"] as? String ?? ""
        switch action {
        case "openFile":
            guard navigationController?.topViewController === self,
                  let row = rows.first(where: { $0["path"] == id }) else { return }
            let destination: UIViewController = row["kind"] == "folder" ? Folder(workbench, path: id) : Editor(workbench, path: id)
            navigationController?.pushViewController(destination, animated: true)
        case "projectSearch": query = String(id.prefix(200)); refresh()
        case "moreFiles": refresh(more: true)
        case "reload": refresh()
        case "createEntry":
            guard !creating, let name = event["name"] as? String, let kind = event["kind"] as? String else { return }
            creating = true
            render()
            Task {
                do {
                    let value = try await workbench.request(["action": "create", "name": name, "kind": kind, "folder": path])
                    creating = false
                    if let problem = (value as? [String: Any])?["error"] as? String { render(error: problem) }
                    else { refresh() }
                } catch { creating = false; render(error: error.localizedDescription) }
            }
        default: break
        }
    }
}
