import Foundation

struct LibraryPage: Decodable {
  struct Row: Decodable {
    let id: UUID
    let title: String
    let role: String?
    let archived: Bool
    let status: String
    let available: Bool
    let categories: [String]?
  }
  struct Category: Decodable {
    let id: UUID
    let name: String
  }
  enum Kind: String, Decodable { case guest, account }
  let scope: UUID
  let identity: UUID?
  let kind: Kind
  let offline: Bool
  let loaded: Bool
  let invitations: Int
  let deleted: Int
  let error: String?
  let query: String
  let offset: Int
  let total: Int
  let category: UUID?
  let categories: [Category]?
  let rows: [Row]
}

struct ProjectStatus: Decodable {
  let projectId: UUID
  let title: String
  let loading: Bool
  let error: String?
}

struct Catalog: Decodable, Equatable {
  let projectId: UUID
  let key: UUID
  let route: String
  let version: UUID?
  let title: String?
  let canCreate: Bool?
  let canManage: Bool?
  let canKeepDraft: Bool?
}

struct DocumentState: Decodable, Equatable {
  struct Action: Decodable, Equatable {
    let id, label: String
    let role: String?
    let checked, disabled, destructive: Bool?
  }
  let scope: UUID
  let path, title: String
  let status, surface: String?
  let dirty, saveEnabled: Bool
  let canInsert, sourceInput, loading: Bool?
  let actions: [Action]
}

struct Source: Decodable {
  let scope: UUID
  let recoveryKey: String
  let path: String
  let editable: Bool
}

struct CommandResult: Decodable {
  let ok: Bool
  let error: String?
  let notSubmitted: Bool?
  let revision: Int?
  let text: String?
}

extension UUID {
  var wire: String { uuidString.lowercased() }
}
