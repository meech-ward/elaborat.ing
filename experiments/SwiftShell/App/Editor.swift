import UIKit
import WebKit

final class Editor: UIViewController {
    private let session: Workbench
    private let requestedPath: String
    private let controls = WorkspaceEdgeControls()
    private let spinner = UIActivityIndicatorView(style: .medium)
    private var opened = false
    private var savingToLeave: Task<Void, Never>?
    private var openingTimeout: Task<Void, Never>?
    private var keyboard = false
    private var lastLayout = NSDictionary()
    private var previous: DocumentState?
    private var previousKeyboard = false
    private var state: DocumentState? { opened ? session.state : nil }
    private var immersive: Bool { session.focused || session.overlay || state?.surface == "canvas" }
    override var prefersStatusBarHidden: Bool { immersive }
    override var prefersHomeIndicatorAutoHidden: Bool { immersive }
    var canLeave: Bool { !session.focused && !session.overlay && state?.dirty == false }

    init(_ session: Workbench, path: String) {
        self.session = session
        requestedPath = path
        super.init(nibName: nil, bundle: nil)
        title = path.components(separatedBy: "/").last
    }
    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        let web = session.web
        web.removeFromSuperview()
        view.addSubview(web)
        web.alpha = 0
        setContentScrollView(web.scrollView, for: .top)
        if #available(iOS 26, *) { web.scrollView.topEdgeEffect.style = .soft }
        view.addSubview(controls)
        controls.isHidden = true
        view.addSubview(spinner)
        spinner.startAnimating()
        navigationItem.backAction = UIAction { [weak self] _ in self?.close() }
        controls.action = { [weak self] id in
            if id == "back" { self?.close() } else { self?.session.send(id) }
        }
        session.onPresentation = { [weak self] in self?.update() }
        NotificationCenter.default.addObserver(self, selector: #selector(keyboardChanged), name: UIResponder.keyboardWillChangeFrameNotification, object: nil)
        openingTimeout = Task { [weak self] in
            try? await Task.sleep(for: .seconds(20))
            guard !Task.isCancelled, let self, !opened else { return }
            showError("The document is taking too long to open.")
        }
        Task {
            do {
                guard try await session.request(["action": "open", "path": requestedPath]) as? Bool == true
                else { throw Workbench.Failure.unavailable }
                update()
            } catch {
                showError(error.localizedDescription)
            }
        }
    }

