import Foundation
import Testing
import WorkspaceKit

struct WorkspaceSiteTests {
  let site = WorkspaceSite(host: "mobile-preview.elaborat.ing")

  @Test(arguments: ["/sign-in?code=once#step", "/update-password#token", "/projects/p/note%201.mdx", "/s/link"])
  func keepsCallbackAndDocumentURLsIntact(path: String) throws {
    let site = try #require(site)
    let url = try #require(URL(string: site.origin + path))
    #expect(site.incoming(url) == url)
  }

  @Test(arguments: [
    "https://elaborat.ing/sign-in", "https://mobile-preview.elaborat.ing:8475/projects/p",
    "elaborating://sign-in?code=test", "elaborating://s/path#token", "elaborating://projects/p?code=one",
    "elaborating://projects/", "elaborating://projects/../sign-in", "https://mobile-preview.elaborat.ing/projects//p",
    "https://user@mobile-preview.elaborat.ing/sign-in", "http://mobile-preview.elaborat.ing/s/a",
  ])
  func ignoresUnroutableLinks(link: String) throws {
    let url = try #require(URL(string: link))
    #expect(try #require(site).incoming(url) == nil)
  }

  @Test func hostedQAUsesItsOwnRegisteredScheme() throws {
    let app = try #require(site)
    let qa = try #require(WorkspaceSite(host: app.host, appScheme: "elaborating-qa"))
    let path = "projects/\(WorkspaceSite.localProject)/Field%20work/100%25%20%23.mdx"
    let link = try #require(URL(string: "elaborating-qa://" + path))
    #expect(qa.incoming(link)?.absoluteString == app.origin + "/" + path)
    #expect(app.incoming(link) == nil)
    #expect(qa.incoming(try #require(URL(string: "elaborating://" + path))) == nil)
    #expect(qa.incoming(try #require(URL(string: "elaborating-qa://sign-in"))) == nil)
    #expect(WorkspaceSite(host: app.host, appScheme: "https") == nil)
  }

  @Test func systemSignInUsesOnlyTheConfiguredReturnPage() throws {
    let site = try #require(site)
    let host = "accounts.example.com"
    for page in ["/sign-in", "/sign-in?next=%2Fprojects%2Fnotes", "/projects/notes", "/update-password"] {
      var request = try #require(URLComponents(string: "https://\(host)/auth/v1/authorize"))
      request.queryItems = [URLQueryItem(name: "redirect_to", value: site.origin + page)]
      let url = try #require(request.url)
      #expect(site.isAuthorization(url, authHost: host) == page.hasPrefix("/sign-in"))
    }
  }

  @Test func aWindowReceivesOnlyTheRequestedProjectsDocument() throws {
    let site = try #require(site)
    let project = try #require(UUID(uuidString: WorkspaceSite.localProject))
    let root = site.origin + "/projects/" + WorkspaceSite.localProject
    let path = root + "/Trip%20notes/100%25%20%23.mdx"
    let link = try #require(URL(string: path + "?ignore=me#here"))
    #expect(site.documentLink(link, in: project)?.absoluteString == path)
    #expect(site.documentLink(link, in: UUID()) == nil)
    for target in [root, root + "/", site.origin + "/sign-in?code=one", site.origin + "/s/file"] {
      let url = try #require(URL(string: target))
      #expect(site.documentLink(url, in: project) == nil)
    }
  }

  @Test func recoveryReopensOnlyCommittedContentPaths() throws {
    let site = try #require(site)
    let note = "/projects/\(WorkspaceSite.localProject)/Trip%20notes/100%25%20%23.mdx"
    for path in [note, "/projects/\(WorkspaceSite.localProject)", "/s/shared"] {
      #expect(site.recoveryDestination(path: path).absoluteString == site.origin + path)
    }
    for path in [
      "", "/", "/sign-in", "/update-password", "/search", "/sign-in?code=once", note + "?query",
      note + "#section", "/s/../projects", "//other.example/s/note", "/projects/p/inside%2Ffile",
    ] {
      #expect(site.recoveryDestination(path: path) == site.home)
    }
  }

  @Test func sharingDropsParametersAndExcludesDeviceOnlyFiles() throws {
    let site = try #require(site)
    let url = try #require(URL(string: "elaborating://projects/p/a%20b"))
    #expect(site.incoming(url)?.absoluteString == site.origin + "/projects/p/a%20b")
    let shared = try #require(URL(string: site.origin + "/s/link?key=private#fragment"))
    #expect(site.shareable(shared)?.absoluteString == site.origin + "/s/link")
    #expect(site.shareable(site.home.appending(path: "projects/\(WorkspaceSite.localProject)/foo")) == nil)
    #expect(site.shareable(site.home.appending(path: "sign-in")) == nil)
  }
}
