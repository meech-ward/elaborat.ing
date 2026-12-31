import Foundation

struct LibraryPage: Decodable {
  struct Row: Decodable {
    let id: UUID
    let title: String
    let role: String?
    let archived: Bool
    let status: String
    let available: Bool
    let blocked: Bool?
    let categories: [String]?
    let categoryIds: [UUID]?
    let updatedAt: String?
    let fileCount: Int?
  }
  struct Category: Decodable {
    let id: UUID
    let name: String
  }
  struct Methods: Decodable, Equatable {
    let passkeys: Bool
    let providers: [String]
  }
  struct File: Decodable {
    let projectId: UUID
    let path: String
  }
  struct Results: Decodable {
    let ok: Bool
    let error, warning: String?
    let rows: [Row]?
    let files: [File]?
  }
  enum Kind: String, Decodable { case guest, account }
  let profile, snapshot: UUID?
  let methods: Methods?
  let scope: UUID
  let identity: UUID?
  let kind: Kind
  let offline: Bool
  let loaded: Bool
  struct Invitation: Decodable {
    let projectId: UUID
    let title, role: String
  }
  let email: String?
  let invites: [Invitation]?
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
  struct Access: Decodable, Equatable {
    let owner, online, prepared: Bool
    let count: Int?
  }
  let access: Access?
  let profile: UUID?
  let failedPath, openError: String?
  let projectId: UUID
  let key: UUID
  let lifetime: UUID?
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
  let status, surface, statusDetail: String?
  let dirty, saveEnabled: Bool
  let canInsert, sourceInput, loading, editingHistory: Bool?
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
  let expired: Bool?
  let revision: Int?
  let text: String?
}

extension UUID {
  var wire: String { uuidString.lowercased() }
}