    private func showError(_ text: String) {
        guard navigationController?.topViewController === self else { return }
        openingTimeout?.cancel()
        spinner.stopAnimating()
        let alert = UIAlertController(title: "Can’t open this file", message: text, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Return to files", style: .default) { [weak self] _ in
            self?.navigationController?.popViewController(animated: true)
        })
        present(alert, animated: true)
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        update()
    }

    @objc private func keyboardChanged(_ notification: Notification) {
        guard let frame = notification.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect,
              let screen = view.window?.windowScene?.screen else { return }
        keyboard = frame.intersects(screen.bounds)
        update()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        var edgeFrame = view.bounds
        if keyboard && state?.sourceInput != true {
            edgeFrame.size.height = max(0, min(view.bounds.height, view.keyboardLayoutGuide.layoutFrame.minY))
        }
        controls.frame = edgeFrame
        spinner.center = view.center
        session.web.frame = view.bounds
        guard let window = view.window, let bar = navigationController?.navigationBar, session.ready else { return }
        let physical = window.safeAreaInsets
        let safe = view.safeAreaInsets
        let resting = physical.top + (bar.bounds.width > bar.bounds.height ? bar.bounds.height : 0)
        let box: [String: Any] = ["top": safe.top, "left": safe.left, "right": safe.right, "bottom": safe.bottom,
            "width": view.bounds.width, "height": view.bounds.height, "restingTop": resting,
            "safe": ["top": physical.top, "bottom": physical.bottom, "left": physical.left, "right": physical.right],
            "textScale": UIFont.preferredFont(forTextStyle: .body, compatibleWith: traitCollection).pointSize / 17]
        if !lastLayout.isEqual(to: box) {
            lastLayout = box as NSDictionary
            session.layout(box)
        }
    }

    private func close() {
        // A modal web editor can temporarily withdraw the document commands.
        guard !opened || state != nil else { return }
        guard let state, state.dirty else {
            navigationController?.popViewController(animated: true)
            return
        }
        let dialog = UIAlertController(title: "Save changes before leaving?", message: nil, preferredStyle: .alert)
        dialog.addAction(UIAlertAction(title: "Keep editing", style: .cancel))
        let save = UIAlertAction(title: "Save and close", style: .default) { [weak self] _ in
            guard let self else { return }
            savingToLeave?.cancel()
            savingToLeave = Task { [weak self] in
                try? await Task.sleep(for: .seconds(8))
                // A later successful retry must never unexpectedly close the editor.
                guard !Task.isCancelled else { return }
                self?.savingToLeave = nil
            }
            session.send("save")
        }
        save.isEnabled = state.saveEnabled
        dialog.addAction(save)
        present(dialog, animated: true)
    }

    private func update() {
        guard navigationController?.topViewController === self else { return }
        if !opened, session.state?.path == requestedPath {
            openingTimeout?.cancel()
            opened = true
            spinner.stopAnimating()
            session.web.alpha = 1
        }
        guard opened else { return }
        if savingToLeave != nil, let state, !state.dirty {
            savingToLeave?.cancel()
            savingToLeave = nil
            navigationController?.popViewController(animated: true)
            return
        }
        let hidden = immersive || (session.scrolled && !keyboard)
        if let nav = navigationController, nav.isNavigationBarHidden != hidden {
            nav.setNavigationBarHidden(hidden, animated: nav.transitionCoordinator == nil && !UIAccessibility.isReduceMotionEnabled)
        }
        navigationController?.setNeedsStatusBarAppearanceUpdate()
        navigationController?.setNeedsUpdateOfHomeIndicatorAutoHidden()
        (navigationController as? Navigation)?.applyGesturePolicy()
        if #available(iOS 26, *) { session.web.scrollView.topEdgeEffect.isHidden = immersive }
        controls.fullScreen = session.focused || session.overlay
        controls.available = state != nil
        if state != previous || keyboard != previousKeyboard {
            previous = state
            previousKeyboard = keyboard
            if let state { configure(state) }
            else { navigationItem.rightBarButtonItems = nil }
        }
        controls.update()
        view.setNeedsLayout()
    }

    private func configure(_ state: DocumentState) {
        title = state.title
        if #available(iOS 26, *) { navigationItem.subtitle = state.status ?? "" }
        let choices = state.actions.filter { $0.id.hasPrefix("view:") }
        controls.actions = choices.map { ["id": $0.id, "label": $0.label, "checked": $0.checked ?? false] }
        controls.canInsert = state.canInsert == true
        controls.canvas = state.surface == "canvas"
        controls.showSave = state.dirty
        controls.saveEnabled = state.saveEnabled
        let menu = UIMenu(children: (choices + state.actions.filter { $0.id == "focus" }).map { item in
            UIAction(title: item.label, attributes: item.disabled == true ? .disabled : [],
                     state: item.checked == true ? .on : .off) { [weak self] _ in self?.session.send(item.id) }
        })
        controls.fileMenu = menu
        let more = UIBarButtonItem(image: UIImage(systemName: "ellipsis.circle"), menu: menu)
        more.accessibilityLabel = "File actions"
        var items = [more]
        if state.dirty {
            let save = UIBarButtonItem(image: UIImage(systemName: "checkmark"), primaryAction: UIAction { [weak self] _ in self?.session.send("save") })
            save.accessibilityLabel = "Save"
            save.isEnabled = state.saveEnabled
            items.insert(save, at: 0)
        }
        // CodeMirror already provides a dismiss key beside its editing tools.
        if keyboard && state.sourceInput != true {
            let dismiss = UIBarButtonItem(image: UIImage(systemName: "keyboard.chevron.compact.down"), primaryAction: UIAction { [weak self] _ in
                self?.view.endEditing(true)
            })
            dismiss.accessibilityLabel = "Hide keyboard"
            items.insert(dismiss, at: 0)
        }
        navigationItem.rightBarButtonItems = items
    }
}
