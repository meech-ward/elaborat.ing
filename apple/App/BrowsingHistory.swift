import Foundation

enum BrowserOrder: String, CaseIterable, Codable {
  case edited = "Last edited"
  case viewed = "Last viewed"
  case name = "Name"
}

/// The library keeps only file paths, never their text. Recheck project access before showing a shortcut.
@MainActor final class BrowsingHistory {
  struct Visit: Codable, Equatable {
    let project: UUID
    let path: String
    let date: Date
  }

  struct Preferences: Codable {
    var projectOrder: BrowserOrder = .edited
    var fileOrder: BrowserOrder = .name
    var folded = Set<String>()
    var favourites: [UUID] = []
    var visits: [Visit] = []
    var edits: [Visit] = []
    var opened: [UUID: Date] = [:]
  }

  private final class Store {
    let identity = UUID()
    var value: Preferences
    var key: String?

    init(key: String? = nil) {
      self.key = key
      value =
        key.flatMap { UserDefaults.standard.data(forKey: $0) }
        .flatMap { try? JSONDecoder().decode(Preferences.self, from: $0) } ?? Preferences()
    }
  }
  private static var accounts: [String: Store] = [:]
  private var store = Store()
  var identity: UUID? { store.key == nil ? nil : store.identity }

  var preferences: Preferences {
    get { store.value }
    set {
      store.value = newValue
      if let key = store.key, let data = try? JSONEncoder().encode(newValue) {
        UserDefaults.standard.set(data, forKey: key)
      }
    }
  }

  private func storageKey(_ origin: String, _ user: String) -> String {
    "browsing.v1.\(origin).\(user.lowercased())"
  }

  func select(origin: String, account: UUID?) {
    guard let account else {
      store = Store()
      return
    }
    let next = storageKey(origin, account.wire)
    if let existing = Self.accounts[next] {
      store = existing
    }
    else {
      store = Store(key: next)
      Self.accounts[next] = store
    }
  }

  func forget(origin: String, user: String) {
    let old = storageKey(origin, user)
    if let removed = Self.accounts.removeValue(forKey: old) {
      removed.key = nil
      removed.value = Preferences()
    }
    UserDefaults.standard.removeObject(forKey: old)
  }

  func invalidate(project: UUID, path: String) {
    func matches(_ visit: Visit) -> Bool {
      visit.project == project && (visit.path == path || visit.path.hasPrefix(path + "/"))
    }
    var value = preferences
    value.visits.removeAll(where: matches)
    value.edits.removeAll(where: matches)
    preferences = value
  }

  static let favouritesChanged = Notification.Name("BrowsingHistory.favouritesChanged")

  func setFavourite(_ project: UUID, saved: Bool, identity: UUID) {
    guard self.identity == identity, preferences.favourites.contains(project) != saved else { return }
    if saved {
      preferences.favourites.insert(project, at: 0)
    }
    else {
      preferences.favourites.removeAll { $0 == project }
    }
    NotificationCenter.default.post(name: Self.favouritesChanged, object: identity)
  }

  func visit(_ project: UUID, file: String? = nil, saved: Bool = false) {
    let now = Date()
    var next = preferences
    defer { preferences = next }
    next.opened[project] = now
    guard let file else { return }
    let visit = Visit(project: project, path: file, date: now)
    func updated(_ list: [Visit]) -> [Visit] {
      [visit] + list.lazy.filter { $0.project != project || $0.path != file }.prefix(99)
    }
    next.visits = updated(next.visits)
    if saved { next.edits = updated(next.edits) }
  }
}
