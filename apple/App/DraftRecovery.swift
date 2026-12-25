import UIKit
import WorkspaceKit

/// Recovery is the only time Swift asks for the current source. Never pass a
/// receipt to a new scope or erase it on a failed or ambiguous write.
final class DraftRecovery {
  private let workspace: Workbench
  private var active: UUID?
  private var checkTask: Task<Void, Never>?
  private weak var prompt: UIAlertController?

  init(workspace: Workbench) { self.workspace = workspace }

  func check(_ source: Source?, presenter: Editor?) {
    guard let source, let presenter, presenter.requestedPath == source.path, presenter.viewIfLoaded?.window != nil
    else {
      if source?.scope != active {
        checkTask?.cancel()
        active = nil
        prompt?.dismiss(animated: false)
      }
      return
    }
    guard active != source.scope else { return }
    checkTask?.cancel()
    active = source.scope
    checkTask = Task { [weak self, weak presenter] in
      guard let self else { return }
      do {
        let file = try DraftFile(origin: workspace.site.origin, recoveryKey: source.recoveryKey)
        guard let draft = try await workspace.journal.pendingEdit(for: file), current(source) else { return }
        let opened = try await workspace.command("source", scope: source.scope, ["action": "open"])
        guard let revision = opened.revision, let text = opened.text, current(source) else { return }
        let comparison = draft.compare(with: text)
        if comparison == .alreadyApplied && workspace.state?.dirty == false {
          try await workspace.journal.acknowledge(draft)
          close(source)
          return
        }
        guard let presenter, presenter.navigationController?.topViewController === presenter,
          presenter.viewIfLoaded?.window != nil, presenter.presentedViewController == nil
        else {
          close(source)
          active = nil
          return
        }
        offer(
          draft,
          source: source,
          revision: revision,
          length: text.utf16.count,
          matchesCurrentText: comparison == .alreadyApplied,
          canRestore: comparison == .restorable && source.editable,
          presenter: presenter
        )
      }
      catch {
        guard current(source) else { return }
        close(source)
        workspace.navigation?.showProblem(
          "An earlier draft couldn’t be read. It remains on this device. Reopen the file to try again."
        )
      }
    }
  }

  private func current(_ source: Source) -> Bool {
    !Task.isCancelled && workspace.source?.scope == source.scope
  }

  private func close(_ source: Source) {
    guard current(source) else { return }
    workspace.run("source", ["scope": source.scope.wire, "action": "close", "id": UUID().wire])
  }

  private func offer(
    _ draft: PendingDraft,
    source: Source,
    revision: Int,
    length: Int,
    matchesCurrentText: Bool,
    canRestore: Bool,
    presenter: Editor
  ) {
    let message: String
    if matchesCurrentText {
      message = "The earlier draft matches your unsaved text. Save the file to keep these changes."
    }
    else if canRestore {
      message = "An earlier version of the app saved an unfinished edit to this file."
    }
    else {
      message = "The file has changed or is read-only. You can save a separate copy of the earlier draft."
    }
    let alert = UIAlertController(title: "Unfinished edit", message: message, preferredStyle: .alert)
    prompt = alert
    if canRestore {
      alert.addAction(
        UIAlertAction(title: "Restore draft", style: .default) { [weak self] _ in
          self?.restore(draft, source: source, revision: revision, length: length)
        }
      )
    }
    alert.addAction(
      UIAlertAction(title: "Share a copy", style: .default) { [weak self, weak presenter] _ in
        guard let self, current(source), let presenter else { return }
        close(source)
        let share = UIActivityViewController(activityItems: [draft.text], applicationActivities: nil)
        share.popoverPresentationController?.sourceView = presenter.view
        share.popoverPresentationController?.sourceRect = CGRect(
          x: presenter.view.bounds.midX,
          y: presenter.view.bounds.midY,
          width: 1,
          height: 1
        )
        presenter.present(share, animated: true)
      }
    )
    alert.addAction(
      UIAlertAction(title: "Discard earlier draft", style: .destructive) { [weak self] _ in
        guard let self, current(source) else { return }
        close(source)
        Task {
          do { try await self.workspace.journal.acknowledge(draft) }
          catch {
            self.workspace.navigation?.showProblem("The draft couldn’t be removed. Reopen the file to check it.")
          }
        }
      }
    )
    alert.addAction(UIAlertAction(title: "Decide later", style: .cancel) { [weak self] _ in self?.close(source) })
    presenter.present(alert, animated: true)
  }

  private func restore(_ draft: PendingDraft, source: Source, revision: Int, length: Int) {
    guard current(source) else { return }
    Task {
      do {
        defer { close(source) }
        let cursor = ["start": 0, "end": 0]
        _ = try await workspace.command(
          "source",
          scope: source.scope,
          [
            "action": "patch", "revision": revision, "from": 0, "to": length, "insert": draft.text,
            "before": cursor, "after": cursor,
          ]
        )
        // The source adapter replies only after its persistent draft transaction.
        try await workspace.journal.acknowledge(draft)
      }
      catch {
        workspace.navigation?.showProblem(
          "Couldn’t confirm recovery. The earlier draft is still on this device. Reopen the file to check it."
        )
      }
    }
  }
}
