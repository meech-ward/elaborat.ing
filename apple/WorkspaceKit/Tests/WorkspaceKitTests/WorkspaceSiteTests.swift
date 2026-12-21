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
