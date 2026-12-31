import XCTest

/// Run against a preinstalled disposable guest. The Air uses a dedicated bundle
/// so these tests can never launch the user's normal installation on hardware.
@MainActor
final class Journeys: XCTestCase {
  #if targetEnvironment(simulator) && !GUEST_FIXTURE
    private let app = XCUIApplication(bundleIdentifier: "ing.elaborat.mobile")
    private let scheme = "elaborating"
  #else
    private let app = XCUIApplication(bundleIdentifier: "ing.elaborat.mobile.SwiftQA")
    private let scheme = "elaborating-qa"
  #endif

  private func capture(_ label: String) {
    let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    attachment.name = label
    attachment.lifetime = .keepAlways
    add(attachment)
  }

  private func target(_ label: String) -> XCUIElement {
    app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", label)).firstMatch
  }

  private func file(_ name: String) -> XCUIElement {
    app.tables["Project files and folders"].cells.containing(.staticText, identifier: name).firstMatch
  }

  private func enter() {
    continueAfterFailure = false
    XCUIDevice.shared.orientation = .portrait
    app.launch()
    let guest = target("Work on this device only")
    XCTAssertTrue(guest.waitForExistence(timeout: 35), app.debugDescription)
    capture("projects")
    guest.tap()
    XCTAssertTrue(file("welcome.mdx").waitForExistence(timeout: 25), app.debugDescription)
    capture("files")
  }

  private func open(_ name: String) {
    let row = file(name)
    XCTAssertTrue(row.waitForExistence(timeout: 10), app.debugDescription)
    // The primary column extends offscreen for the system's slide gesture.
    // Aim at the visible title even when the cell starts outside the window.
    row.staticTexts[name].tap()
    XCTAssertTrue(app.buttons["Full screen"].waitForExistence(timeout: 25), app.debugDescription)
  }

  private func choose(_ title: String) {
    app.buttons["File actions"].tap()
    app.buttons[title].tap()
  }

  func testIncomingLinkWaitsForCommentClose() throws {
    try fixture("c6-navigation")
    let passage = app.buttons["Comment on passage"]
    XCTAssertTrue(passage.waitForExistence(timeout: 20), app.debugDescription)
    passage.tap()
    let input = app.textViews["comment-composer"]
    XCTAssertTrue(input.waitForExistence(timeout: 8))
    input.tap()
    input.typeText("Draft for A")
    let link = try XCTUnwrap(URL(string: "\(scheme)://projects/0f2062d7-f573-48e1-afbf-02e31f0178dd/B.md"))
    app.open(link)
    XCTAssertTrue(input.waitForExistence(timeout: 4), app.debugDescription)
    XCTAssertEqual(target("Quoted passage").value as? String, "A selected sentence")
    XCTAssertEqual(input.value as? String, "Draft for A")
    app.buttons["Close discussion"].tap()
    XCTAssertTrue(target("Keep this comment open.").waitForExistence(timeout: 5), app.debugDescription)
    XCTAssertEqual(input.value as? String, "Draft for A")
    capture("link-refused-close")
    app.open(link)
    app.buttons["Close discussion"].tap()
    XCTAssertTrue(target("B.md opened 1 time").waitForExistence(timeout: 10), app.debugDescription)
    XCTAssertFalse(input.exists)
    XCTAssertFalse(app.alerts.firstMatch.exists)
    capture("link-after-close")
  }

  func testIncomingLinkWaitsForUncertainComment() throws {
    try fixture("c6-navigation")
    let passage = app.buttons["Comment on passage"]
    XCTAssertTrue(passage.waitForExistence(timeout: 20))
    passage.tap()
    let input = app.textViews["comment-composer"]
    XCTAssertTrue(input.waitForExistence(timeout: 8))
    input.tap()
    input.typeText("Check me")
    app.buttons["Post comment"].tap()
    let retry = app.buttons["Retry"]
    XCTAssertTrue(retry.waitForExistence(timeout: 6))
    let link = try XCTUnwrap(URL(string: "\(scheme)://projects/0f2062d7-f573-48e1-afbf-02e31f0178dd/B.md"))
    app.open(link)
    XCTAssertEqual(input.value as? String, "Check me")
    retry.tap()
    XCTAssertTrue(target("B.md opened 1 time").waitForExistence(timeout: 10), app.debugDescription)
    XCTAssertFalse(app.alerts.firstMatch.exists)
  }

  func testOnlyTheCopiedReplyShowsConfirmation() throws {
    try fixture("c6-copy")
    let open = app.buttons["Open thread"]
    XCTAssertTrue(open.waitForExistence(timeout: 20))
    open.tap()
    let input = app.textViews["comment-composer"]
    let copy = app.buttons["Copy reply"]
    let copied = app.buttons["Reply copied"]
    let retry = app.buttons["Retry"]
    XCTAssertTrue(input.waitForExistence(timeout: 8))
    input.tap()
    input.typeText("Reply A")
    app.buttons["Post comment"].tap()
    XCTAssertTrue(copy.waitForExistence(timeout: 6))
    copy.tap()
    XCTAssertTrue(copied.waitForExistence(timeout: 5))
    retry.tap()
    XCTAssertTrue(retry.waitForNonExistence(timeout: 6))
    input.tap()
    input.typeText("Reply B")
    app.buttons["Post comment"].tap()
    XCTAssertTrue(target("Second acknowledgement lost").waitForExistence(timeout: 6), app.debugDescription)
    XCTAssertEqual(input.value as? String, "Reply B")
    capture("second-reply")
    XCTAssertFalse(copied.exists, app.debugDescription)
    copy.tap()
    XCTAssertTrue(copied.waitForExistence(timeout: 5))
  }

  func testExpiredReplyCanLeaveLocally() throws {
    try fixture("c6-expired")
    let openThread = app.buttons["Open thread"]
    XCTAssertTrue(openThread.waitForExistence(timeout: 20), app.debugDescription)
    openThread.tap()
    let input = app.textViews["comment-composer"]
    XCTAssertTrue(input.waitForExistence(timeout: 8), app.debugDescription)
    input.tap()
    input.typeText("Reply for A")
    app.buttons["Post comment"].tap()
    let retry = app.buttons["Retry"]
    XCTAssertTrue(retry.waitForExistence(timeout: 8))
    let link = try XCTUnwrap(URL(string: "\(scheme)://projects/0f2062d7-f573-48e1-afbf-02e31f0178dd/B.md"))
    app.open(link)
    retry.tap()
    let copy = app.buttons["Copy reply"]
    XCTAssertTrue(copy.waitForExistence(timeout: 6), app.debugDescription)
    XCTAssertEqual(input.value as? String, "Reply for A")
    XCTAssertTrue(retry.waitForNonExistence(timeout: 5))
    capture("expired-reply")
    copy.tap()
    XCTAssertTrue(target("Reply copied").waitForExistence(timeout: 5))
    app.buttons["Close discussion"].tap()
    let reopen = app.buttons["Reopen thread"]
    XCTAssertTrue(reopen.wait(for: \.isHittable, toEqual: true, timeout: 8), app.debugDescription)
    reopen.tap()
    XCTAssertTrue(retry.waitForExistence(timeout: 8))
    XCTAssertEqual(input.value as? String, "Reply for A")
    retry.tap()
    XCTAssertTrue(retry.waitForNonExistence(timeout: 6))
    app.buttons["Close discussion"].tap()
    XCTAssertTrue(target("Original reply confirmed").waitForExistence(timeout: 8), app.debugDescription)
  }

  func testRefusedBackKeepsDirectFile() throws {
    try fixture("c6-shortcut")
    XCTAssertTrue(target("Travel").waitForExistence(timeout: 25))
    let search = openProjectSearch()
    search.typeText("Plan")
    app.buttons["All files"].tap()
    let result = target("Plan.md")
    XCTAssertTrue(result.waitForExistence(timeout: 10), app.debugDescription)
    result.tap()
    let live = app.buttons["Check attachment"]
    XCTAssertTrue(live.wait(for: \.isHittable, toEqual: true, timeout: 10), app.debugDescription)
    backFromEditor()
    XCTAssertTrue(target("Please finish the pending edit.").waitForExistence(timeout: 8), app.debugDescription)
    app.alerts.buttons["Close"].tap()
    XCTAssertTrue(live.wait(for: \.isHittable, toEqual: true, timeout: 5))
    live.tap()
    XCTAssertTrue(app.buttons["Still attached"].waitForExistence(timeout: 6))
    capture("direct-restored")
    backFromEditor()
    XCTAssertTrue(result.wait(for: \.isHittable, toEqual: true, timeout: 8), app.debugDescription)
    XCTAssertEqual(app.searchFields.firstMatch.value as? String, "Plan")
    XCTAssertTrue(app.buttons["All files"].isSelected)
    capture("direct-results")
  }

  func testRefusedBackRestoresProject() throws {
    try fixture("c6-back")
    let actions = app.buttons["Project actions"]
    XCTAssertTrue(actions.waitForExistence(timeout: 25), app.debugDescription)
    dragBack(to: 0.12)
    XCTAssertTrue(actions.wait(for: \.isHittable, toEqual: true, timeout: 5), app.debugDescription)
    XCTAssertFalse(app.alerts.firstMatch.exists)
    let back = app.navigationBars.buttons.element(boundBy: 0)
    back.tap()
    XCTAssertTrue(target("Please finish the pending edit.").waitForExistence(timeout: 8), app.debugDescription)
    capture("refused-back")
    app.alerts.buttons["Close"].tap()
    XCTAssertTrue(actions.wait(for: \.isHittable, toEqual: true, timeout: 5))
    back.tap()
    XCTAssertTrue(app.buttons["Search projects"].waitForExistence(timeout: 8), app.debugDescription)
    XCTAssertFalse(actions.exists)
    XCTAssertFalse(app.alerts.firstMatch.exists)
    capture("back-retried")
  }

  func testMissingFileLinkCanRetryAndReturn() throws {
    enter()
    app.terminate()
    let root = "\(scheme)://projects/6c0ca1a0-0000-4000-8000-000000000001/"
    app.open(try XCTUnwrap(URL(string: root + "no-longer-here.mdx")))
    let error = app.alerts["Can’t open this file"]
    XCTAssertTrue(error.waitForExistence(timeout: 18), app.debugDescription)
    XCTAssertFalse(app.alerts["Still opening this file"].exists)
    XCTAssertTrue(error.staticTexts["This file isn’t in the project. Check the link or choose another file."].exists)
    capture("missing-file")
    error.buttons["Retry file"].tap()
    XCTAssertTrue(error.buttons["Return to files"].waitForExistence(timeout: 12))
    error.buttons["Return to files"].tap()
    XCTAssertTrue(file("welcome.mdx").waitForExistence(timeout: 12))
    open("welcome.mdx")
    XCTAssertFalse(error.exists)
  }

  func testFavouriteFromDirectProject() throws { try checkFavourite(throughHome: false) }
  func testFavouriteAfterProjects() throws { try checkFavourite(throughHome: true) }

  private func checkFavourite(throughHome: Bool) throws {
    try fixture(throughHome ? "c6-via-home" : "c6-direct")
    if throughHome {
      let project = target("Travel")
      XCTAssertTrue(project.waitForExistence(timeout: 20))
      project.tap()
    }
    let actions = app.buttons["Project actions"]
    XCTAssertTrue(actions.waitForExistence(timeout: 20), app.debugDescription)
    actions.tap()
    let add = app.buttons["Add to Favourites"]
    XCTAssertTrue(add.waitForExistence(timeout: 6), app.debugDescription)
    add.tap()
    XCTAssertTrue(add.waitForNonExistence(timeout: 6))
    app.navigationBars.buttons.element(boundBy: 0).tap()
    XCTAssertTrue(target("Favourites").waitForExistence(timeout: 10), app.debugDescription)
    target("Travel").press(forDuration: 0.7)
    XCTAssertTrue(app.buttons["Remove from Favourites"].waitForExistence(timeout: 5))
    capture(throughHome ? "favourite-via-home" : "favourite-direct")
  }

  func testFavouriteSurvivesRelaunch() throws {
    try fixture("c6-restore")
    let actions = app.buttons["Project actions"]
    XCTAssertTrue(actions.waitForExistence(timeout: 20))
    actions.tap()
    let add = app.buttons["Add to Favourites"]
    XCTAssertTrue(add.waitForExistence(timeout: 6))
    add.tap()
    XCTAssertTrue(add.waitForNonExistence(timeout: 6))
    try fixture("c6-restore")
    XCTAssertTrue(actions.waitForExistence(timeout: 20))
    actions.tap()
    let remove = app.buttons["Remove from Favourites"]
    XCTAssertTrue(remove.waitForExistence(timeout: 6), app.debugDescription)
    remove.tap()
  }

  func testConfirmChangeToEditor() throws {
    try fixture("c6-direct")
    let actions = app.buttons["Project actions"]
    XCTAssertTrue(actions.waitForExistence(timeout: 20))
    actions.tap()
    app.buttons["Project access"].tap()
    let role = target("Change role for Alex (alex@example.com)")
    XCTAssertTrue(role.waitForExistence(timeout: 8), app.debugDescription)
    XCTAssertTrue(target("Change role for Alex (other@example.com)").exists)
    for choice in ["Cancel", "Confirm"] {
      role.tap()
      let editor = target("Editor")
      XCTAssertTrue(editor.waitForExistence(timeout: 5), app.debugDescription)
      editor.tap()
      let warning = app.alerts["Change role for Alex (alex@example.com) from viewer to editor?"]
      XCTAssertTrue(warning.waitForExistence(timeout: 6))
      XCTAssertTrue(warning.staticTexts["Editors can change and delete files, and their agents can too."].exists)
      capture("change-role-" + choice)
      warning.buttons[choice].tap()
    }
    XCTAssertTrue(target("Role changed.").waitForExistence(timeout: 6), app.debugDescription)
  }

  private func fixture(_ name: String) throws {
    continueAfterFailure = false
    XCUIDevice.shared.orientation = .portrait
    app.terminate()
    let fixtureName = name.hasPrefix("c6-") ? name : "c5-" + name
    let url = try XCTUnwrap(URL(string: "\(scheme)://s/\(fixtureName).html"))
    app.open(url)
  }

  #if targetEnvironment(simulator) && !GUEST_FIXTURE && UNIVERSAL_LINKS
    // Let iOS choose the app. Opening the URL on XCUIApplication directly
    // could pass even when the site association is missing.
    private func openUniversalLink(_ path: String) throws {
      let device = XCUIDevice.shared
      if app.state == .runningForeground {
        device.press(.home)
        XCTAssertTrue(app.wait(for: .runningBackground, timeout: 5) || app.state == .runningBackgroundSuspended)
      }
      let url = try XCTUnwrap(URL(string: "https://mobile-preview.elaborat.ing" + path))
      device.system.open(url)
      XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30), "Check the app identity and site association.")
    }

    // The hosted preview enables passkeys. Check the Swift welcome page
    // after its asynchronous settings lookup, without starting a login.
    func testHostedWelcome() {
      continueAfterFailure = false
      XCUIDevice.shared.orientation = .portrait
      app.terminate()
      app.launch()
      XCTAssertTrue(target("Work on this device only").waitForExistence(timeout: 35))
      XCTAssertTrue(app.buttons["Sign in with a passkey"].waitForExistence(timeout: 30))
      capture("hosted-welcome")
      app.buttons["Continue with email"].tap()
      XCTAssertTrue(app.textFields["Email address"].waitForExistence(timeout: 10))
      XCTAssertFalse(app.buttons["Send link"].isEnabled)
      capture("hosted-email")
      app.buttons["Back"].tap()
      XCTAssertTrue(app.buttons["Sign in with a passkey"].waitForExistence(timeout: 10))
    }

    func testUniversalLinks() throws {
      continueAfterFailure = false
      let error = "#error=access_denied&error_code=otp_expired&error_description=Example+expired+link"
      let retry = target("Sign-in didn’t finish. Try again or choose another method.")
      app.terminate()
      XCTAssertEqual(app.state, .notRunning)
      try openUniversalLink("/sign-in")
      XCTAssertTrue(app.navigationBars["Sign in"].waitForExistence(timeout: 30))
      XCTAssertTrue(target("Sign in with a passkey").waitForExistence(timeout: 30))
      XCTAssertFalse(retry.exists)
      capture("sign-in")

      try openUniversalLink("/sign-in" + error)
      XCTAssertTrue(retry.waitForExistence(timeout: 30))
      XCTAssertFalse(
        app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'Example expired link'")).firstMatch.exists
      )
      capture("sign-in-retry")

      try openUniversalLink("/projects/6c0ca1a0-0000-4000-8000-000000000001/welcome.mdx")
      XCTAssertTrue(app.buttons["Full screen"].waitForExistence(timeout: 30))
      XCTAssertTrue(app.navigationBars["welcome.mdx"].waitForExistence(timeout: 10))
      XCTAssertTrue(target("Welcome to elaborat.ing").waitForExistence(timeout: 30))
      capture("welcome")

      try openUniversalLink("/update-password" + error)
      XCTAssertTrue(app.navigationBars["Update password"].waitForExistence(timeout: 30))
      let expired = target("This link has expired or was already used. Send yourself a new one.")
      XCTAssertTrue(expired.waitForExistence(timeout: 30))
      XCTAssertTrue(target("Send a new link").exists)
      capture("expired-reset")

      app.terminate()
      XCTAssertEqual(app.state, .notRunning)
      try openUniversalLink("/sign-in" + error)
      XCTAssertTrue(retry.waitForExistence(timeout: 30))
      capture("cold-sign-in-retry")
    }

    func testUniversalLinkDuringEdit() throws {
      continueAfterFailure = false
      XCUIDevice.shared.orientation = .portrait
      let project = "/projects/6c0ca1a0-0000-4000-8000-000000000001"
      app.terminate()
      try openUniversalLink(project)
      XCTAssertTrue(file("welcome.mdx").waitForExistence(timeout: 30))
      let name = addLinkedDraft()
      let save = app.buttons["Save"]
      capture("before-sign-in")

      try openUniversalLink("/sign-in#error=access_denied")
      XCTAssertTrue(app.navigationBars["Sign in"].waitForExistence(timeout: 30))
      let retry = target("Sign-in didn’t finish. Try again or choose another method.")
      XCTAssertTrue(retry.waitForExistence(timeout: 30))
      capture("sign-in-during-edit")

      // A callback can interrupt editing. The draft must survive process
      // exit and still require the user's explicit Save.
      app.terminate()
      XCTAssertEqual(app.state, .notRunning)
      try openUniversalLink(project + "/" + name)
      XCTAssertTrue(app.navigationBars[name].waitForExistence(timeout: 30))
      XCTAssertTrue(documentStatus("Unsaved").waitForExistence(timeout: 30))
      choose("Source")
      let source = target("Source text")
      let markdown = source.staticTexts["[Itinerary](welcome.mdx)"].firstMatch
      XCTAssertTrue(markdown.waitForExistence(timeout: 12), source.debugDescription)
      XCTAssertTrue(save.wait(for: \.isEnabled, toEqual: true, timeout: 10))
      capture("draft-after-sign-in")
      save.tap()
      XCTAssertTrue(documentStatus("Saved locally").waitForExistence(timeout: 12))

      app.terminate()
      try openUniversalLink(project)
      XCTAssertTrue(file(name).waitForExistence(timeout: 30))
      open(name)
      choose("Rendered")
      XCTAssertTrue(target("Itinerary").waitForExistence(timeout: 12))
      XCTAssertFalse(save.exists)
      capture("saved-after-sign-in")
    }
  #endif

  #if targetEnvironment(simulator) && !GUEST_FIXTURE && BUILD_5_UPGRADE
    // Run the two halves on one disposable simulator. Install the new binary
    // over the old one between tests, retaining WebKit's local data store.
    private var upgradeDraft: String { "Seaside" }

    func testPrepareBuildFiveDraft() {
      continueAfterFailure = false
      XCUIDevice.shared.orientation = .portrait
      app.launch()
      let guest = target("Start writing")
      XCTAssertTrue(guest.waitForExistence(timeout: 35))
      guest.tap()
      let add = app.buttons["Add to project"]
      XCTAssertTrue(add.wait(for: \.isEnabled, toEqual: true, timeout: 25))
      add.tap()
      app.buttons["New note"].tap()
      app.alerts.textFields.firstMatch.typeText(upgradeDraft)
      app.alerts.buttons["Create"].tap()
      XCTAssertTrue(app.buttons["File actions"].waitForExistence(timeout: 15))
      choose("Source")
      XCTAssertTrue(target("Source text").waitForExistence(timeout: 12))
      app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.26)).tap()
      _ = softwareKeyboard()
      app.typeText("[Itinerary](welcome.mdx)")
      XCTAssertTrue(documentStatus("Unsaved").waitForExistence(timeout: 10))
      capture("five-unsaved")
      app.terminate()
    }

    func testRecoverBuildFiveDraft() {
      enter()
      let name = upgradeDraft + ".mdx"
      open(name)
      XCTAssertTrue(documentStatus("Unsaved").waitForExistence(timeout: 15))
      choose("Source")
      let line = target("Source text").staticTexts["[Itinerary](welcome.mdx)"].firstMatch
      XCTAssertTrue(line.waitForExistence(timeout: 12))
      capture("six-unsaved")
      app.buttons["Save"].tap()
      XCTAssertTrue(documentStatus("Saved locally").waitForExistence(timeout: 12))
      app.terminate()
      enter()
      open(name)
      choose("Rendered")
      XCTAssertTrue(target("Itinerary").waitForExistence(timeout: 12))
      XCTAssertFalse(app.buttons["Save"].exists)
      capture("six-saved")
    }
  #endif

  func testWorkspaceStartupRetry() throws {
    try fixture("startup")
    let retry = target("Try again")
    XCTAssertTrue(retry.waitForExistence(timeout: 25), app.debugDescription)
    XCTAssertTrue(app.navigationBars["Projects"].exists)
    XCTAssertTrue(target("The workspace is temporarily unavailable.").exists, app.debugDescription)
    XCTAssertFalse(app.alerts.firstMatch.exists)
    capture("projects-unavailable")
    retry.tap()
    // Only the original link serves these rows. Falling back to / opens the guest list.
    XCTAssertTrue(target("Field notes").waitForExistence(timeout: 20), app.debugDescription)
    XCTAssertTrue(target("Garden plans").exists)
    XCTAssertFalse(retry.exists)
    XCTAssertFalse(app.alerts.firstMatch.exists)
    capture("projects-retried")
  }

  func testLateLibraryStaysOnProjects() throws {
    try fixture("slow-library")
    let retry = target("Try again")
    XCTAssertTrue(retry.waitForExistence(timeout: 35), app.debugDescription)
    XCTAssertTrue(app.navigationBars["Projects"].exists)
    XCTAssertFalse(app.alerts.firstMatch.exists)
    capture("projects-waiting")
    XCTAssertTrue(target("Work on this device only").waitForExistence(timeout: 20), app.debugDescription)
    XCTAssertTrue(app.navigationBars["Projects"].exists)
    XCTAssertFalse(retry.exists)
    XCTAssertFalse(app.navigationBars["Manage projects"].exists)
    XCTAssertFalse(app.alerts.firstMatch.exists)
    capture("projects-arrived")
  }

  private func openProjectSearch() -> XCUIElement {
    let button = app.buttons["Search projects"].exists ? app.buttons["Search projects"] : app.buttons["Search"]
    button.tap()
    let field = app.searchFields["Search projects"]
    XCTAssertTrue(field.waitForExistence(timeout: 8))
    field.tap()
    return field
  }

  private func openFileSearch() -> XCUIElement {
    app.buttons["Search"].firstMatch.tap()
    let field = app.searchFields["Search project files"]
    XCTAssertTrue(field.waitForExistence(timeout: 8))
    return field
  }

  private func resetSearch() {
    let button = app.buttons["close"].exists ? app.buttons["close"] : app.buttons["Cancel"]
    button.tap()
  }

  func testLibraryControls() throws {
    try fixture("library")
    let first = target("Field notes")
    let other = target("Garden plans")
    XCTAssertTrue(first.waitForExistence(timeout: 30), app.debugDescription)
    XCTAssertTrue(other.exists)
    XCTAssertGreaterThanOrEqual(first.frame.minY, app.navigationBars.firstMatch.frame.maxY - 1)
    capture("account-projects")
    let field = openProjectSearch()
    field.typeText("Field")
    XCTAssertTrue(other.waitForNonExistence(timeout: 6))
    XCTAssertTrue(first.isHittable)
    XCTAssertFalse(app.buttons["Back"].exists)
    capture("account-inline-search")
    if UIDevice.current.userInterfaceIdiom == .pad, app.windows.firstMatch.frame.width < 820 {
      for orientation in [UIDeviceOrientation.landscapeLeft, .portrait] {
        rotateWindow(to: orientation)
        XCTAssertTrue(first.wait(for: \.isHittable, toEqual: true, timeout: 8))
        XCTAssertEqual(field.value as? String, "Field")
        XCTAssertFalse(other.exists)
      }
      capture("account-rotated")
    }
    resetSearch()
    XCTAssertTrue(other.waitForExistence(timeout: 6))
    app.buttons["All projects"].tap()
    app.buttons["Work"].tap()
    XCTAssertTrue(other.waitForNonExistence(timeout: 6))
    XCTAssertGreaterThanOrEqual(first.frame.minY, app.navigationBars.firstMatch.frame.maxY - 1)
    capture("account-category")
    app.buttons["New project"].tap()
    XCTAssertTrue(app.alerts["New project"].waitForExistence(timeout: 5))
    app.alerts.buttons["Cancel"].tap()
    XCTAssertTrue(first.isHittable)
  }

  func testContinuousLibrary() throws {
    try fixture("c6-library")
    let field = target("Field notes")
    XCTAssertTrue(field.waitForExistence(timeout: 25))
    field.press(forDuration: 0.7)
    let add = app.buttons["Add to Favourites"]
    XCTAssertTrue(add.waitForExistence(timeout: 6), app.debugDescription)
    add.tap()
    XCTAssertTrue(target("Favourites").waitForExistence(timeout: 6))
    capture("library-saved")
    let search = openProjectSearch()
    search.typeText("Trip 76")
    XCTAssertTrue(target("Trip 76").waitForExistence(timeout: 8))
    XCTAssertFalse(field.exists)
    XCTAssertFalse(app.buttons["Next"].exists)
    app.buttons["All files"].tap()
    XCTAssertTrue(target("Trip 76.mdx").waitForExistence(timeout: 8), app.debugDescription)
    capture("library-file-search")
    app.buttons["Projects"].firstMatch.tap()
    XCTAssertTrue(target("Trip 76").waitForExistence(timeout: 6))
    resetSearch()
    XCTAssertTrue(field.waitForExistence(timeout: 6))
    app.buttons["All projects"].tap()
    app.buttons["Work"].tap()
    XCTAssertFalse(target("Garden plans").exists)
    XCTAssertTrue(app.buttons["Work"].exists)
    capture("filtered-library")
  }

  func testDeletingProjectFilter() throws {
    try checkProjectFilter(useButton: false)
  }

  func testCancellingProjectFilter() throws {
    try checkProjectFilter(useButton: true)
  }

  func testProjectPagingAndRepeatedFileSearch() throws {
    try fixture("c6-paging")
    XCTAssertTrue(target("Field notes").waitForExistence(timeout: 25))
    let search = openProjectSearch()
    search.typeText("Trip 76")
    XCTAssertTrue(target("Loading projects…").waitForExistence(timeout: 6), app.debugDescription)
    XCTAssertFalse(target("No matching projects").exists)
    capture("search-loading")
    app.buttons["All files"].tap()
    XCTAssertTrue(target("File search received").waitForExistence(timeout: 8), app.debugDescription)
    app.buttons["Projects"].firstMatch.tap()
    XCTAssertTrue(target("Trip 76").waitForExistence(timeout: 10), app.debugDescription)
    app.buttons["All files"].tap()
    XCTAssertTrue(target("current.mdx").waitForExistence(timeout: 8), app.debugDescription)
    XCTAssertFalse(target("obsolete.mdx").exists)
    capture("repeated-search")
  }

  func testEmptyFileSearchRefreshes() throws {
    try fixture("c6-refresh")
    XCTAssertTrue(target("Garden plans").waitForExistence(timeout: 25))
    openProjectSearch().typeText("Garden")
    app.buttons["All files"].tap()
    XCTAssertTrue(target("No matching files").waitForExistence(timeout: 8))
    app.open(try XCTUnwrap(URL(string: "\(scheme)://s/refresh.html")))
    XCTAssertTrue(target("Searching…").waitForExistence(timeout: 8), app.debugDescription)
    XCTAssertFalse(target("No matching files").exists)
    capture("search-refresh")
    app.open(try XCTUnwrap(URL(string: "\(scheme)://s/result.html")))
    XCTAssertTrue(target("Garden.md").waitForExistence(timeout: 8), app.debugDescription)
    capture("search-result")
  }

  func testRemovedSearchHitRefreshes() throws { try refreshSearchHit("removed") }
  func testBlockedSearchHitRefreshes() throws { try refreshSearchHit("blocked") }
  func testAvailableSearchHitStaysVisible() throws { try refreshSearchHit("available") }

  private func refreshSearchHit(_ state: String) throws {
    try fixture("c6-refresh-" + state)
    XCTAssertTrue(target("Garden plans").waitForExistence(timeout: 25))
    openProjectSearch().typeText("Garden")
    app.buttons["All files"].tap()
    let old = target("Garden A.md")
    XCTAssertTrue(old.waitForExistence(timeout: 8))
    app.open(try XCTUnwrap(URL(string: "\(scheme)://s/refresh.html")))
    let received = target("Refresh received")
    XCTAssertTrue(received.waitForExistence(timeout: 8), app.debugDescription)
    app.open(try XCTUnwrap(URL(string: "\(scheme)://s/observed.html")))
    XCTAssertTrue(received.waitForNonExistence(timeout: 5))
    capture("pending-" + state)
    XCTAssertEqual(old.exists, state == "available")
    XCTAssertEqual(target("Searching…").exists, state != "available", app.debugDescription)
    XCTAssertFalse(target("No matching files").exists)
    app.open(try XCTUnwrap(URL(string: "\(scheme)://s/result.html")))
    XCTAssertTrue(target("Garden B.md").waitForExistence(timeout: 8))
    XCTAssertFalse(old.exists)
  }

  func testSharedFavouritesInSplitView() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
    continueAfterFailure = false
    XCUIDevice.shared.orientation = .landscapeLeft
    app.launch()
    let travel = app.cells.matching(identifier: "Travel")
    XCTAssertTrue(travel.firstMatch.waitForExistence(timeout: 25), app.debugDescription)
    app.buttons["Account"].tap()
    app.buttons["New Window"].tap()
    let first = travel.element(boundBy: 0)
    let second = travel.element(boundBy: 1)
    XCTAssertTrue(second.wait(for: \.isHittable, toEqual: true, timeout: 16), app.debugDescription)
    XCTAssertTrue(first.isHittable && !first.frame.intersects(second.frame))
    let firstX = first.frame.midX
    first.press(forDuration: 0.7)
    app.buttons["Add to Favourites"].tap()
    // UIKit can expose both the section title and its disclosure button.
    // Verify the rendered rows in each window, independently of header count.
    let added = travel.element(boundBy: 3)
    XCTAssertTrue(added.wait(for: \.isHittable, toEqual: true, timeout: 8), app.debugDescription)
    let visible = travel.allElementsBoundByIndex.filter(\.isHittable)
    let other = visible.filter { abs($0.frame.midX - firstX) > 100 }
    XCTAssertEqual(other.count, 2, app.debugDescription)
    XCTAssertEqual(visible.count, 4, app.debugDescription)
    let headers = app.buttons.matching(identifier: "Collapse Favourites")
    XCTAssertTrue(headers.firstMatch.exists)
    capture("shared-favourites")
    try XCTUnwrap(other.first).press(forDuration: 0.7)
    app.buttons["Remove from Favourites"].tap()
    XCTAssertTrue(headers.firstMatch.waitForNonExistence(timeout: 6))
    XCTAssertTrue(travel.element(boundBy: 2).waitForNonExistence(timeout: 6))
    XCTAssertEqual(travel.count, 2)
    capture("shared-removed")
  }

  func testPartialLibraryFailureKeepsMatches() throws {
    try fixture("c6-failed-page")
    XCTAssertTrue(target("Some projects couldn’t load. Try again.").waitForExistence(timeout: 20))
    let field = openProjectSearch()
    field.typeText("Garden")
    XCTAssertTrue(target("Garden plans").waitForExistence(timeout: 6))
    field.typeText("s")
    XCTAssertTrue(target("Garden plans").waitForNonExistence(timeout: 5))
    XCTAssertFalse(target("No matching projects").exists)
    XCTAssertTrue(target("Some projects couldn’t load. Try again.").exists)
  }

  private func checkProjectFilter(useButton: Bool) throws {
    try fixture("library")
    let garden = target("Garden plans")
    let notes = target("Field notes")
    XCTAssertTrue(garden.waitForExistence(timeout: 30))
    XCTAssertTrue(notes.exists)
    let field = openProjectSearch()
    field.typeText("G")
    XCTAssertTrue(notes.waitForNonExistence(timeout: 6))
    XCTAssertTrue(garden.isHittable)
    if useButton {
      resetSearch()
    }
    else {
      field.typeText(XCUIKeyboardKey.delete.rawValue)
    }
    XCTAssertTrue(notes.waitForExistence(timeout: 10))
    capture(useButton ? "reset-search" : "cleared-search")
    XCTAssertTrue(notes.isHittable)
    XCTAssertTrue(garden.isHittable)
  }

  func testProjectSearchLimit() throws {
    try fixture("library")
    let notes = target("Field notes")
    XCTAssertTrue(notes.waitForExistence(timeout: 30))
    checkSearchLimit(openProjectSearch(), list: "projects", first: notes)
  }

  func testFileSearchLimit() {
    enter()
    let field = openFileSearch()
    checkSearchLimit(field, list: "files", first: file("welcome.mdx"))
  }

  private func checkSearchLimit(_ field: XCUIElement, list: String, first: XCUIElement) {
    field.typeText(String(repeating: "x", count: 201))
    let notice = target("Use 200 characters or fewer.")
    XCTAssertTrue(notice.waitForExistence(timeout: 10))
    XCTAssertFalse(first.exists)
    XCTAssertFalse(target("Try again").exists)
    capture("\(list)-search-limit")
    field.typeText(XCUIKeyboardKey.delete.rawValue)
    XCTAssertTrue(target("No matching \(list)").waitForExistence(timeout: 10))
    XCTAssertFalse(notice.exists)
    resetSearch()
    XCTAssertTrue(first.wait(for: \.isHittable, toEqual: true, timeout: 10))
  }

  func testProjectNotices() throws {
    try fixture("library-change")
    let account = app.buttons["Account"]
    XCTAssertTrue(account.waitForExistence(timeout: 30))
    account.tap()
    let invitations = target("Invitations (2)")
    XCTAssertTrue(invitations.waitForExistence(timeout: 6))
    capture("projects-invitations")
    let management = app.navigationBars["Manage projects"]
    invitations.tap()
    XCTAssertTrue(management.waitForExistence(timeout: 8))
    app.webViews.buttons["Review invitations"].tap()
    back(in: management)

    account.tap()
    let deleted = target("Deleted projects (1)")
    XCTAssertTrue(deleted.waitForExistence(timeout: 8), app.debugDescription)
    XCTAssertFalse(invitations.exists)
    capture("projects-deleted")
    deleted.tap()
    XCTAssertTrue(management.waitForExistence(timeout: 8))
    app.webViews.buttons["Dismiss deletion notice"].tap()
    back(in: management)
    XCTAssertTrue(target("Field notes").waitForExistence(timeout: 8))
    account.tap()
    XCTAssertFalse(deleted.exists)
    XCTAssertFalse(invitations.exists)
  }

  func testAccountChangeDuringSearch() throws {
    try fixture("library-change")
    let field = target("Field notes")
    let garden = target("Garden plans")
    XCTAssertTrue(field.waitForExistence(timeout: 30), app.debugDescription)
    XCTAssertLessThan(field.frame.minY, garden.frame.minY)
    let search = openProjectSearch()
    search.typeText("e")
    XCTAssertTrue(field.isHittable && garden.isHittable)
    XCTAssertFalse(app.buttons["Account"].exists)
    capture("projects-before-account-change")
    garden.tap()
    XCTAssertTrue(target("Sunny coast").waitForExistence(timeout: 8), app.debugDescription)
    XCTAssertTrue(search.waitForNonExistence(timeout: 5))
    XCTAssertFalse(field.exists)
    XCTAssertFalse(garden.exists)
    XCTAssertFalse(target("2 project invitations").exists)
    XCTAssertFalse(app.buttons["Filter projects"].exists)
    XCTAssertFalse(app.alerts.firstMatch.waitForExistence(timeout: 1))
    capture("projects-new-account")
  }

  private func openComment() throws -> (XCUIElement, XCUIElement) {
    try fixture("comments")
    let passage = app.buttons["Comment on passage"]
    XCTAssertTrue(passage.waitForExistence(timeout: 25), app.debugDescription)
    passage.tap()
    let input = app.textViews["comment-composer"]
    XCTAssertTrue(input.waitForExistence(timeout: 12), app.debugDescription)
    XCTAssertEqual(target("Quoted passage").value as? String, "A café by the sea 🌊")
    XCTAssertGreaterThanOrEqual(input.frame.height, 44)
    return (passage, input)
  }

  func testCommentAccessibility() throws {
    let (_, input) = try openComment()
    _ = softwareKeyboard()
    input.typeText("Review this passage.")
    XCTAssertEqual(input.label, "Comment")
    XCTAssertTrue(app.buttons["Post comment"].isHittable)
    capture("comment-accessibility")
    try app.performAccessibilityAudit()
    app.buttons["Post comment"].tap()
    XCTAssertTrue(app.staticTexts["Review this passage."].waitForExistence(timeout: 8))
    XCTAssertEqual(input.label, "Reply")
    capture("discussion-accessibility")
    try app.performAccessibilityAudit()
    app.buttons["Close discussion"].tap()
  }

  func testCommentCaret() throws {
    let (passage, input) = try openComment()
    let keyboard = softwareKeyboard()
    input.typeText("Check the map.")
    input.typeKey(.leftArrow, modifierFlags: [])
    input.typeText("s")
    XCTAssertEqual(input.value as? String, "Check the maps.")
    capture("comment-caret-before")
    if UIDevice.current.userInterfaceIdiom == .pad {
      keyboard.buttons["Hide keyboard"].tap()
      XCTAssertTrue(keyboard.waitForNonExistence(timeout: 6))
      XCTAssertEqual(input.value as? String, "Check the maps.")
      capture("comment-keyboard-hidden")
    }
    app.buttons["Close discussion"].tap()
    XCTAssertTrue(input.waitForNonExistence(timeout: 6))
    passage.tap()
    XCTAssertTrue(input.waitForExistence(timeout: 8))
    XCTAssertTrue(keyboard.waitForExistence(timeout: 6))
    capture("comment-caret-reopened")
    input.typeText(" again")
    capture("comment-caret-after")
    XCTAssertEqual(input.value as? String, "Check the maps again.")

    let close = app.buttons["Close discussion"]
    let position = close.frame
    input.typeKey(.leftArrow, modifierFlags: [.shift])
    // On iPad the simulated hardware key briefly collapses the keyboard,
    // moving the entire sheet while XCTest is calculating the tap.
    if UIDevice.current.userInterfaceIdiom == .pad {
      XCTAssertTrue(close.wait(for: \.frame, toEqual: position, timeout: 6))
    }
    capture("comment-selection-before")
    close.tap()
    XCTAssertTrue(input.waitForNonExistence(timeout: 6))
    passage.tap()
    XCTAssertTrue(input.waitForExistence(timeout: 8))
    XCTAssertTrue(keyboard.waitForExistence(timeout: 6))
    capture("comment-selection-reopened")
    input.typeText("n soon")
    XCTAssertEqual(input.value as? String, "Check the maps again soon.")
    capture("comment-selection-after")
    app.buttons["Post comment"].tap()
    XCTAssertTrue(app.staticTexts["Check the maps again soon."].waitForExistence(timeout: 8))
    XCTAssertTrue(input.waitForExistence(timeout: 8))
    XCTAssertTrue((input.value as? String ?? "").isEmpty)
    XCTAssertFalse(app.buttons["Post comment"].isEnabled)
    app.buttons["Close discussion"].tap()
  }

  func testCommentRotation() throws {
    let (passage, input) = try openComment()
    input.tap()
    let keyboard = softwareKeyboard()
    let draft = "Review the first point.\nKeep the dates as planned.\nShould we call the office?"
    input.typeText(draft)
    let post = app.buttons["Post comment"]
    for orientation in [UIDeviceOrientation.landscapeRight, .landscapeLeft, .portrait] {
      rotateWindow(to: orientation)
      XCTAssertTrue(keyboard.waitForExistence(timeout: 5))
      XCTAssertTrue(post.wait(for: \.isHittable, toEqual: true, timeout: 5))
      XCTAssertEqual(input.value as? String, draft)
      XCTAssertTrue(input.isHittable)
      XCTAssertTrue(app.buttons["Close discussion"].isHittable)
      let quote = target("Quoted passage")
      XCTAssertTrue(quote.isHittable)
      XCTAssertLessThanOrEqual(quote.frame.maxY, input.frame.minY + 1)
      XCTAssertLessThanOrEqual(input.frame.maxY, keyboard.frame.minY + 1)
      XCTAssertLessThanOrEqual(post.frame.maxY, keyboard.frame.minY + 1)
      capture("comment-keyboard-\(orientation.rawValue)")
    }
    app.buttons["Close discussion"].tap()
    XCTAssertTrue(input.waitForNonExistence(timeout: 6))
    passage.tap()
    XCTAssertTrue(input.waitForExistence(timeout: 8))
    XCTAssertEqual(input.value as? String, draft)
  }

  func testRefusedCommentStaysEditable() throws {
    let (_, input) = try openComment()
    input.tap()
    input.typeText("Too long")
    app.buttons["Post comment"].tap()
    XCTAssertTrue(target("Shorten the comment.").waitForExistence(timeout: 6))
    XCTAssertFalse(app.buttons["Retry"].exists)
    XCTAssertTrue(input.isEnabled)
    input.tap()
    _ = softwareKeyboard()
    input.tap(withNumberOfTaps: 3, numberOfTouches: 1)
    input.typeText("Short")
    XCTAssertEqual(input.value as? String, "Short")
    XCTAssertFalse(target("Shorten the comment.").exists)
    app.buttons["Post comment"].tap()
    XCTAssertTrue(app.staticTexts["Short"].waitForExistence(timeout: 8), app.debugDescription)
  }

  func testOfflineCommentDraft() throws {
    let (passage, input) = try openComment()
    input.tap()
    input.typeText("Offline draft")
    let post = app.buttons["Post comment"]
    post.tap()
    XCTAssertTrue(target("Comments need a connection.").waitForExistence(timeout: 8))
    capture("comment-offline")
    XCTAssertTrue(input.exists)
    XCTAssertEqual(input.value as? String, "Offline draft")
    XCTAssertFalse(post.exists && post.isEnabled)
    input.coordinate(withNormalizedOffset: CGVector(dx: 0.08, dy: 0.5)).press(forDuration: 1)
    XCTAssertTrue(target("Copy").waitForExistence(timeout: 5))
    capture("comment-copy")
    input.tap()
    app.buttons["Close discussion"].tap()
    XCTAssertTrue(input.waitForNonExistence(timeout: 8))
    passage.tap()
    XCTAssertTrue(input.waitForExistence(timeout: 8))
    XCTAssertEqual(input.value as? String, "Offline draft")
    XCTAssertTrue(post.wait(for: \.isEnabled, toEqual: true, timeout: 8))
    input.tap()
    input.typeText(" restored")
    XCTAssertEqual(input.value as? String, "Offline draft restored")
    post.tap()
    XCTAssertTrue(app.staticTexts["Offline draft restored"].waitForExistence(timeout: 8))
    capture("comment-online")
  }

  func testLongCommentDraft() throws {
    try fixture("comments")
    let open = app.buttons["Open long draft"]
    XCTAssertTrue(open.waitForExistence(timeout: 20))
    open.tap()
    let input = app.textViews["comment-composer"]
    XCTAssertTrue(input.waitForExistence(timeout: 15))
    input.typeText("!")
    let expected = String(repeating: "A", count: 200_000) + "!"
    XCTAssertTrue(input.value as? String == expected)
    XCTAssertFalse(app.buttons["Post comment"].isEnabled)
    app.buttons["Comment actions"].tap()
    app.buttons["More actions"].tap()
    XCTAssertTrue(target("Shorten your draft before opening the full discussion.").waitForExistence(timeout: 8))
    XCTAssertTrue(input.value as? String == expected)
    app.buttons["Close discussion"].tap()
    XCTAssertTrue(input.waitForNonExistence(timeout: 8))
    app.buttons["Comment on passage"].tap()
    XCTAssertTrue(input.waitForExistence(timeout: 15))
    XCTAssertTrue(input.value as? String == expected)
    input.typeText("?")
    XCTAssertTrue(input.value as? String == expected + "?")
    capture("comment-long-restored")
    try checkDraftRendering(input)
  }

  // A blank field can still expose every character and its caret to VoiceOver.
  // The repeated letters must produce contrast across the field in either appearance.
  private func checkDraftRendering(_ input: XCUIElement) throws {
    let image = try XCTUnwrap(input.screenshot().image.cgImage)
    let width = 128
    let height = 48
    var pixels = [UInt8](repeating: 0, count: width * height)
    try pixels.withUnsafeMutableBytes { bytes in
      let context = try XCTUnwrap(
        CGContext(
          data: bytes.baseAddress,
          width: width,
          height: height,
          bitsPerComponent: 8,
          bytesPerRow: width,
          space: CGColorSpaceCreateDeviceGray(),
          bitmapInfo: CGImageAlphaInfo.none.rawValue
        )
      )
      context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    }
    let edges = zip(pixels, pixels.dropFirst()).filter { abs(Int($0) - Int($1)) > 32 }
    XCTAssertGreaterThan(edges.count, width, "The draft has text but the field looks blank.")
  }

  func testCommentRetry() throws {
    let (passage, input) = try openComment()
    input.tap()
    input.typeText("A draft.")
    app.buttons["Close discussion"].tap()
    XCTAssertTrue(input.waitForNonExistence(timeout: 6))
    passage.tap()
    XCTAssertTrue(input.waitForExistence(timeout: 8))
    XCTAssertEqual(input.value as? String, "A draft.")
    app.buttons["Post comment"].tap()
    XCTAssertTrue(app.staticTexts["A draft."].waitForExistence(timeout: 6))
    input.tap()
    input.typeText("One reply.")
    app.buttons["Post comment"].tap()
    XCTAssertTrue(app.buttons["Retry"].waitForExistence(timeout: 6))
    XCTAssertEqual(input.value as? String, "One reply.")
    capture("comment-retry")
    app.buttons["Retry"].tap()
    XCTAssertTrue(app.staticTexts["One reply."].waitForExistence(timeout: 6))
    XCTAssertEqual(app.staticTexts.matching(identifier: "One reply.").count, 1)
    XCTAssertTrue(input.wait(for: \.isEnabled, toEqual: true, timeout: 6))
    XCTAssertTrue((input.value as? String ?? "").isEmpty)
    capture("comment-sent")
    input.tap()
    input.typeText("Keep this reply.")
    let grabber = app.buttons["Sheet Grabber"]
    let handle = grabber.exists ? grabber : app.navigationBars["Discussion"]
    let start = handle.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
    let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.95))
    start.press(forDuration: 0.15, thenDragTo: end, withVelocity: .fast, thenHoldForDuration: 0.1)
    XCTAssertTrue(input.waitForNonExistence(timeout: 6), app.debugDescription)
    XCTAssertTrue(target("Draft retained. Reopen the passage.").waitForExistence(timeout: 6))
    passage.tap()
    XCTAssertTrue(input.waitForExistence(timeout: 8))
    XCTAssertEqual(input.value as? String, "Keep this reply.")
    capture("comment-after-swipe")
    app.buttons["Comment actions"].tap()
    app.buttons["More actions"].tap()
    XCTAssertTrue(input.waitForNonExistence(timeout: 6))
    XCTAssertTrue(target("Full discussion has 2 posts. Draft: Keep this reply.").waitForExistence(timeout: 6))
    app.buttons["Discard full discussion draft"].tap()
    passage.tap()
    XCTAssertTrue(input.waitForExistence(timeout: 8))
    let value = input.value as? String ?? ""
    XCTAssertTrue(value.isEmpty || value == input.placeholderValue)
    XCTAssertFalse(app.buttons["Post comment"].isEnabled)
    app.buttons["Close discussion"].tap()
  }

  private var sideBackButton: XCUIElement {
    // UIKit can move Back to the Duo side toolbar, leaving only the title above the content.
    app.toolbars.buttons.matching(NSPredicate(format: "identifier == 'BackButton' OR label == 'Back'")).firstMatch
  }

  private func back(in bar: XCUIElement) {
    let side = sideBackButton
    let button = side.exists ? side : bar.buttons.element(boundBy: 0)
    XCTAssertTrue(button.waitForExistence(timeout: 10), app.debugDescription)
    button.tap()
  }

  private func backFromEditor() {
    // A split view has two navigation bars. The sidebar has its own Back and Search.
    back(in: app.navigationBars.containing(.button, identifier: "File actions").firstMatch)
  }

  private func openPreferences() {
    app.launch()
    XCTAssertTrue(target("Work on this device only").waitForExistence(timeout: 30))
    app.buttons["Project actions"].tap()
    let preferences = app.buttons["Display & Reading"]
    XCTAssertTrue(preferences.waitForExistence(timeout: 6), app.debugDescription)
    preferences.tap()
    XCTAssertTrue(app.segmentedControls.buttons["System"].waitForExistence(timeout: 8))
  }

  func testDisplayAndReading() {
    continueAfterFailure = false
    XCUIDevice.shared.orientation = .portrait
    openPreferences()
    let mode = app.segmentedControls.buttons
    let original = ["System", "Dark", "Light"].first { mode[$0].isSelected } ?? "System"
    let next = original == "Dark" ? "Light" : "Dark"
    mode[next].tap()
    XCTAssertTrue(mode[next].isSelected)
    capture("display-settings")
    app.buttons["Done"].tap()
    XCTAssertTrue(app.buttons["Done"].waitForNonExistence(timeout: 6))
    openPreferences()
    XCTAssertTrue(mode[next].isSelected)
    mode[original].tap()
    app.buttons["Done"].tap()
    XCTAssertTrue(app.buttons["Done"].waitForNonExistence(timeout: 6))
  }

  private func createItem(_ kind: String, name: String, submitWithReturn: Bool = false) {
    let add = app.buttons["New file or folder"]
    let input = app.alerts.textFields.firstMatch
    XCTAssertTrue(add.wait(for: \.isEnabled, toEqual: true, timeout: 10))
    add.tap()
    XCTAssertTrue(app.buttons["Import from Files"].waitForExistence(timeout: 6))
    app.buttons[kind].tap()
    if submitWithReturn {
      input.typeText(name + "\n")
    }
    else {
      input.typeText(name)
      app.alerts.buttons["Create"].tap()
    }
    XCTAssertTrue(app.alerts.firstMatch.waitForNonExistence(timeout: 8))
  }

  private func dismissKeyboardTutorial() {
    let tutorial = app.buttons["Continue"].firstMatch
    if tutorial.waitForExistence(timeout: 2) { tutorial.tap() }
  }

  private func softwareKeyboard() -> XCUIElement {
    let keyboard = app.keyboards.firstMatch
    XCTAssertTrue(keyboard.waitForExistence(timeout: 8), app.debugDescription)
    // On a fresh simulator the keyboard can exist behind the slide-to-type tutorial.
    dismissKeyboardTutorial()
    // iPadOS 26 labels the space bar with a single space. Duo also exposes
    // zero-size padding before the first letter, so wait for the space bar.
    let space = keyboard.keys.matching(
      NSPredicate(format: "label IN %@ OR identifier == 'space'", [" ", "space"])
    ).firstMatch
    XCTAssertTrue(space.wait(for: \.isHittable, toEqual: true, timeout: 8), app.debugDescription)
    return keyboard
  }

  func testSourceMenuWithCollapsedKeyboard() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
    enter()
    open("welcome.mdx")
    choose("Source")
    // Syntax highlighting can split the heading into several accessibility elements.
    let source = target("Source text")
    XCTAssertTrue(source.waitForExistence(timeout: 12), app.debugDescription)
    // The Source accessibility frame can extend past the current viewport.
    let window = app.windows.firstMatch
    window.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.26)).tap()
    XCTAssertTrue(app.webViews.buttons["Hide keyboard"].firstMatch.waitForExistence(timeout: 8), app.debugDescription)
    // iPadOS remembers the collapsed keyboard between launches. Opening the
    // menu changes the keyboard frame again while Source still has focus.
    let collapse = app.keyboards.buttons["Hide keyboard"].firstMatch
    if collapse.wait(for: \.isHittable, toEqual: true, timeout: 3) {
      collapse.tap()
      XCTAssertTrue(collapse.wait(for: \.isHittable, toEqual: false, timeout: 8))
    }
    capture("source-collapsed")
    app.buttons["File actions"].tap()
    let rendered = app.buttons["Rendered"]
    XCTAssertTrue(rendered.wait(for: \.isHittable, toEqual: true, timeout: 6), app.debugDescription)
    capture("source-collapsed-menu")
    rendered.tap()
    XCTAssertTrue(app.buttons["Share"].waitForExistence(timeout: 10))
  }

  // With highlighted Markdown, WebKit reports only the first run as the text view's value.
  // The line's static text children carry the complete source in reading order.
  private func expectSourceLine(_ expected: String, line: UInt = #line) {
    let source = target("Source text")
    let predicate = NSPredicate { _, _ in
      MainActor.assumeIsolated {
        guard let snapshot = try? source.snapshot() else { return false }
        let row = snapshot.children.first { $0.elementType == .other }
        let runs = (row?.children ?? snapshot.children).filter { $0.elementType == .staticText }
        let text = runs.isEmpty ? snapshot.value as? String : runs.map(\.label).joined()
        return text == expected
      }
    }
    if predicate.evaluate(with: nil) { return }
    let match = XCTNSPredicateExpectation(predicate: predicate, object: nil)
    XCTAssertEqual(XCTWaiter.wait(for: [match], timeout: 8), .completed, "Expected \(expected) in Source", line: line)
  }

  /// The hardware shortcut diagnostic uses a UIKit field, independent of
  /// WebKit and of the app's editor key map. Never create the test note.
  func testHardwareSelectAll() {
    enter()
    let add = app.buttons["New file or folder"]
    XCTAssertTrue(add.wait(for: \.isEnabled, toEqual: true, timeout: 10))
    add.tap()
    app.buttons["New note"].tap()
    let input = app.alerts.textFields.firstMatch
    XCTAssertTrue(input.waitForExistence(timeout: 8))
    defer { app.alerts.buttons["Cancel"].tap() }
    input.typeText("Starting")
    for word in ["One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight"] {
      input.typeKey("a", modifierFlags: [.command])
      input.typeText(word)
      XCTAssertEqual(input.value as? String, word, "The system text field did not receive Select All.")
      if input.value as? String != word { break }
    }
  }

  func testSourceKeyboardShortcuts() {
    enter()
    let name = "Shortcuts " + UUID().uuidString.prefix(5)
    createItem("New note", name: name)
    XCTAssertTrue(app.buttons["File actions"].waitForExistence(timeout: 15))
    choose("Source")
    let source = target("Source text")
    XCTAssertTrue(source.waitForExistence(timeout: 15), app.debugDescription)
    app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.26)).tap()
    // The hardware keyboard can leave only the iPad shortcut bar visible.
    dismissKeyboardTutorial()
    app.typeText("Pineapple")
    expectSourceLine("Pineapple")
    source.typeKey("a", modifierFlags: [.command])
    source.typeKey("b", modifierFlags: [.command])
    capture("keys-bold")
    expectSourceLine("**Pineapple**")
    source.typeKey("b", modifierFlags: [.command])
    expectSourceLine("Pineapple")
    source.typeKey("i", modifierFlags: [.command])
    expectSourceLine("*Pineapple*")
    source.typeKey("z", modifierFlags: [.command])
    expectSourceLine("Pineapple")
    source.typeKey("z", modifierFlags: [.command, .shift])
    expectSourceLine("*Pineapple*")
    XCTAssertTrue(documentStatus("Unsaved").waitForExistence(timeout: 6))
    source.typeKey("s", modifierFlags: [.command])
    XCTAssertTrue(documentStatus("Saved locally").waitForExistence(timeout: 10))
    capture("keys-saved")
    app.terminate()
    enter()
    open(name + ".mdx")
    choose("Source")
    XCTAssertTrue(source.waitForExistence(timeout: 10))
    expectSourceLine("*Pineapple*")
    capture("keys-reopened")
  }

  func testSourceFormattingAndRotation() {
    enter()
    let name = "Formatting " + UUID().uuidString.prefix(5)
    createItem("New note", name: name)
    XCTAssertTrue(app.buttons["File actions"].waitForExistence(timeout: 15))
    choose("Source")
    let source = target("Source text")
    XCTAssertTrue(source.waitForExistence(timeout: 15), app.debugDescription)
    capture("format-initial")
    let window = app.windows.firstMatch
    window.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.26)).tap()
    let keyboard = softwareKeyboard()
    let bold = app.buttons["Bold"].firstMatch
    let undo = app.buttons["Undo"].firstMatch
    XCTAssertTrue(bold.waitForExistence(timeout: 10), app.debugDescription)
    capture("format-keyboard")
    XCTAssertTrue(bold.isHittable)
    XCTAssertLessThanOrEqual(bold.frame.maxY, keyboard.frame.minY + 1)
    app.typeText("Pineapple")
    expectSourceLine("Pineapple")
    let word = source.staticTexts["Pineapple"].firstMatch
    XCTAssertTrue(word.waitForExistence(timeout: 8))
    word.doubleTap()
    capture("format-selected")
    bold.tap()
    capture("format-bold")
    expectSourceLine("**Pineapple**")
    bold.tap()
    expectSourceLine("Pineapple")
    capture("format-toggled")
    bold.tap()
    expectSourceLine("**Pineapple**")
    XCTAssertTrue(undo.isHittable)
    undo.tap()
    capture("format-undo")
    expectSourceLine("Pineapple")
    app.buttons["Redo"].firstMatch.tap()
    expectSourceLine("**Pineapple**")
    capture("format-redo")
    defer { XCUIDevice.shared.orientation = .portrait }
    for orientation in [UIDeviceOrientation.landscapeLeft, .landscapeRight, .portrait] {
      XCUIDevice.shared.orientation = orientation
      let frames = NSPredicate { _, _ in
        MainActor.assumeIsolated {
          let frame = window.frame
          return (frame.width > frame.height) == orientation.isLandscape
            && keyboard.frame.minY < frame.height && keyboard.frame.maxY <= frame.height + 1
            && keyboard.frame.midX <= frame.width
        }
      }
      let ready = XCTNSPredicateExpectation(predicate: frames, object: nil)
      XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 6), .completed)
      XCTAssertTrue(keyboard.exists)
      XCTAssertTrue(undo.isHittable)
      XCTAssertLessThanOrEqual(undo.frame.maxY, keyboard.frame.minY + 1)
      expectSourceLine("**Pineapple**")
      capture("format-rotation-\(orientation.rawValue)")
    }
    app.webViews.buttons["Hide keyboard"].firstMatch.tap()
    XCTAssertTrue(keyboard.waitForNonExistence(timeout: 6))
    let save = app.buttons["Save"]
    if save.exists {
      save.tap()
      XCTAssertTrue(save.waitForNonExistence(timeout: 10))
    }
    choose("Rendered")
    XCTAssertTrue(app.buttons["Share"].waitForExistence(timeout: 8))
    XCTAssertTrue(target("Pineapple").waitForExistence(timeout: 12), app.debugDescription)
    capture("format-rendered")
    backFromEditor()
    XCTAssertTrue(file(name + ".mdx").waitForExistence(timeout: 10))
    app.terminate()
    enter()
    open(name + ".mdx")
    choose("Source")
    XCTAssertTrue(source.waitForExistence(timeout: 10))
    capture("format-reopened")
    expectSourceLine("**Pineapple**")
  }

  func testFileManagement() {
    enter()
    let folder = "Group " + UUID().uuidString.prefix(5)
    let original = "Original " + UUID().uuidString.prefix(5)
    let renamed = "Final " + UUID().uuidString.prefix(5) + ".mdx"
    let input = app.alerts.textFields.firstMatch

    func menu(_ name: String, action: String) {
      let row = file(name)
      XCTAssertTrue(row.waitForExistence(timeout: 10))
      row.press(forDuration: 1)
      let button = app.buttons[action].firstMatch
      XCTAssertTrue(button.waitForExistence(timeout: 8), app.debugDescription)
      if action == "Rename" { capture("file-menu") }
      button.tap()
    }

    createItem("New folder", name: folder)
    XCTAssertTrue(file(folder).waitForExistence(timeout: 10))
    createItem("New note", name: original)
    backFromEditor()
    menu(original + ".mdx", action: "Rename")
    XCTAssertTrue(input.waitForExistence(timeout: 8))
    let length = (input.value as? String)?.count ?? 0
    input.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: length) + renamed)
    XCTAssertEqual(input.value as? String, renamed)
    input.typeText("\n")
    XCTAssertTrue(app.alerts["Rename file"].waitForNonExistence(timeout: 8), app.debugDescription)
    XCTAssertTrue(file(renamed).waitForExistence(timeout: 15), app.debugDescription)
    menu(renamed, action: "Move")
    let destination = app.buttons[String(folder)].firstMatch
    XCTAssertTrue(destination.waitForExistence(timeout: 10), app.debugDescription)
    destination.tap()
    let move = app.buttons["Move here"]
    XCTAssertTrue(move.wait(for: \.isEnabled, toEqual: true, timeout: 10))
    capture("file-move")
    move.tap()
    XCTAssertTrue(file(renamed).waitForNonExistence(timeout: 12))
    file(folder).tap()
    menu(renamed, action: "Delete")
    XCTAssertTrue(app.alerts.buttons["Delete"].waitForExistence(timeout: 15), app.debugDescription)
    capture("file-delete-cancel")
    app.alerts.buttons["Cancel"].tap()
    XCTAssertTrue(file(renamed).isHittable)
    menu(renamed, action: "Duplicate")
    backFromEditor()
    let copy = renamed.replacingOccurrences(of: ".mdx", with: " copy.mdx")
    XCTAssertTrue(file(copy).waitForExistence(timeout: 12), app.debugDescription)
    XCTAssertTrue(file(renamed).exists)
    capture("file-copies")

    back(in: app.navigationBars.firstMatch)
    XCTAssertTrue(file(folder).waitForExistence(timeout: 10))
    XCTAssertEqual(file(folder).label, "\(folder), folder")
    let search = openFileSearch()
    search.typeText(renamed)
    let result = file(renamed)
    XCTAssertTrue(result.waitForExistence(timeout: 10))
    XCTAssertEqual(result.label, "\(renamed), note")
    XCTAssertEqual(result.value as? String, String(folder))
    capture("file-search-folder")
  }

  #if targetEnvironment(simulator) && GUEST_FIXTURE
    func testExternalArticle() throws {
      try fixture("provider")
      let article = app.webViews.links["Read article"].firstMatch
      XCTAssertTrue(article.wait(for: \.isHittable, toEqual: true, timeout: 15))
      article.tap()
      let done = app.buttons["Done"].firstMatch
      XCTAssertTrue(done.waitForExistence(timeout: 15), app.debugDescription)
      XCTAssertEqual(app.state, .runningForeground)
      capture("external-article")
      done.tap()
      XCTAssertTrue(article.wait(for: \.isHittable, toEqual: true, timeout: 8))
      XCTAssertTrue(app.webViews.buttons["Start test sign-in"].firstMatch.exists)
    }

    // This guest has no associated domain for localhost. The system rejects
    // an HTTPS callback before contacting the reserved test provider.
    func testProviderUnavailableAndRetry() throws {
      try fixture("provider")
      let start = app.webViews.buttons["Start test sign-in"].firstMatch
      let alert = app.alerts.firstMatch
      for attempt in 1...2 {
        XCTAssertTrue(start.wait(for: \.isHittable, toEqual: true, timeout: 15))
        start.tap()
        XCTAssertTrue(alert.waitForExistence(timeout: 10))
        XCTAssertTrue(alert.staticTexts["Sign-in didn’t finish. Try again or use an email link."].exists)
        capture("provider-unavailable-\(attempt)")
        alert.buttons["Close"].tap()
        XCTAssertTrue(alert.waitForNonExistence(timeout: 8))
        XCTAssertTrue(start.wait(for: \.isHittable, toEqual: true, timeout: 8))
      }
    }
  #endif

  func testSignInEntry() {
    continueAfterFailure = false
    XCUIDevice.shared.orientation = .portrait
    app.launch()
    let signIn = target("Use a password")
    XCTAssertTrue(signIn.waitForExistence(timeout: 25))
    signIn.tap()
    let bar = app.navigationBars["Sign in"]
    XCTAssertTrue(bar.waitForExistence(timeout: 12))
    XCTAssertTrue(app.webViews.textFields.firstMatch.waitForExistence(timeout: 12), app.debugDescription)
    XCTAssertFalse(app.webViews.staticTexts["Sign in"].exists)
    capture("sign-in")
    back(in: bar)
    XCTAssertTrue(target("Work on this device only").waitForExistence(timeout: 10))
  }

  func testSearchAllFiles() {
    // A new guest's sample project is created on first open.
    enter()
    back(in: app.navigationBars.firstMatch)
    XCTAssertTrue(target("Work on this device only").waitForExistence(timeout: 25))
    app.buttons["Project actions"].tap()
    app.buttons["Search all files"].tap()
    let field = target("Search projects and documents")
    XCTAssertTrue(field.waitForExistence(timeout: 15), app.debugDescription)
    field.tap()
    field.typeText("welcome")
    // WebKit on iPad groups the project and filename under one link.
    let result = app.descendants(matching: .any).matching(
      NSPredicate(format: "label BEGINSWITH %@", "welcome.mdx")
    ).firstMatch
    XCTAssertTrue(result.waitForExistence(timeout: 15), app.debugDescription)
    capture("search-all")
    result.tap()
    XCTAssertTrue(app.buttons["File actions"].waitForExistence(timeout: 15))
    backFromEditor()
    XCTAssertTrue(field.waitForExistence(timeout: 12), app.debugDescription)
    XCTAssertEqual(field.value as? String, "welcome")
    XCTAssertTrue(result.waitForExistence(timeout: 12))
    capture("search-restored")
    back(in: app.navigationBars["Search"])
    XCTAssertTrue(target("Work on this device only").waitForExistence(timeout: 10))
    XCTAssertFalse(app.keyboards.firstMatch.exists)
  }

  private func shareWelcome() {
    enter()
    open("welcome.mdx")
    let share = app.buttons["Share"]
    XCTAssertTrue(share.wait(for: \.isHittable, toEqual: true, timeout: 20), app.debugDescription)
    share.tap()
    app.buttons["Share a copy"].tap()
    let sheet = app.otherElements["ActivityListView"].firstMatch
    let files = target("Save to Files")
    XCTAssertTrue(sheet.waitForExistence(timeout: 6) || files.waitForExistence(timeout: 8))
  }

  #if targetEnvironment(simulator) && GUEST_FIXTURE
    func testStopWhileSharing() {
      shareWelcome()
      app.terminate()
      enter()
      open("welcome.mdx")
      XCTAssertTrue(app.buttons["File actions"].waitForExistence(timeout: 10))
    }
  #endif

  func testShareCancellation() {
    shareWelcome()
    let share = app.buttons["Share"]
    let sheet = app.otherElements["ActivityListView"].firstMatch
    let files = target("Save to Files")
    // Do not capture the device's share contacts or activate a destination.
    let close = app.buttons["Close"].firstMatch
    if UIDevice.current.userInterfaceIdiom == .pad {
      // Swiping the activity list scrolls the popover instead of dismissing it.
      app.coordinate(withNormalizedOffset: CGVector(dx: 0.06, dy: 0.55)).tap()
    }
    else if close.wait(for: \.isHittable, toEqual: true, timeout: 4) {
      close.tap()
    }
    else {
      // A compact activity popover can cover the old dismissal point at the top.
      let lower = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.8))
      if sheet.exists, sheet.frame.maxY < lower.screenPoint.y {
        lower.tap()
      }
      else {
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.07, dy: 0.10)).tap()
      }
    }
    XCTAssertTrue(sheet.waitForNonExistence(timeout: 8))
    XCTAssertTrue(files.waitForNonExistence(timeout: 8))
    XCTAssertTrue(share.isHittable)
    XCTAssertTrue(app.buttons["Document view"].exists)
    XCTAssertFalse(target("Downloaded welcome.mdx.").exists)
  }

  private var usesAccessibilityText: Bool {
    UIApplication.shared.preferredContentSizeCategory.isAccessibilityCategory
  }

  func testTabletProjectWindows() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
    enter()
    let name = "Sketchbook " + UUID().uuidString.prefix(5)
    createItem("New note", name: name)
    XCTAssertTrue(app.buttons["File actions"].waitForExistence(timeout: 15))
    choose("Source")
    let source = target("Source text")
    XCTAssertTrue(source.waitForExistence(timeout: 12))
    source.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.26)).tap()
    _ = softwareKeyboard()
    app.typeText("Tangerine")
    let text = source.staticTexts["Tangerine"].firstMatch
    XCTAssertTrue(text.waitForExistence(timeout: 12), app.debugDescription)
    app.webViews.buttons["Hide keyboard"].firstMatch.tap()
    XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 8))
    let save = app.buttons["Save"]
    XCTAssertTrue(save.wait(for: \.isEnabled, toEqual: true, timeout: 10))
    capture("window-pending")
    let originalWidth = source.frame.width
    choose("New Window")
    let guest = target("Work on this device only")
    XCTAssertTrue(guest.wait(for: \.isHittable, toEqual: true, timeout: 30), app.debugDescription)
    // A full-screen window can leave the prior scene in the accessibility
    // tree. Only treat the windows as a pair if both accept input.
    let beside = save.isHittable && !source.frame.intersects(guest.frame)
    capture("window-projects")
    XCTAssertFalse(app.navigationBars["Projects"].buttons["Back"].exists)
    guest.tap()
    XCTAssertTrue(save.wait(for: \.isHittable, toEqual: true, timeout: 20), app.debugDescription)
    XCTAssertTrue(text.waitForExistence(timeout: 10), app.debugDescription)
    XCTAssertEqual(app.buttons.matching(identifier: "File actions").count, 1)
    if beside {
      XCTAssertTrue(guest.isHittable)
      XCTAssertLessThanOrEqual(source.frame.width, originalWidth)
      XCTAssertFalse(source.frame.intersects(guest.frame))
    }
    let bar = app.navigationBars.containing(.button, identifier: "File actions").firstMatch
    // Back, Save and File actions. A Back override can cause UIKit to
    // synthesize a second, unlabeled button in a collapsed split view.
    XCTAssertEqual(bar.buttons.count, 3, bar.debugDescription)
    capture("window-return")
    backFromEditor()
    let keep = app.alerts.buttons["Keep editing"]
    XCTAssertTrue(keep.waitForExistence(timeout: 8), app.debugDescription)
    capture("window-save-alert")
    keep.tap()
    XCTAssertTrue(text.waitForExistence(timeout: 10))
    save.tap()
    XCTAssertTrue(save.waitForNonExistence(timeout: 10))

    let link = try XCTUnwrap(URL(string: "\(scheme)://projects/6c0ca1a0-0000-4000-8000-000000000001/welcome.mdx"))
    app.open(link)
    XCTAssertTrue(app.navigationBars["welcome.mdx"].firstMatch.waitForExistence(timeout: 20), app.debugDescription)
    XCTAssertTrue(text.waitForNonExistence(timeout: 10), app.debugDescription)
    capture("window-link")
    backFromEditor()
    XCTAssertTrue(file(name + ".mdx").waitForExistence(timeout: 10))
    open(name + ".mdx")
    choose("Source")
    XCTAssertTrue(text.waitForExistence(timeout: 12), app.debugDescription)
    XCTAssertFalse(save.exists)
  }

  #if targetEnvironment(simulator) && GUEST_FIXTURE && SCENE_RECOVERY
    // QA/test-scenes.sh terminates this disposable guest after the Home press.
    func testWindowRestoration() throws {
      try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
      enter()
      createItem("New folder", name: "Scenes")
      let folder = file("Scenes")
      XCTAssertTrue(folder.waitForExistence(timeout: 12))
      folder.staticTexts["Scenes"].tap()
      XCTAssertTrue(app.navigationBars["Scenes"].waitForExistence(timeout: 8))
      createItem("New note", name: "Inside")
      let note = app.navigationBars["Inside.mdx"].firstMatch
      XCTAssertTrue(note.waitForExistence(timeout: 15))
      choose("Source")
      let source = target("Source text")
      XCTAssertTrue(source.waitForExistence(timeout: 12))
      source.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.26)).tap()
      _ = softwareKeyboard()
      let draft = "A second window"
      app.typeText(draft)
      expectSourceLine(draft)
      app.webViews.buttons["Hide keyboard"].firstMatch.tap()
      XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 8))
      let save = app.buttons["Save"]
      XCTAssertTrue(save.wait(for: \.isEnabled, toEqual: true, timeout: 10))
      choose("New Window")
      let guest = target("Work on this device only")
      XCTAssertTrue(guest.wait(for: \.isHittable, toEqual: true, timeout: 20))
      XCTAssertTrue(note.exists, app.debugDescription)
      // Split View keeps both windows interactive. In a stacked pair,
      // bringing the editor forward covers the Projects button.
      let beside = save.isHittable && !source.frame.intersects(guest.frame)
      if #unavailable(iOS 26.0) { XCTAssertTrue(beside, "Run in iPad Split View with both windows visible.") }
      func checkProjectsWindow() {
        XCTAssertTrue(guest.exists, app.debugDescription)
        if beside { XCTAssertTrue(guest.isHittable) }
        XCTAssertEqual(app.buttons.matching(identifier: "File actions").count, 1)
      }
      XCTAssertFalse(app.navigationBars["Projects"].buttons["Back"].exists)
      capture("pair-before")
      guest.tap()
      XCTAssertTrue(note.wait(for: \.isHittable, toEqual: true, timeout: 10))
      checkProjectsWindow()
      XCUIDevice.shared.press(.home)
      XCTAssertTrue(app.wait(for: .runningBackground, timeout: 5) || app.state == .runningBackgroundSuspended)
      capture("interrupt-scenes")
      XCTAssertTrue(app.wait(for: .notRunning, timeout: 30))
      app.activate()
      XCTAssertTrue(app.wait(for: .runningForeground, timeout: 20))
      XCTAssertTrue(note.waitForExistence(timeout: 35), app.debugDescription)
      if beside { XCTAssertTrue(guest.waitForExistence(timeout: 15), app.debugDescription) }
      XCTAssertEqual(app.buttons.matching(identifier: "File actions").count, 1)
      XCTAssertTrue(save.wait(for: \.isEnabled, toEqual: true, timeout: 12))
      choose("Source")
      expectSourceLine(draft)
      capture("pair-restored")

      // In Split View both scenes must restore together. With stacked
      // windows iPadOS reconnects the foreground editor on activation.
      // Open Projects over it again and deliver the link there.
      if !beside {
        choose("New Window")
        XCTAssertTrue(guest.wait(for: \.isHittable, toEqual: true, timeout: 20), app.debugDescription)
        XCTAssertTrue(note.exists)
        capture("stacked-projects")
      }
      let link = try XCTUnwrap(URL(string: "\(scheme)://projects/6c0ca1a0-0000-4000-8000-000000000001/welcome.mdx"))
      app.open(link)
      XCTAssertTrue(
        app.navigationBars["welcome.mdx"].wait(for: \.isHittable, toEqual: true, timeout: 25),
        app.debugDescription
      )
      XCTAssertTrue(save.waitForNonExistence(timeout: 10))
      checkProjectsWindow()
      capture("pair-link")
      backFromEditor()
      XCTAssertTrue(folder.waitForExistence(timeout: 12))
      folder.staticTexts["Scenes"].tap()
      open("Inside.mdx")
      XCTAssertTrue(save.wait(for: \.isEnabled, toEqual: true, timeout: 12))
      choose("Source")
      expectSourceLine(draft)
      capture("pair-draft")
      save.tap()
      XCTAssertTrue(documentStatus("Saved locally").waitForExistence(timeout: 10))
      backFromEditor()
      XCTAssertTrue(file("Inside.mdx").waitForExistence(timeout: 12))
      XCTAssertTrue(app.navigationBars["Scenes"].exists)
      capture("restored-folder")
      open("Inside.mdx")
      choose("Source")
      expectSourceLine(draft)
      XCTAssertTrue(documentStatus("Saved locally").waitForExistence(timeout: 10))
      XCTAssertFalse(save.exists)
      capture("pair-saved")
    }
  #endif

  #if targetEnvironment(simulator) && STAGE_MANAGER
    // Run separately on an 11-inch iPad in Stage Manager. A rotation alone
    // doesn't exercise the transfer between the two navigation bars.
    func testTabletStageManager() throws {
      try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
      continueAfterFailure = false
      XCUIDevice.shared.orientation = .landscapeLeft
      app.launch()
      let guest = target("Work on this device only")
      XCTAssertTrue(guest.waitForExistence(timeout: 45))
      let window = app.windows.firstMatch
      let files = app.tables["Project files and folders"].firstMatch
      if window.frame.width < 820 { resizeWindow(window, wide: true) }
      guest.tap()
      XCTAssertTrue(file("welcome.mdx").waitForExistence(timeout: 20))
      let name = "Resize " + UUID().uuidString.prefix(5)
      createItem("New note", name: name, submitWithReturn: true)
      let actions = app.buttons["File actions"]
      XCTAssertTrue(actions.waitForExistence(timeout: 20))
      choose("Source")
      let source = target("Source text")
      XCTAssertTrue(source.waitForExistence(timeout: 15))
      source.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.25)).tap()
      // A Stage Manager window can use a hardware keyboard. Check the
      // editor's own focus state and verify actual text entry below.
      XCTAssertTrue(app.webViews.buttons["Hide keyboard"].firstMatch.waitForExistence(timeout: 10))
      app.typeText("Lemon tree")
      let line = source.staticTexts["Lemon tree"].firstMatch
      XCTAssertTrue(line.waitForExistence(timeout: 10))
      app.webViews.buttons["Hide keyboard"].firstMatch.tap()
      XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 10))
      let save = app.buttons["Save"]
      XCTAssertTrue(save.wait(for: \.isEnabled, toEqual: true, timeout: 10))
      XCTAssertTrue(files.waitForExistence(timeout: 8))
      capture("stage-pending")

      resizeWindow(window, wide: false)
      XCTAssertTrue(files.waitForNonExistence(timeout: 8))
      XCTAssertTrue(line.exists && save.isHittable)
      capture("stage-small")
      let focus = app.buttons["Full screen"]
      let frame = focus.frame
      focus.tap()
      let exit = app.buttons["Exit full screen"]
      XCTAssertTrue(exit.waitForExistence(timeout: 8))
      XCTAssertTrue(save.waitForNonExistence(timeout: 5))
      XCTAssertEqual(exit.frame, frame)
      XCTAssertTrue(line.exists)
      capture("stage-focus")
      exit.tap()
      XCTAssertTrue(save.waitForExistence(timeout: 8))

      resizeWindow(window, wide: true)
      XCTAssertTrue(files.waitForExistence(timeout: 8))
      XCTAssertTrue(save.wait(for: \.isHittable, toEqual: true, timeout: 8))
      XCTAssertTrue(actions.isHittable && line.exists)
      capture("stage-wide")
      save.tap()
      XCTAssertTrue(save.waitForNonExistence(timeout: 10))
      backFromEditor()
      open(name + ".mdx")
      XCTAssertTrue(line.waitForExistence(timeout: 8))
      capture("stage-confirmed")

      backFromEditor()
      open("sketch.excalidraw")
      XCTAssertTrue(target("More tools").waitForExistence(timeout: 25))
      if app.buttons["Got it"].exists { app.buttons["Got it"].tap() }
      resizeWindow(window, wide: false)
      XCTAssertTrue(app.navigationBars.firstMatch.waitForNonExistence(timeout: 8))
      XCTAssertEqual(app.buttons.matching(identifier: "File actions").count, 1)
      let back = app.buttons["Back"]
      XCTAssertTrue(actions.isHittable && back.isHittable)
      XCTAssertGreaterThanOrEqual(back.frame.minX - window.frame.minX, 68)
      capture("stage-drawing-small")
      back.tap()
      XCTAssertTrue(file(name + ".mdx").waitForExistence(timeout: 10))
    }

    private func resizeWindow(_ window: XCUIElement, wide: Bool) {
      let display = XCUIApplication(bundleIdentifier: "com.apple.springboard").frame
      // SpringBoard reports portrait bounds even with the iPad in landscape.
      let x = max(display.width, display.height) * (wide ? 0.995 : 0.55)
      let y = min(display.width, display.height) * (wide ? 0.995 : 0.63)
      let origin = window.frame.origin
      let handle = window.coordinate(withNormalizedOffset: CGVector(dx: 1, dy: 1))
        .withOffset(CGVector(dx: -8, dy: -8))
      let end = window.coordinate(withNormalizedOffset: .zero)
        .withOffset(CGVector(dx: x - origin.x, dy: y - origin.y))
      handle.press(forDuration: 0.3, thenDragTo: end)
      XCTAssertEqual(window.frame.width >= 820, wide, "Window did not cross the sidebar threshold")
    }
  #endif

  func testFilteredFileBack() throws {
    enter()
    try XCTSkipUnless(app.windows.firstMatch.frame.width < 820)
    let search = openFileSearch()
    search.typeText("welcome")
    let other = file("sketch.excalidraw")
    XCTAssertTrue(other.waitForNonExistence(timeout: 8))
    open("welcome.mdx")
    backFromEditor()
    let first = file("welcome.mdx")
    XCTAssertTrue(first.wait(for: \.isHittable, toEqual: true, timeout: 10))
    capture("compact-search-return")
    XCTAssertFalse(other.exists, "Back discarded the query")
    XCTAssertTrue(search.isHittable, "A filtered list needs a visible way to clear it")
    XCTAssertEqual(search.value as? String, "welcome")
    resetSearch()
    XCTAssertTrue(other.wait(for: \.isHittable, toEqual: true, timeout: 8))
    capture("compact-search-reset")
  }

  func testFilteredFolderBack() throws {
    enter()
    try XCTSkipUnless(app.windows.firstMatch.frame.width < 820)
    let name = "Group " + UUID().uuidString.prefix(5)
    createItem("New folder", name: name, submitWithReturn: true)
    let folder = file(name)
    XCTAssertTrue(folder.waitForExistence(timeout: 10))
    let search = openFileSearch()
    search.typeText(name)
    let other = file("welcome.mdx")
    XCTAssertTrue(other.waitForNonExistence(timeout: 8))
    folder.staticTexts[name].tap()
    let nested = app.navigationBars[name]
    XCTAssertTrue(nested.waitForExistence(timeout: 8))
    capture("search-open-folder")
    back(in: nested)
    XCTAssertTrue(folder.wait(for: \.isHittable, toEqual: true, timeout: 10))
    capture("folder-search-return")
    XCTAssertFalse(other.exists)
    XCTAssertTrue(search.isHittable)
    XCTAssertEqual(search.value as? String, name)
    resetSearch()
    XCTAssertTrue(other.wait(for: \.isHittable, toEqual: true, timeout: 8))
    capture("folder-search-reset")
  }

  func testRenameWhileFiltering() throws {
    enter()
    try XCTSkipUnless(app.windows.firstMatch.frame.width < 820)
    let original = "List " + UUID().uuidString.prefix(5)
    let renamed = original + " revised"
    createItem("New folder", name: original, submitWithReturn: true)
    let row = file(original)
    XCTAssertTrue(row.waitForExistence(timeout: 10))
    let search = openFileSearch()
    search.typeText(original)
    let welcome = file("welcome.mdx")
    XCTAssertTrue(welcome.waitForNonExistence(timeout: 8))
    row.press(forDuration: 1)
    let rename = app.buttons["Rename"].firstMatch
    XCTAssertTrue(rename.waitForExistence(timeout: 8))
    rename.tap()
    let input = app.alerts.textFields.firstMatch
    XCTAssertTrue(input.waitForExistence(timeout: 8))
    input.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: original.count) + renamed + "\n")
    let updated = file(renamed)
    XCTAssertTrue(updated.waitForExistence(timeout: 10))
    XCTAssertFalse(welcome.exists)
    resetSearch()
    XCTAssertTrue(welcome.waitForExistence(timeout: 8))
    XCTAssertTrue(updated.isHittable)
    XCTAssertFalse(row.exists, "Restoring an earlier page must not bring back a renamed folder")
    capture("renamed-after-search")
  }

  func testTabletBrowser() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad && !usesAccessibilityText)
    enter()
    XCUIDevice.shared.orientation = .landscapeLeft
    let files = app.tables.matching(identifier: "Project files and folders")
    let detail = app.staticTexts["Select a file"]
    XCTAssertTrue(detail.waitForExistence(timeout: 8))
    XCTAssertEqual(files.count, 1)
    let window = app.windows.firstMatch.frame
    let sidebar = window.intersection(files.firstMatch.frame)
    XCTAssertLessThan(sidebar.width, window.width / 2)
    let center = sidebar.midX < window.midX ? (sidebar.maxX + window.maxX) / 2 : (window.minX + sidebar.minX) / 2
    XCTAssertEqual(detail.frame.midX, center, accuracy: 12)
    capture("browser-empty")
    let search = openFileSearch()
    search.typeText("welcome")
    XCTAssertTrue(file("sketch.excalidraw").waitForNonExistence(timeout: 8))
    open("welcome.mdx")
    let row = file("welcome.mdx")
    XCTAssertTrue(row.wait(for: \.isSelected, toEqual: true, timeout: 10))
    XCTAssertEqual(files.count, 1)
    XCTAssertEqual(search.value as? String, "welcome")
    capture("browser-selected")
    backFromEditor()
    XCTAssertTrue(detail.waitForExistence(timeout: 8))
    XCTAssertTrue(row.wait(for: \.isSelected, toEqual: false, timeout: 8))
    XCTAssertEqual(files.count, 1)
    XCTAssertEqual(search.value as? String, "welcome")
    XCTAssertFalse(file("sketch.excalidraw").exists)
    capture("browser-return")
    if window.height < 820 {
      rotateWindow(to: .portrait)
      XCTAssertTrue(detail.waitForNonExistence(timeout: 8))
      capture("browser-narrow")
      XCTAssertTrue(row.wait(for: \.isHittable, toEqual: true, timeout: 10), app.debugDescription)
      XCTAssertFalse(file("sketch.excalidraw").exists)
      XCTAssertEqual(search.value as? String, "welcome")
      rotateWindow(to: .landscapeLeft)
      XCTAssertTrue(detail.waitForExistence(timeout: 8))
      XCTAssertEqual(search.value as? String, "welcome")
      XCTAssertFalse(file("sketch.excalidraw").exists)
      capture("browser-rotated")
      resetSearch()
      XCTAssertTrue(file("sketch.excalidraw").waitForExistence(timeout: 8))
    }
  }

  // A full-screen mini can exercise both layouts without Stage Manager.
  func testTabletDraftRotation() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad && !usesAccessibilityText)
    enter()
    let window = app.windows.firstMatch
    try XCTSkipUnless(window.frame.width < 820 && window.frame.height >= 820)
    let name = "Rotation " + UUID().uuidString.prefix(5)
    createItem("New note", name: name)
    let actions = app.buttons["File actions"]
    XCTAssertTrue(actions.waitForExistence(timeout: 18))
    choose("Source")
    let source = target("Source text")
    XCTAssertTrue(source.waitForExistence(timeout: 12))
    source.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.25)).tap()
    _ = softwareKeyboard()
    app.typeText("Apricot")
    let text = source.staticTexts["Apricot"].firstMatch
    XCTAssertTrue(text.waitForExistence(timeout: 10))
    app.webViews.buttons["Hide keyboard"].firstMatch.tap()
    XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 8))
    let save = app.buttons["Save"]
    XCTAssertTrue(save.wait(for: \.isEnabled, toEqual: true, timeout: 10))
    let row = file(name + ".mdx")
    rotateWindow(to: .landscapeLeft)
    XCTAssertTrue(row.waitForExistence(timeout: 8))
    XCTAssertTrue(row.isSelected)
    XCTAssertTrue(save.isHittable && text.exists)
    capture("rotation-draft-wide")
    rotateWindow(to: .portrait)
    XCTAssertTrue(row.waitForNonExistence(timeout: 8))
    XCTAssertTrue(save.isHittable && text.exists)
    capture("rotation-draft-narrow")
    save.tap()
    XCTAssertTrue(save.waitForNonExistence(timeout: 10))
    backFromEditor()
    XCTAssertTrue(row.waitForExistence(timeout: 8))
    XCTAssertFalse(row.isSelected)
    back(in: app.navigationBars.firstMatch)
    XCTAssertTrue(target("Work on this device only").waitForExistence(timeout: 10))
    rotateWindow(to: .landscapeLeft)
    XCTAssertTrue(app.staticTexts["Select a project"].waitForExistence(timeout: 8))
    target("Work on this device only").tap()
    XCTAssertTrue(app.staticTexts["Select a file"].waitForExistence(timeout: 10))
    open(name + ".mdx")
    XCTAssertTrue(text.waitForExistence(timeout: 10))
  }

  func testTabletSidebar() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
    enter()
    XCUIDevice.shared.orientation = .landscapeLeft
    open("welcome.mdx")
    choose("Rendered")
    XCTAssertTrue(app.buttons["Share"].waitForExistence(timeout: 12))
    let files = app.tables["Project files and folders"].firstMatch
    if usesAccessibilityText {
      XCTAssertTrue(files.waitForNonExistence(timeout: 8))
    }
    else {
      XCTAssertTrue(files.waitForExistence(timeout: 10))
      XCTAssertTrue(file("sketch.excalidraw").isHittable)
      let mode = app.buttons["Document view"]
      XCTAssertTrue(mode.wait(for: \.isHittable, toEqual: true, timeout: 8))
      let sidebar = files.frame
      let detailOnRight = sidebar.midX < app.windows.firstMatch.frame.midX
      let gutter =
        detailOnRight
        ? mode.frame.minX - sidebar.maxX
        : sidebar.minX - app.buttons["Full screen"].frame.maxX
      XCTAssertGreaterThanOrEqual(gutter, 14, "Keep a visible gap between the sidebar and editor controls.")
    }
    capture("tablet-files")
    app.buttons["Full screen"].tap()
    let exit = app.buttons["Exit full screen"]
    XCTAssertTrue(exit.waitForExistence(timeout: 10))
    XCTAssertTrue(files.waitForNonExistence(timeout: 8))
    capture("tablet-focus")
    XCUIDevice.shared.orientation = .portrait
    let window = app.windows.firstMatch
    let portrait = XCTNSPredicateExpectation(
      predicate: NSPredicate { _, _ in
        MainActor.assumeIsolated {
          let bounds = window.frame
          return bounds.width < bounds.height && bounds.contains(exit.frame) && exit.isHittable
        }
      },
      object: nil
    )
    XCTAssertEqual(XCTWaiter.wait(for: [portrait], timeout: 6), .completed)
    capture("tablet-focus-portrait")
    exit.tap()
    XCTAssertTrue(app.buttons["Share"].waitForExistence(timeout: 10))
    capture("tablet-portrait")
  }

  func testSidebarSelection() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad && !usesAccessibilityText)
    enter()
    try XCTSkipUnless(file("Research").exists, "Requires the large guest fixture.")
    XCUIDevice.shared.orientation = .landscapeLeft
    open("welcome.mdx")
    XCTAssertTrue(file("welcome.mdx").waitForExistence(timeout: 12))
    XCTAssertTrue(file("welcome.mdx").isSelected)
    app.tables["Project files and folders"].staticTexts["Research"].tap()
    let nested = file("note-006.mdx")
    XCTAssertTrue(nested.waitForExistence(timeout: 16), app.debugDescription)
    app.tables["Project files and folders"].staticTexts["note-006.mdx"].tap()
    XCTAssertTrue(nested.wait(for: \.isSelected, toEqual: true, timeout: 12), app.debugDescription)
    capture("sidebar-selection")
    backFromEditor()
    XCTAssertTrue(app.buttons["File actions"].waitForNonExistence(timeout: 8))
    XCTAssertTrue(nested.waitForExistence(timeout: 10))
    XCTAssertTrue(nested.isHittable)
    XCTAssertFalse(nested.isSelected)
    capture("sidebar-return")
  }

  func testTabletNestedSearch() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad && !usesAccessibilityText)
    enter()
    try XCTSkipUnless(file("Research").exists, "Requires the large guest fixture.")
    rotateWindow(to: .landscapeLeft)
    let search = openFileSearch()
    search.typeText("note-00")
    let first = file("note-000.mdx")
    let second = file("note-001.mdx")
    XCTAssertTrue(second.waitForExistence(timeout: 10))
    XCTAssertEqual(second.value as? String, "Research")
    open("note-000.mdx")
    XCTAssertTrue(first.wait(for: \.isSelected, toEqual: true, timeout: 10))
    second.staticTexts["note-001.mdx"].tap()
    XCTAssertTrue(second.wait(for: \.isSelected, toEqual: true, timeout: 10))
    XCTAssertFalse(first.isSelected)
    XCTAssertEqual(search.value as? String, "note-00")
    XCTAssertEqual(second.value as? String, "Research")
    backFromEditor()
    XCTAssertTrue(app.staticTexts["Select a file"].waitForExistence(timeout: 10))
    XCTAssertEqual(search.value as? String, "note-00")
    XCTAssertTrue(second.isHittable)
    capture("nested-search-return")
  }

  func testSecondPageInFolder() throws {
    enter()
    let research = file("Research")
    try XCTSkipUnless(research.exists, "The large guest fixture adds 150 notes in Research.")
    research.staticTexts["Research"].tap()
    let table = app.tables["Project files and folders"].firstMatch
    XCTAssertTrue(file("note-000.mdx").waitForExistence(timeout: 8))
    for _ in 0..<16 where !file("note-100.mdx").exists { table.swipeUp(velocity: .fast) }
    let target = file("note-100.mdx")
    XCTAssertTrue(target.waitForExistence(timeout: 12))
    for _ in 0..<18 where !target.isHittable {
      if target.frame.minY < table.frame.minY {
        table.swipeDown(velocity: .slow)
      }
      else {
        table.swipeUp(velocity: .slow)
      }
    }
    XCTAssertTrue(target.isHittable)
    let title = table.staticTexts["note-100.mdx"]
    let y = title.frame.midY
    capture("second-page")
    title.tap()
    XCTAssertTrue(app.buttons["File actions"].waitForExistence(timeout: 15))
    backFromEditor()
    let returned = table.staticTexts["note-100.mdx"]
    XCTAssertTrue(returned.waitForExistence(timeout: 12))
    capture("second-page-after-back")
    XCTAssertEqual(y, returned.frame.midY, accuracy: 6)
    XCTAssertTrue(returned.isHittable)

    let search = openFileSearch()
    search.typeText("note-00")
    XCTAssertTrue(returned.waitForNonExistence(timeout: 8))
    XCTAssertTrue(file("note-000.mdx").wait(for: \.isHittable, toEqual: true, timeout: 8))
    resetSearch()
    let hide = app.keyboards.buttons["Hide keyboard"].firstMatch
    if hide.exists && hide.isHittable { hide.tap() }
    capture("second-page-after-search")
    XCTAssertTrue(returned.waitForExistence(timeout: 10))
    XCTAssertEqual(y, returned.frame.midY, accuracy: 6)
    XCTAssertTrue(returned.isHittable)
    returned.tap()
    XCTAssertTrue(app.buttons["File actions"].waitForExistence(timeout: 12))
    let resolved = app.navigationBars.descendants(matching: .any).matching(
      NSPredicate(format: "label BEGINSWITH %@", "note-100.mdx")
    ).firstMatch
    XCTAssertTrue(resolved.waitForExistence(timeout: 10), app.debugDescription)
    capture("second-page-reopened")
  }

  #if targetEnvironment(simulator) && GUEST_FIXTURE && LEGACY_RECOVERY
    // QA/test-legacy-draft.ts writes the previous client's journal between these launches.
    func testPrepareLegacyGuest() {
      enter()
      open("welcome.mdx")
      choose("Source")
      XCTAssertTrue(target("Source text").waitForExistence(timeout: 12))
      app.terminate()
    }

    func testInterruptedLegacyDraft() {
      let alert = app.alerts["Unfinished edit"]
      let title = target("Last local edit")
      let save = app.buttons["Save"]
      enter()
      file("welcome.mdx").tap()
      XCTAssertTrue(alert.waitForExistence(timeout: 16), app.debugDescription)
      XCTAssertTrue(alert.buttons["Restore draft"].exists)
      capture("recovery-offered")
      alert.buttons["Decide later"].tap()
      XCTAssertTrue(alert.waitForNonExistence(timeout: 6))
      choose("Rendered")
      XCTAssertTrue(target("Welcome to elaborat.ing").waitForExistence(timeout: 12))
      XCTAssertFalse(title.exists)
      app.terminate()

      enter()
      file("welcome.mdx").tap()
      XCTAssertTrue(alert.waitForExistence(timeout: 16), app.debugDescription)
      alert.buttons["Restore draft"].tap()
      XCTAssertTrue(title.waitForExistence(timeout: 12), app.debugDescription)
      XCTAssertFalse(target("Earlier submission").exists)
      XCTAssertTrue(save.wait(for: \.isEnabled, toEqual: true, timeout: 8))
      capture("recovery-restored")
      app.terminate()

      enter()
      open("welcome.mdx")
      XCTAssertTrue(title.waitForExistence(timeout: 12))
      XCTAssertFalse(alert.exists)
      XCTAssertTrue(save.wait(for: \.isEnabled, toEqual: true, timeout: 8))
      save.tap()
      XCTAssertTrue(save.waitForNonExistence(timeout: 12))
      capture("recovery-saved")
      app.terminate()
    }
  #endif

  #if targetEnvironment(simulator) && GUEST_FIXTURE && WEBKIT_RECOVERY
    // QA/test-recovery.sh interrupts this simulator's web process at the marker.
    private func interruptEditor(_ scenario: String) {
      capture("interrupt-\(scenario)")
      XCTAssertTrue(target("Try again").waitForExistence(timeout: 30), app.debugDescription)
      XCTAssertTrue(app.navigationBars["Recovery"].waitForExistence(timeout: 8))
      XCTAssertTrue(target("Open Projects").exists)
      XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 8))
      XCTAssertFalse(app.buttons["File actions"].exists)
      XCTAssertFalse(app.alerts.firstMatch.exists)
      capture("recovery-\(scenario)")
    }

    func testStoppedEditor() {
      enter()
      let name = "Recovery " + UUID().uuidString.prefix(5)
      createItem("New note", name: name)
      XCTAssertTrue(app.buttons["File actions"].waitForExistence(timeout: 20))
      choose("Source")
      let source = target("Source text")
      XCTAssertTrue(source.waitForExistence(timeout: 12))
      app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.26)).tap()
      _ = softwareKeyboard()
      app.typeText("Juniper")
      let text = source.staticTexts["Juniper"].firstMatch
      XCTAssertTrue(text.waitForExistence(timeout: 10))
      let save = app.buttons["Save"]
      XCTAssertTrue(save.wait(for: \.isEnabled, toEqual: true, timeout: 10))
      interruptEditor("draft")
      XCTAssertFalse(save.exists)
      target("Try again").tap()
      XCTAssertTrue(app.buttons["File actions"].waitForExistence(timeout: 35), app.debugDescription)
      XCTAssertTrue(save.waitForExistence(timeout: 15))
      if !source.exists { choose("Source") }
      XCTAssertTrue(text.waitForExistence(timeout: 12), app.debugDescription)
      capture("draft-recovered")
      backFromEditor()
      let close = app.alerts.buttons["Save and close"]
      XCTAssertTrue(close.wait(for: \.isEnabled, toEqual: true, timeout: 8))
      close.tap()
      XCTAssertTrue(file(name + ".mdx").waitForExistence(timeout: 12))
      open(name + ".mdx")
      if !source.exists { choose("Source") }
      XCTAssertTrue(text.waitForExistence(timeout: 12))
      XCTAssertFalse(save.exists)
      capture("draft-saved")
    }

    func testStoppedComment() throws {
      let (_, input) = try openComment()
      input.tap()
      let message = "Hold this date until Monday."
      input.typeText(message)
      XCTAssertEqual(input.value as? String, message)
      interruptEditor("comment")
      XCTAssertFalse(input.exists)
      XCTAssertFalse(app.buttons["Post comment"].exists)
      target("Copy unfinished comment").tap()
      capture("comment-copied")
      target("Open Projects").tap()
      XCTAssertTrue(target("Work on this device only").waitForExistence(timeout: 30), app.debugDescription)
      XCTAssertTrue(app.navigationBars["Projects"].exists)
      XCTAssertFalse(target("Copy unfinished comment").exists)
      capture("projects-reopened")
    }

    func testStoppedReaderInBackground() {
      enter()
      open("welcome.mdx")
      app.buttons["Full screen"].tap()
      let exit = app.buttons["Exit full screen"]
      XCTAssertTrue(exit.waitForExistence(timeout: 8))
      XCUIDevice.shared.press(.home)
      XCTAssertTrue(app.wait(for: .runningBackground, timeout: 10))
      capture("interrupt-background")
      app.activate()
      XCTAssertTrue(app.buttons["File actions"].waitForExistence(timeout: 35), app.debugDescription)
      XCTAssertFalse(exit.exists)
      XCTAssertFalse(target("Try again").exists)
      XCTAssertTrue(app.buttons["Full screen"].isHittable)
      capture("reader-restored")
    }

    func testStoppedCanvas() {
      enter()
      open("sketch.excalidraw")
      let tools = target("More tools")
      XCTAssertTrue(tools.waitForExistence(timeout: 30))
      if app.buttons["Got it"].exists { app.buttons["Got it"].tap() }
      app.buttons["Full screen"].tap()
      let exit = app.buttons["Exit full screen"]
      XCTAssertTrue(exit.waitForExistence(timeout: 10))
      capture("interrupt-canvas")
      XCTAssertTrue(exit.waitForNonExistence(timeout: 20))
      XCTAssertTrue(tools.waitForExistence(timeout: 35), app.debugDescription)
      XCTAssertTrue(app.buttons["Full screen"].isHittable)
      XCTAssertFalse(exit.exists)
      XCTAssertFalse(target("Try again").exists)
      capture("canvas-recovered")
    }
  #endif

  #if targetEnvironment(simulator) && GUEST_FIXTURE
    func testSwipeWhileOpening() throws {
      try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone)
      try fixture("opening")
      let guest = target("Work on this device only")
      XCTAssertTrue(guest.waitForExistence(timeout: 30), app.debugDescription)
      guest.tap()
      let row = file("sketch.excalidraw")
      XCTAssertTrue(row.waitForExistence(timeout: 15), app.debugDescription)
      row.tap()
      XCTAssertTrue(app.activityIndicators.firstMatch.waitForExistence(timeout: 8), app.debugDescription)
      dragBack(to: 0.16)
      XCTAssertTrue(app.activityIndicators.firstMatch.exists)
      capture("opening-cancelled-swipe")
      let delay = app.alerts["Still opening this file"]
      XCTAssertTrue(delay.waitForExistence(timeout: 26), app.debugDescription)
      XCTAssertTrue(delay.buttons["Return to files"].isHittable)
      capture("opening-delayed")
      delay.buttons["Keep waiting"].tap()
      XCTAssertTrue(delay.waitForNonExistence(timeout: 5))
      XCTAssertTrue(app.activityIndicators.firstMatch.exists)
      dragBack(to: 0.85)
      XCTAssertTrue(row.wait(for: \.isHittable, toEqual: true, timeout: 6), app.debugDescription)
      // The fixture releases the delayed read on cancel. Only the matching
      // cancellation enables this failure on the next attempt.
      row.tap()
      let failure = app.alerts["Can’t open this file"]
      XCTAssertTrue(failure.waitForExistence(timeout: 6), app.debugDescription)
      XCTAssertTrue(failure.staticTexts["The drawing is temporarily unavailable."].exists)
      capture("opening-failed")
      failure.buttons["Return to files"].tap()
      open("sketch.excalidraw")
      XCTAssertTrue(target("More tools").waitForExistence(timeout: 18))
    }
  #endif

  private func dragBack(to fraction: CGFloat) {
    let window = app.windows.firstMatch
    let start = window.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0.43))
    let end = window.coordinate(withNormalizedOffset: CGVector(dx: fraction, dy: 0.43))
    start.press(forDuration: 0.05, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.4)
  }

  func testBackFromRenderedLink() {
    followRenderedLink(swipe: false)
  }

  func testSwipeBackFromRenderedLink() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone)
    followRenderedLink(swipe: true)
  }

  private func typeLinkedDraft() -> String {
    enter()
    return addLinkedDraft()
  }

  private func addLinkedDraft() -> String {
    let name = "Travel " + UUID().uuidString.prefix(5)
    createItem("New note", name: name)
    XCTAssertTrue(app.buttons["File actions"].waitForExistence(timeout: 15))
    choose("Source")
    let source = target("Source text")
    XCTAssertTrue(source.waitForExistence(timeout: 10))
    app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.26)).tap()
    _ = softwareKeyboard()
    app.typeText("[Itinerary](welcome.mdx)")
    XCTAssertTrue(documentStatus("Unsaved").waitForExistence(timeout: 10), app.debugDescription)
    return name + ".mdx"
  }

  private func documentStatus(_ status: String) -> XCUIElement {
    app.navigationBars.descendants(matching: .any).matching(
      NSPredicate(format: "label ENDSWITH %@", ", " + status)
    ).firstMatch
  }

  func testExportPanelBack() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone)
    enter()
    open("welcome.mdx")
    let actions = app.buttons["File actions"]
    let fullScreen = app.buttons["Full screen"]
    XCTAssertTrue(actions.wait(for: \.isEnabled, toEqual: true, timeout: 10))
    capture("export-before")
    choose("Export to Google Docs")

    // The web dialog owns dismissal. Neither Back nor its gesture may
    // take the reader away from the document underneath it.
    let prepare = target("Prepare export")
    XCTAssertTrue(prepare.waitForExistence(timeout: 15), app.debugDescription)
    XCTAssertTrue(actions.waitForNonExistence(timeout: 8))
    XCTAssertEqual(app.navigationBars.buttons.count, 0, app.debugDescription)
    XCTAssertFalse(sideBackButton.exists, app.debugDescription)
    XCTAssertFalse(fullScreen.exists)
    capture("export-dialog")
    dragBack(to: 0.85)
    XCTAssertTrue(prepare.exists)
    XCTAssertFalse(file("welcome.mdx").exists)

    app.webViews.buttons["Cancel"].firstMatch.tap()
    XCTAssertTrue(prepare.waitForNonExistence(timeout: 10))
    XCTAssertTrue(actions.wait(for: \.isHittable, toEqual: true, timeout: 10))
    XCTAssertTrue(fullScreen.exists)
    capture("export-dismissed")
    backFromEditor()
    XCTAssertTrue(file("welcome.mdx").waitForExistence(timeout: 10))
  }

  func testOneTapViewSwitch() {
    enter()
    open("welcome.mdx")
    let mode = app.buttons["Document view"]
    XCTAssertTrue(mode.wait(for: \.isHittable, toEqual: true, timeout: 15))
    XCTAssertEqual(mode.label, "Show Source")
    let focus = app.buttons["Full screen"]
    let share = app.buttons["Share"]
    let before = [mode.frame, share.frame, focus.frame]
    XCTAssertTrue(share.isHittable)
    capture("document-reading")
    mode.tap()
    XCTAssertTrue(target("Source text").waitForExistence(timeout: 12))
    XCTAssertEqual(mode.label, "Show Rendered")
    XCTAssertEqual(before, [mode.frame, share.frame, focus.frame])
    capture("document-source")
    mode.tap()
    XCTAssertTrue(target("Source text").waitForNonExistence(timeout: 12))
    backFromEditor()
    XCTAssertTrue(file("welcome.mdx").waitForExistence(timeout: 10))
  }

  func testLeaveAndKeepDraft() {
    let name = typeLinkedDraft()
    backFromEditor()
    let keep = app.alerts.buttons["Leave and keep draft"]
    XCTAssertTrue(keep.waitForExistence(timeout: 8), app.debugDescription)
    keep.tap()
    XCTAssertTrue(file(name).waitForExistence(timeout: 12), app.debugDescription)
    app.terminate()
    enter()
    open(name)
    choose("Rendered")
    XCTAssertTrue(target("Itinerary").waitForExistence(timeout: 12), app.debugDescription)
    XCTAssertTrue(app.buttons["Save"].wait(for: \.isEnabled, toEqual: true, timeout: 8))
  }

  func testSaveWithSourceKeyboard() {
    let name = typeLinkedDraft()
    let save = app.buttons["Save"]
    if !save.exists {
      let more = app.buttons["More"].firstMatch
      XCTAssertTrue(more.waitForExistence(timeout: 5), app.debugDescription)
      more.tap()
      XCTAssertTrue(app.buttons["File actions"].waitForExistence(timeout: 8), app.debugDescription)
    }
    XCTAssertTrue(save.wait(for: \.isHittable, toEqual: true, timeout: 8), app.debugDescription)
    XCTAssertTrue(save.isEnabled)
    capture("link-source-save")
    save.tap()
    XCTAssertTrue(documentStatus("Saved locally").waitForExistence(timeout: 10), app.debugDescription)
    app.terminate()
    enter()
    open(name)
    choose("Rendered")
    XCTAssertTrue(target("Itinerary").waitForExistence(timeout: 10), app.debugDescription)
    XCTAssertFalse(save.exists)
  }

  private func followRenderedLink(swipe: Bool) {
    let name = typeLinkedDraft()
    let save = app.buttons["Save"]
    // When the keyboard shortens the Duo side toolbar, UIKit can group
    // Save and File actions under More. Dismiss the keyboard to expose both.
    if !save.waitForExistence(timeout: 2) {
      capture("link-source-keyboard")
      app.webViews.buttons["Hide keyboard"].firstMatch.tap()
      XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 8))
    }
    XCTAssertTrue(save.wait(for: \.isEnabled, toEqual: true, timeout: 10))
    capture("link-source")
    choose("Rendered")
    let link = target("Itinerary")
    XCTAssertTrue(link.waitForExistence(timeout: 10), app.debugDescription)
    link.tap()
    let follow = target("Open link")
    XCTAssertTrue(follow.waitForExistence(timeout: 10), app.debugDescription)
    capture("rendered-link-actions")
    follow.tap()
    let welcome = app.navigationBars.descendants(matching: .any).matching(
      NSPredicate(format: "label BEGINSWITH %@", "welcome.mdx")
    ).firstMatch
    XCTAssertTrue(welcome.waitForExistence(timeout: 20), app.debugDescription)
    XCTAssertTrue(save.waitForNonExistence(timeout: 8))
    capture("rendered-link-destination")
    if swipe {
      dragBack(to: 0.16)
      XCTAssertTrue(welcome.exists)
      XCTAssertFalse(save.exists)
      capture("rendered-link-cancel")
      dragBack(to: 0.85)
    }
    else {
      backFromEditor()
    }
    XCTAssertTrue(link.waitForExistence(timeout: 12), app.debugDescription)
    XCTAssertTrue(save.wait(for: \.isEnabled, toEqual: true, timeout: 8))
    capture("rendered-link-return")
    backFromEditor()
    let close = app.alerts.buttons["Save and close"]
    XCTAssertTrue(close.wait(for: \.isEnabled, toEqual: true, timeout: 8))
    close.tap()
    XCTAssertTrue(file(name).waitForExistence(timeout: 12))
  }

  func testDocumentLinkWithDraft() throws {
    try openLinkDuringEdit(confirmingClose: false)
  }

  func testDocumentLinkWhileConfirmingClose() throws {
    try openLinkDuringEdit(confirmingClose: true)
  }

  private func openLinkDuringEdit(confirmingClose: Bool) throws {
    enter()
    let name = "Field " + UUID().uuidString.prefix(5)
    let marker = "Clementine"
    let link = try XCTUnwrap(URL(string: "\(scheme)://projects/6c0ca1a0-0000-4000-8000-000000000001/welcome.mdx"))
    createItem("New note", name: name)
    XCTAssertTrue(app.buttons["File actions"].waitForExistence(timeout: 15))
    choose("Source")
    let source = target("Source text")
    XCTAssertTrue(source.waitForExistence(timeout: 10))
    app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.26)).tap()
    _ = softwareKeyboard()
    app.typeText(marker)
    let text = source.staticTexts[marker].firstMatch
    XCTAssertTrue(text.waitForExistence(timeout: 8), app.debugDescription)
    let save = app.buttons["Save"]
    XCTAssertTrue(save.wait(for: \.isEnabled, toEqual: true, timeout: 10))
    capture("link-pending")

    let prompt = app.alerts["Save changes before leaving?"]
    if confirmingClose {
      backFromEditor()
      XCTAssertTrue(prompt.waitForExistence(timeout: 8))
      capture("link-before-close")
    }
    app.open(link)
    if confirmingClose {
      XCTAssertTrue(prompt.waitForNonExistence(timeout: 12), app.debugDescription)
      XCTAssertFalse(app.alerts.buttons["Save and close"].exists)
    }
    let welcome = app.navigationBars.descendants(matching: .any).matching(
      NSPredicate(format: "label BEGINSWITH %@", "welcome.mdx")
    ).firstMatch
    XCTAssertTrue(welcome.waitForExistence(timeout: 25), app.debugDescription)
    XCTAssertTrue(text.waitForNonExistence(timeout: 8))
    XCTAssertTrue(save.waitForNonExistence(timeout: 8))
    capture("link-destination")
    backFromEditor()
    open(name + ".mdx")
    XCTAssertTrue(save.waitForExistence(timeout: 15), app.debugDescription)
    choose("Source")
    XCTAssertTrue(text.waitForExistence(timeout: 12), app.debugDescription)
    capture("link-recovered")
    backFromEditor()
    let close = app.alerts.buttons["Save and close"]
    XCTAssertTrue(close.wait(for: \.isEnabled, toEqual: true, timeout: 8))
    capture("link-save-close")
    close.tap()
    XCTAssertTrue(file(name + ".mdx").waitForExistence(timeout: 12))
    XCTAssertTrue(app.buttons["File actions"].waitForNonExistence(timeout: 8))
    app.terminate()
    enter()
    open(name + ".mdx")
    choose("Source")
    XCTAssertTrue(text.waitForExistence(timeout: 12), app.debugDescription)
    XCTAssertFalse(save.exists)
    capture("link-saved")
  }

  func testNestedDocumentLinks() throws {
    enter()
    let folder = "Trip " + UUID().uuidString.prefix(5)
    let note = "Field notes"
    let name = note + ".mdx"
    let project = try XCTUnwrap(URL(string: "\(scheme)://projects/6c0ca1a0-0000-4000-8000-000000000001"))
    let link = project.appending(path: folder).appending(path: name)
    createItem("New folder", name: folder)
    XCTAssertTrue(file(folder).waitForExistence(timeout: 10))
    file(folder).tap()
    createItem("New note", name: note)
    backFromEditor()
    XCTAssertTrue(file(name).waitForExistence(timeout: 10))

    func followLink(_ launch: String) {
      app.open(link)
      let title = app.navigationBars.descendants(matching: .any).matching(
        NSPredicate(format: "label BEGINSWITH %@", name)
      ).firstMatch
      XCTAssertTrue(title.waitForExistence(timeout: 25), app.debugDescription)
      XCTAssertTrue(app.buttons["Share"].waitForExistence(timeout: 15), app.debugDescription)
      capture("link-\(launch)")
      backFromEditor()
      XCTAssertTrue(file(name).waitForExistence(timeout: 10), app.debugDescription)
      capture("link-\(launch)-folder")
      back(in: app.navigationBars.firstMatch)
      XCTAssertTrue(file("welcome.mdx").waitForExistence(timeout: 10), app.debugDescription)
    }

    app.terminate()
    followLink("cold")
    open("welcome.mdx")
    followLink("warm")
    back(in: app.navigationBars.firstMatch)
    XCTAssertTrue(target("Work on this device only").waitForExistence(timeout: 10))
  }

  func testWorkspaceAccessibility() throws {
    continueAfterFailure = false
    XCUIDevice.shared.orientation = .portrait
    app.launch()
    let guest = target("Work on this device only")
    XCTAssertTrue(guest.waitForExistence(timeout: 35))
    capture("projects-audit")
    try app.performAccessibilityAudit()

    guest.tap()
    XCTAssertTrue(file("welcome.mdx").waitForExistence(timeout: 25))
    for (name, kind) in [("welcome.mdx", "note"), ("flow.d2", "diagram"), ("sketch.excalidraw", "drawing")] {
      XCTAssertEqual(file(name).label, "\(name), \(kind)")
    }
    capture("files-audit")
    try app.performAccessibilityAudit()

    open("welcome.mdx")
    choose("Rendered")
    XCTAssertTrue(app.buttons["Share"].waitForExistence(timeout: 12))
    capture("rendered-audit")
    try app.performAccessibilityAudit()

    choose("Source")
    XCTAssertTrue(target("Source text").waitForExistence(timeout: 12))
    capture("source-audit")
    try app.performAccessibilityAudit()
  }

  func testHierarchy() {
    enter()
    open("welcome.mdx")
    capture("initial")
    choose("Source")
    XCTAssertTrue(target("Source text").waitForExistence(timeout: 12), app.debugDescription)
    if usesAccessibilityText {
      XCTAssertTrue(app.tables["Project files and folders"].firstMatch.waitForNonExistence(timeout: 8))
      capture("source-accessibility")
    }
    capture("source")
    choose("Rendered")
    XCTAssertTrue(app.buttons["Share"].waitForExistence(timeout: 12), app.debugDescription)
    capture("rendered")
    backFromEditor()
    XCTAssertTrue(file("welcome.mdx").waitForExistence(timeout: 10), app.debugDescription)
    back(in: app.navigationBars.firstMatch)
    XCTAssertTrue(target("Work on this device only").waitForExistence(timeout: 10), app.debugDescription)
    app.buttons["Project actions"].tap()
    XCTAssertTrue(app.buttons["Open workspace link"].waitForExistence(timeout: 5))
    capture("project-menu")
  }

  func testRenderedKeyboard() {
    checkRenderedKeyboard(at: "Welcome to elaborat.ing", captureAs: "rendered-keyboard")
  }

  func testLaterRenderedHeading() {
    checkRenderedKeyboard(at: "Drawings and diagrams", captureAs: "later-keyboard")
  }

  private func checkRenderedKeyboard(at title: String, captureAs name: String) {
    enter()
    open("welcome.mdx")
    choose("Rendered")
    let insert = app.buttons["Insert block"]
    XCTAssertTrue(app.buttons["Share"].waitForExistence(timeout: 10))
    let original = app.buttons["Share"].frame
    let buttons = [insert, app.buttons["Undo"], app.buttons["Redo"]]
    let accessory = app.toolbars.containing(.button, identifier: "Done").firstMatch
    let heading = target(title)
    XCTAssertTrue(heading.waitForExistence(timeout: 12), app.debugDescription)
    heading.tap()
    let keyboard = softwareKeyboard()
    // iPad also has a system key with the same label that leaves the accessory row open.
    let side = app.toolbars.containing(.button, identifier: "File actions").buttons["Hide keyboard"].firstMatch
    let tablet = UIDevice.current.userInterfaceIdiom == .pad
    let hide = app.navigationBars.buttons["Hide keyboard"].firstMatch
    let dismiss = tablet ? (side.exists ? side : hide) : accessory.buttons["Done"].firstMatch
    XCTAssertTrue(dismiss.waitForExistence(timeout: 5), app.debugDescription)
    if !tablet {
      XCTAssertFalse(hide.exists)
      XCTAssertFalse(side.exists)
    }
    defer { XCUIDevice.shared.orientation = .portrait }
    for orientation in [UIDeviceOrientation.portrait, .landscapeLeft, .landscapeRight, .portrait] {
      XCUIDevice.shared.orientation = orientation
      let visible = NSPredicate { _, _ in
        MainActor.assumeIsolated {
          let window = self.app.windows.firstMatch.frame
          let keys = keyboard.frame
          let top = accessory.exists ? min(accessory.frame.minY, keys.minY) : keys.minY
          let bar = self.app.navigationBars.containing(.button, identifier: "File actions").firstMatch
          let line = heading.frame
          return (window.width > window.height) == orientation.isLandscape
            && (!bar.exists || line.minY >= bar.frame.maxY - 1) && line.maxY <= top + 1
            && keys.maxY <= window.maxY + 1 && top < window.maxY && dismiss.isHittable
            && buttons.allSatisfy { $0.frame.maxY <= top + 1 && $0.isHittable }
        }
      }
      let ready = XCTNSPredicateExpectation(predicate: visible, object: nil)
      XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 8), .completed, app.debugDescription)
      capture("\(name)-\(orientation.rawValue)")
      XCTAssertTrue(heading.exists, app.debugDescription)
      XCTAssertEqual(self.app.buttons.matching(identifier: "Insert block").count, 1)
      let text = heading.frame
      let control = insert.frame
      let bar = app.navigationBars.containing(.button, identifier: "File actions").firstMatch
      if bar.exists {
        XCTAssertGreaterThanOrEqual(text.minY, bar.frame.maxY - 1, "Heading \(text) is under the navigation bar")
      }
      let bottom = accessory.exists ? min(accessory.frame.minY, keyboard.frame.minY) : keyboard.frame.minY
      XCTAssertLessThanOrEqual(text.maxY, bottom + 1, "Heading \(text) is behind the keyboard")
      XCTAssertFalse(control.intersects(text), "Insert \(control) covers the active heading \(text)")
    }
    dismiss.tap()
    XCTAssertTrue(keyboard.waitForNonExistence(timeout: 8))
    XCTAssertTrue(dismiss.waitForNonExistence(timeout: 5))
    capture("\(name)-restored")
    XCTAssertTrue(app.buttons["Share"].waitForExistence(timeout: 5), app.debugDescription)
    XCTAssertEqual(original.midY, app.buttons["Share"].frame.midY, accuracy: 2)
    XCTAssertTrue(app.buttons["Share"].isHittable)
  }

  private func editWelcomeHeading() -> XCUIElement {
    enter()
    open("welcome.mdx")
    choose("Rendered")
    let heading = target("Welcome to elaborat.ing")
    XCTAssertTrue(heading.waitForExistence(timeout: 12))
    heading.tap()
    return heading
  }

  func testSavedVersions() throws {
    try fixture("c6-history")
    let menu = app.buttons["File actions"]
    XCTAssertTrue(menu.waitForExistence(timeout: 15), app.debugDescription)
    menu.tap()
    let history = app.buttons["Version history"]
    XCTAssertTrue(history.waitForExistence(timeout: 5), app.debugDescription)
    history.tap()
    let earlier = app.buttons["Show earlier versions"]
    XCTAssertTrue(earlier.waitForExistence(timeout: 10), app.debugDescription)
    earlier.tap()
    let version = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Version 1'")).firstMatch
    XCTAssertTrue(version.waitForExistence(timeout: 7), app.debugDescription)
    XCTAssertFalse(app.buttons["Restore"].exists)
    capture("version-list")
    version.tap()
    XCTAssertTrue(target("Compare requested for version 1").waitForExistence(timeout: 7), app.debugDescription)
  }

  func testRenderedHistory() {
    let heading = editWelcomeHeading()
    _ = softwareKeyboard()
    app.typeText("Mango")
    let changed = app.webViews.descendants(matching: .any)
      .matching(NSPredicate(format: "label CONTAINS %@", "Mango")).firstMatch
    XCTAssertTrue(changed.waitForExistence(timeout: 8), app.debugDescription)
    app.buttons["Undo"].tap()
    XCTAssertTrue(heading.waitForExistence(timeout: 8), app.debugDescription)
    XCTAssertTrue(changed.waitForNonExistence(timeout: 6))
    app.buttons["Redo"].tap()
    XCTAssertTrue(changed.waitForExistence(timeout: 8), app.debugDescription)
    app.buttons["Undo"].tap()
    XCTAssertTrue(heading.waitForExistence(timeout: 8))
    XCTAssertTrue(changed.waitForNonExistence(timeout: 6))
  }

  func testInsertWhileTyping() {
    let heading = editWelcomeHeading()
    let keyboard = softwareKeyboard()
    defer { XCUIDevice.shared.orientation = .portrait }
    rotateWindow(to: .landscapeRight)
    cancelInsert(at: heading, keyboard: keyboard, captureAs: "insert-landscape")
  }

  func testInsertInCurrentPose() {
    let heading = editWelcomeHeading()
    let keyboard = softwareKeyboard()
    // A short phone toolbar can put both navigation actions in More.
    // iPad has a keyboard shortcut row in place of WebKit's Done button.
    let tablet = UIDevice.current.userInterfaceIdiom == .pad
    let done = tablet ? app.navigationBars.buttons["Hide keyboard"].firstMatch : app.toolbars.buttons["Done"].firstMatch
    XCTAssertTrue(done.wait(for: \.isHittable, toEqual: true, timeout: 8))
    let insert = app.buttons["Insert block"]
    XCTAssertTrue(insert.isHittable)
    XCTAssertLessThanOrEqual(insert.frame.maxY, tablet ? keyboard.frame.minY : done.frame.minY)
    XCTAssertFalse(insert.frame.intersects(heading.frame))
    capture("insert-keyboard")
    done.tap()
    XCTAssertTrue(keyboard.waitForNonExistence(timeout: 8))
    XCTAssertTrue(app.buttons["File actions"].waitForExistence(timeout: 8))
    heading.tap()
    cancelInsert(at: heading, keyboard: softwareKeyboard(), captureAs: "insert-current")
  }

  private func cancelInsert(at heading: XCUIElement, keyboard: XCUIElement, captureAs name: String) {
    let insert = app.buttons["Insert block"]
    XCTAssertTrue(insert.wait(for: \.isHittable, toEqual: true, timeout: 8))
    XCTAssertFalse(insert.frame.intersects(heading.frame))
    insert.tap()
    let cancel = app.buttons["Cancel"].firstMatch
    XCTAssertTrue(cancel.waitForExistence(timeout: 10), app.debugDescription)
    XCTAssertTrue(keyboard.waitForNonExistence(timeout: 8))
    XCTAssertTrue(app.navigationBars["Insert block"].exists, app.debugDescription)
    XCTAssertEqual(app.buttons["Position"].value as? String, "After “Welcome to elaborat.ing”")
    capture(name)
    XCTAssertTrue(cancel.isHittable)
    cancel.tap()
    XCTAssertTrue(cancel.waitForNonExistence(timeout: 8))
    XCTAssertTrue(heading.waitForExistence(timeout: 8))
    if keyboard.exists {
      XCTAssertTrue(insert.waitForExistence(timeout: 8))
    }
    else {
      XCTAssertTrue(app.buttons["Share"].waitForExistence(timeout: 8))
      app.buttons["File actions"].tap()
      XCTAssertTrue(insert.waitForExistence(timeout: 8))
      app.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0.48)).tap()
    }
    capture("insert-cancelled")
  }

  func testInsertAndReopen() {
    enter()
    let name = "Blocks " + UUID().uuidString.prefix(5)
    createItem("New note", name: name)
    XCTAssertTrue(app.buttons["File actions"].waitForExistence(timeout: 15))
    choose("Rendered")
    app.buttons["File actions"].tap()
    let insert = app.buttons["Insert block"]
    XCTAssertTrue(insert.wait(for: \.isHittable, toEqual: true, timeout: 12), app.debugDescription)
    insert.tap()
    let sheet = app.navigationBars["Insert block"]
    XCTAssertTrue(sheet.waitForExistence(timeout: 10), app.debugDescription)
    capture("insert-sheet")
    let type = app.buttons["Block type"]
    XCTAssertTrue(type.waitForExistence(timeout: 6), app.debugDescription)
    type.tap()
    let divider = app.buttons["Divider"]
    XCTAssertTrue(divider.waitForExistence(timeout: 6), app.debugDescription)
    capture("insert-types")
    divider.tap()
    let confirm = sheet.buttons["Insert"]
    XCTAssertTrue(confirm.wait(for: \.isHittable, toEqual: true, timeout: 6), app.debugDescription)
    XCTAssertEqual(type.value as? String, "Divider")
    capture("insert-divider")
    confirm.tap()
    XCTAssertTrue(sheet.waitForNonExistence(timeout: 8))
    let save = app.buttons["Save"]
    XCTAssertTrue(save.wait(for: \.isEnabled, toEqual: true, timeout: 12), app.debugDescription)
    capture("insert-applied")
    choose("Source")
    let marker = target("Source text").staticTexts["---"].firstMatch
    XCTAssertTrue(marker.waitForExistence(timeout: 12), app.debugDescription)
    save.tap()
    XCTAssertTrue(save.waitForNonExistence(timeout: 12))
    backFromEditor()
    XCTAssertTrue(file(name + ".mdx").waitForExistence(timeout: 10))
    app.terminate()
    enter()
    open(name + ".mdx")
    choose("Source")
    XCTAssertTrue(marker.waitForExistence(timeout: 12), app.debugDescription)
    capture("insert-reopened")
  }

  func testInsertDrawing() {
    enter()
    let name = "Drawing " + UUID().uuidString.prefix(5)
    createItem("New note", name: name)
    XCTAssertTrue(app.buttons["File actions"].waitForExistence(timeout: 15))
    choose("Rendered")
    app.buttons["File actions"].tap()
    let insert = app.buttons["Insert block"]
    XCTAssertTrue(insert.wait(for: \.isHittable, toEqual: true, timeout: 12))
    insert.tap()
    let sheet = app.navigationBars["Insert block"]
    XCTAssertTrue(sheet.waitForExistence(timeout: 10), app.debugDescription)
    app.buttons["Block type"].tap()
    let search = app.searchFields.firstMatch
    XCTAssertTrue(search.waitForExistence(timeout: 8), app.debugDescription)
    search.tap()
    search.typeText("draw")
    let drawing = app.buttons["Drawing"].firstMatch
    XCTAssertTrue(drawing.wait(for: \.isHittable, toEqual: true, timeout: 8), app.debugDescription)
    capture("insert-search")
    drawing.tap()
    let confirm = sheet.buttons["Insert"]
    let file = app.buttons["Resource file"]
    XCTAssertTrue(file.wait(for: \.isHittable, toEqual: true, timeout: 8), app.debugDescription)
    XCTAssertFalse(confirm.isEnabled)
    capture("insert-requires-file")
    file.tap()
    let sketch = app.buttons["sketch.excalidraw"].firstMatch
    XCTAssertTrue(sketch.wait(for: \.isHittable, toEqual: true, timeout: 8), app.debugDescription)
    sketch.tap()
    XCTAssertTrue(confirm.wait(for: \.isEnabled, toEqual: true, timeout: 8), app.debugDescription)
    XCTAssertEqual(file.value as? String, "sketch.excalidraw")
    capture("insert-file")
    confirm.tap()
    XCTAssertTrue(sheet.waitForNonExistence(timeout: 8))
    XCTAssertTrue(app.buttons["Save"].wait(for: \.isEnabled, toEqual: true, timeout: 12), app.debugDescription)
    choose("Source")
    let source = target("Source text")
    XCTAssertTrue(source.waitForExistence(timeout: 12))
    let resource = source.staticTexts.matching(NSPredicate(format: "label CONTAINS 'sketch.excalidraw'")).firstMatch
    XCTAssertTrue(resource.waitForExistence(timeout: 12), app.debugDescription)
    capture("insert-drawing-source")
  }

  func testReadingGestures() {
    enter()
    open("welcome.mdx")
    let window = app.windows.firstMatch
    for mode in ["Rendered", "Source"] {
      choose(mode)
      let rendered = mode == "Rendered"
      let surface = rendered ? app.buttons["Share"] : target("Source text")
      XCTAssertTrue(surface.waitForExistence(timeout: 15))
      if app.keyboards.firstMatch.exists {
        if rendered && UIDevice.current.userInterfaceIdiom == .phone {
          app.toolbars.buttons["Done"].firstMatch.tap()
        }
        else {
          app.buttons["Hide keyboard"].firstMatch.tap()
        }
      }
      let buttons = ["Document view", "Full screen", "Share"]
      let frames = buttons.map { app.buttons[$0].frame }
      let actions = app.buttons["File actions"]
      for forward in [true, false, true, false] {
        let start = window.coordinate(withNormalizedOffset: CGVector(dx: 0.55, dy: forward ? 0.75 : 0.35))
        let end = window.coordinate(withNormalizedOffset: CGVector(dx: 0.55, dy: forward ? 0.35 : 0.75))
        start.press(
          forDuration: 0.01,
          thenDragTo: end,
          withVelocity: XCUIGestureVelocity(rawValue: 480),
          thenHoldForDuration: 0.1
        )
        XCTAssertTrue(forward ? actions.waitForNonExistence(timeout: 6) : actions.waitForExistence(timeout: 6))
        XCTAssertFalse(app.keyboards.firstMatch.exists)
        for (button, frame) in zip(buttons, frames) {
          XCTAssertTrue(app.buttons[button].isHittable)
          XCTAssertEqual(app.buttons[button].frame.midX, frame.midX, accuracy: 2)
          XCTAssertEqual(app.buttons[button].frame.midY, frame.midY, accuracy: 2)
        }
        if forward { capture("reading-" + mode) }
      }
    }
    choose("Rendered")
    XCTAssertTrue(app.buttons["Share"].waitForExistence(timeout: 10))
  }

  private func rotateWindow(to orientation: UIDeviceOrientation, line: UInt = #line) {
    let window = app.windows.firstMatch
    XCUIDevice.shared.orientation = orientation
    let matches = NSPredicate { _, _ in
      MainActor.assumeIsolated {
        let size = window.frame.size
        return size.width > 0 && size.height > 0 && (size.width > size.height) == orientation.isLandscape
      }
    }
    let changed = XCTNSPredicateExpectation(predicate: matches, object: nil)
    XCTAssertEqual(
      XCTWaiter.wait(for: [changed], timeout: 10),
      .completed,
      "Window stayed at \(window.frame)",
      line: line
    )
  }

  #if targetEnvironment(simulator) && DUO_POSES
    // The inner screen has the opposite aspect ratio to the cover. During
    // handoff the app frame can already be final while the window is tiny.
    private func waitForPane(
      _ element: XCUIElement,
      line: UInt = #line,
      matches: @escaping @MainActor (CGRect, CGRect) -> Bool
    ) {
      let window = app.windows.firstMatch
      let ready = NSPredicate { _, _ in
        MainActor.assumeIsolated {
          guard window.exists, element.exists else { return false }
          let bounds = window.frame
          let frame = element.frame
          return !frame.isEmpty && bounds.contains(frame) && matches(bounds, frame)
        }
      }
      let settled = XCTNSPredicateExpectation(predicate: ready, object: nil)
      XCTAssertEqual(
        XCTWaiter.wait(for: [settled], timeout: 18),
        .completed,
        "Window \(window.frame), control \(element.exists ? element.frame : .null)",
        line: line
      )
    }

    func testDuoReader() throws {
      let device = XCUIDevice.shared
      let hinge = try XCTUnwrap(device.hinge)
      hinge.angle = 0
      defer {
        hinge.angle = 0
        device.orientation = .portrait
      }
      enter()
      open("welcome.mdx")
      choose("Rendered")
      let heading = target("Drawings and diagrams")
      XCTAssertTrue(heading.waitForExistence(timeout: 12))
      let cover = app.windows.firstMatch.frame.size
      let focus = app.buttons["Full screen"]
      rotateWindow(to: .landscapeLeft)
      hinge.angle = .pi / 2
      waitForPane(focus) { window, button in
        window.height > cover.height && button.maxY <= window.midY
      }
      let mode = app.buttons["Document view"]
      let left = mode.frame.maxX
      let right = focus.frame.minX
      waitForPane(heading) { window, text in
        text.minX >= left && text.maxX <= right && text.maxY <= window.midY
      }
      capture("reader-top")
      let original = focus.frame
      focus.tap()
      let exit = app.buttons["Exit full screen"]
      XCTAssertTrue(exit.waitForExistence(timeout: 12))
      XCTAssertFalse(mode.exists)
      XCTAssertEqual(exit.frame.midX, original.midX, accuracy: 2)
      XCTAssertEqual(exit.frame.midY, original.midY, accuracy: 2)
      waitForPane(heading) { _, text in text.minX < left }
      capture("reader-top-focus")
      exit.tap()
      XCTAssertTrue(mode.waitForExistence(timeout: 12))
      waitForPane(heading) { _, text in text.minX >= left && text.maxX <= right }

      // The cover has a side navigation bar in landscape. Its inset goes
      // away in fullscreen. Check that the button follows a new window,
      // then recovers its original position on return.
      hinge.angle = 0
      waitForPane(focus) { window, _ in window.size == CGSize(width: cover.height, height: cover.width) }
      let start = focus.frame
      focus.tap()
      XCTAssertTrue(exit.waitForExistence(timeout: 10))
      XCTAssertEqual(exit.frame.midX, start.midX, accuracy: 2)
      rotateWindow(to: .portrait)
      waitForPane(exit) { window, item in item.minX > window.midX && item.minY > window.midY }
      XCTAssertTrue(exit.isHittable)
      capture("rotated-cover-focus")
      rotateWindow(to: .landscapeLeft)
      waitForPane(exit) { _, item in abs(item.midX - start.midX) <= 2 && abs(item.midY - start.midY) <= 2 }
      XCTAssertTrue(exit.isHittable)
      capture("returned-cover-focus")
      exit.tap()
      XCTAssertTrue(mode.waitForExistence(timeout: 12))
    }

    func testDuoDraft() throws {
      let device = XCUIDevice.shared
      let hinge = try XCTUnwrap(device.hinge)
      hinge.angle = 0
      defer {
        hinge.angle = 0
        device.orientation = .portrait
      }
      let name = typeLinkedDraft()
      expectSourceLine("[Itinerary](welcome.mdx)")
      let keyboard = app.keyboards.firstMatch
      let hide = app.webViews.buttons["Hide keyboard"].firstMatch
      waitForPane(hide) { window, button in
        guard keyboard.exists else { return false }
        let keys = keyboard.frame
        return window.contains(keys) && button.maxY <= keys.minY
      }
      XCTAssertTrue(hide.isHittable)
      // XCTest can tap the pre-keyboard location of this WebKit button
      // on the cover. Use the visible button in the window's coordinates.
      let window = app.windows.firstMatch
      let button = hide.frame
      let center = CGVector(dx: button.midX - window.frame.minX, dy: button.midY - window.frame.minY)
      capture("draft-keyboard")
      window.coordinate(withNormalizedOffset: .zero).withOffset(center).tap()
      XCTAssertTrue(keyboard.waitForNonExistence(timeout: 8))
      expectSourceLine("[Itinerary](welcome.mdx)")
      let cover = app.windows.firstMatch.frame.size
      let focus = app.buttons["Full screen"]
      let source = target("Source text")
      hinge.angle = .pi
      waitForPane(focus) { window, button in
        window.width > cover.height && button.minX > window.midX
      }
      expectSourceLine("[Itinerary](welcome.mdx)")
      capture("draft-inner")
      hinge.angle = .pi / 2
      waitForPane(focus) { window, button in
        window.width > cover.height && button.maxX <= window.midX
      }
      expectSourceLine("[Itinerary](welcome.mdx)")
      capture("draft-left")
      device.orientation = .landscapeLeft
      waitForPane(focus) { window, button in
        window.height > cover.height && button.maxY <= window.midY
      }
      let left = app.buttons["Document view"].frame.maxX
      let right = focus.frame.minX
      waitForPane(source) { window, text in
        text.minX >= left && text.maxX <= right && text.maxY <= window.midY + 1
      }
      expectSourceLine("[Itinerary](welcome.mdx)")
      XCTAssertTrue(documentStatus("Unsaved").exists)
      capture("draft-top")
      hinge.angle = .pi
      waitForPane(focus) { window, button in
        window.height > cover.height && button.minY > window.midY
      }
      expectSourceLine("[Itinerary](welcome.mdx)")
      hinge.angle = 0
      waitForPane(focus) { window, _ in window.size == CGSize(width: cover.height, height: cover.width) }
      rotateWindow(to: .portrait)
      expectSourceLine("[Itinerary](welcome.mdx)")
      let save = app.buttons["Save"]
      XCTAssertTrue(save.wait(for: \.isEnabled, toEqual: true, timeout: 10))
      save.tap()
      XCTAssertTrue(documentStatus("Saved locally").waitForExistence(timeout: 12))
      backFromEditor()
      open(name)
      choose("Rendered")
      XCTAssertTrue(target("Itinerary").waitForExistence(timeout: 12))
      XCTAssertFalse(save.exists)
      capture("draft-reopened")
    }

    func testDuoDrawingMenu() throws {
      let device = XCUIDevice.shared
      let hinge = try XCTUnwrap(device.hinge)
      hinge.angle = 0
      defer {
        hinge.angle = 0
        device.orientation = .portrait
      }
      enter()
      open("sketch.excalidraw")
      let tools = target("More tools")
      XCTAssertTrue(tools.waitForExistence(timeout: 20))
      if app.buttons["Got it"].exists { app.buttons["Got it"].tap() }
      let cover = app.windows.firstMatch.frame.size
      let fit = target("Fit drawing")
      XCTAssertTrue(fit.waitForExistence(timeout: 10))
      hinge.angle = .pi
      waitForPane(fit) { window, item in window.width > cover.height && item.maxX <= window.width }
      capture("menu-inner")
      hinge.angle = .pi / 2
      waitForPane(fit) { window, item in window.width > cover.height && item.maxX <= window.midX }
      capture("menu-left")
      device.orientation = .landscapeLeft
      waitForPane(fit) { window, item in window.height > cover.height && item.maxY <= window.midY }
      capture("menu-top")
      XCTAssertTrue(fit.isHittable)
      fit.tap()
      XCTAssertTrue(tools.isHittable)
      XCTAssertFalse(tools.frame.intersects(app.buttons["Full screen"].frame))
      capture("fitted-top")
    }
  #endif

  private func cycleFocus(name: String) {
    for orientation in [UIDeviceOrientation.portrait, .landscapeLeft, .landscapeRight] {
      rotateWindow(to: orientation)
      let enter = app.buttons["Full screen"]
      XCTAssertTrue(enter.waitForExistence(timeout: 12))
      XCTAssertTrue(enter.isHittable)
      let original = enter.frame
      if name == "document", orientation.isLandscape, UIDevice.current.userInterfaceIdiom == .phone {
        let mode = app.buttons["Document view"]
        let share = app.buttons["Share"]
        XCTAssertEqual(mode.frame.midX, share.frame.midX, accuracy: 2)
        XCTAssertFalse(mode.frame.intersects(share.frame))
        XCTAssertLessThanOrEqual(share.frame.maxX, target("Welcome to elaborat.ing").frame.minX)
      }
      capture("\(name)-\(orientation.rawValue)")
      enter.tap()
      if app.buttons["Got it"].exists { app.buttons["Got it"].tap() }
      let exit = app.buttons["Exit full screen"]
      XCTAssertTrue(exit.waitForExistence(timeout: 10), app.debugDescription)
      XCTAssertTrue(exit.isHittable)
      XCTAssertEqual(exit.frame.midX, original.midX, accuracy: 2)
      XCTAssertEqual(exit.frame.midY, original.midY, accuracy: 2)
      for hidden in [
        "Back", "File actions", "More tools", "Fit drawing", "Document view", "Drawing view", "Insert block", "Undo",
        "Redo", "Shape", "Share",
      ] {
        XCTAssertFalse(target(hidden).exists, "\(hidden) should be hidden in full screen")
      }
      capture("\(name)-focus-\(orientation.rawValue)")
      exit.tap()
      XCTAssertTrue(app.buttons["File actions"].waitForExistence(timeout: 8))
    }
    XCUIDevice.shared.orientation = .portrait
  }

  #if targetEnvironment(simulator) && GUEST_FIXTURE
    private func performEscape() throws {
      let action = try XCTUnwrap(URL(string: "elaborating-qa://accessibility-escape"))
      app.open(action)
    }

    func testEscapeFromFullscreen() throws {
      app.launchArguments.append("-TestAccessibilityEscape")
      enter()
      let full = app.buttons["Full screen"]
      let exit = app.buttons["Exit full screen"]
      for name in ["welcome.mdx", "sketch.excalidraw"] {
        open(name)
        if name == "welcome.mdx" {
          choose("Rendered")
          XCTAssertTrue(app.buttons["Share"].waitForExistence(timeout: 12))
        }
        else {
          XCTAssertTrue(target("More tools").waitForExistence(timeout: 20))
          if app.buttons["Got it"].exists { app.buttons["Got it"].tap() }
        }
        full.tap()
        XCTAssertTrue(exit.waitForExistence(timeout: 10))
        try performEscape()
        XCTAssertTrue(full.waitForExistence(timeout: 8), app.debugDescription)
        XCTAssertTrue(app.buttons["File actions"].wait(for: \.isHittable, toEqual: true, timeout: 5))
        XCTAssertFalse(exit.exists)
        capture(name + "-escaped")
        if name == "welcome.mdx" {
          backFromEditor()
        }
        else {
          app.buttons["Back"].firstMatch.tap()
        }
        XCTAssertTrue(file(name).waitForExistence(timeout: 12))
      }
    }

    func testEscapeFromDraft() throws {
      app.launchArguments.append("-TestAccessibilityEscape")
      _ = typeLinkedDraft()
      let hide = app.webViews.buttons["Hide keyboard"].firstMatch
      XCTAssertTrue(hide.wait(for: \.isHittable, toEqual: true, timeout: 8))
      hide.tap()
      XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 8))
      app.buttons["Full screen"].tap()
      XCTAssertTrue(app.buttons["Exit full screen"].waitForExistence(timeout: 10))
      try performEscape()
      XCTAssertTrue(documentStatus("Unsaved").waitForExistence(timeout: 10))
      expectSourceLine("[Itinerary](welcome.mdx)")
      XCTAssertFalse(app.alerts.firstMatch.exists)
      capture("draft-escaped")
      try performEscape()
      let keep = app.alerts.buttons["Keep editing"]
      XCTAssertTrue(keep.waitForExistence(timeout: 8))
      keep.tap()
      expectSourceLine("[Itinerary](welcome.mdx)")
    }

    func testEscapeFromEmbeddedDrawing() throws {
      app.launchArguments.append("-TestAccessibilityEscape")
      enter()
      open("welcome.mdx")
      choose("Rendered")
      let drawing = target("View drawing sketch.excalidraw")
      XCTAssertTrue(drawing.waitForExistence(timeout: 20))
      drawing.tap()
      let zoom = target("Zoom in")
      XCTAssertTrue(zoom.waitForExistence(timeout: 15))
      let expand = target("Full screen")
      capture("viewer-initial")
      XCTAssertTrue(expand.wait(for: \.isHittable, toEqual: true, timeout: 8), app.debugDescription)
      expand.tap()
      XCTAssertTrue(target("Exit full screen").waitForExistence(timeout: 10))
      try performEscape()
      XCTAssertTrue(zoom.waitForExistence(timeout: 8), app.debugDescription)
      XCTAssertFalse(app.buttons["File actions"].exists)
      capture("viewer-escaped-fullscreen")
      target("Viewer actions").tap()
      let fit = target("Fit entire drawing")
      XCTAssertTrue(fit.waitForExistence(timeout: 8))
      try performEscape()
      XCTAssertTrue(fit.waitForNonExistence(timeout: 8))
      XCTAssertTrue(zoom.isHittable)
      try performEscape()
      XCTAssertTrue(zoom.waitForNonExistence(timeout: 10))
      XCTAssertTrue(app.buttons["Share"].waitForExistence(timeout: 10))
      XCTAssertTrue(drawing.isHittable)
      capture("viewer-escaped")
    }
  #endif

  func testDocumentFocus() {
    enter()
    open("welcome.mdx")
    choose("Rendered")
    XCTAssertTrue(app.buttons["Share"].waitForExistence(timeout: 12))
    cycleFocus(name: "document")
  }

  func testDiagramModes() {
    enter()
    open("flow.d2")
    choose("Code")
    XCTAssertTrue(target("Source text").waitForExistence(timeout: 15), app.debugDescription)
    capture("diagram-code")
    choose("Canvas")
    XCTAssertTrue(target("Fit drawing").waitForExistence(timeout: 25), app.debugDescription)
    XCTAssertFalse(app.buttons["Shape"].exists)
    XCTAssertFalse(app.buttons["More tools"].exists)
    if app.buttons["Got it"].exists { app.buttons["Got it"].tap() }
    capture("diagram-canvas")
    choose("Regenerate")
    let notice = app.descendants(matching: .any).matching(
      NSPredicate(format: "label CONTAINS %@", "Regenerated. Freehand additions and moved shapes were kept.")
    ).firstMatch
    XCTAssertTrue(notice.waitForExistence(timeout: 25), app.debugDescription)
    capture("diagram-regenerated")
    if app.buttons["Save"].exists && app.buttons["Save"].isHittable { app.buttons["Save"].tap() }
    let back = app.buttons["Back"].firstMatch
    XCTAssertTrue(back.waitForExistence(timeout: 12))
    back.tap()
    XCTAssertTrue(file("flow.d2").waitForExistence(timeout: 12), app.debugDescription)
  }

  func testDrawingFit() {
    enter()
    open("sketch.excalidraw")
    let tools = target("More tools")
    XCTAssertTrue(tools.waitForExistence(timeout: 20))
    if app.buttons["Got it"].exists { app.buttons["Got it"].tap() }
    let actions = app.buttons["File actions"]
    defer { XCUIDevice.shared.orientation = .portrait }
    for orientation in [UIDeviceOrientation.portrait, .landscapeLeft] {
      rotateWindow(to: orientation)
      XCTAssertTrue(actions.waitForExistence(timeout: 12), app.debugDescription)
      let headerBottom = actions.frame.maxY
      let fit = target("Fit drawing")
      XCTAssertTrue(fit.waitForExistence(timeout: 12), app.debugDescription)
      capture("fit-menu-\(orientation.rawValue)")
      // WebKit can report an item as hittable even when UIKit covers it.
      XCTAssertFalse(app.navigationBars.firstMatch.exists)
      XCTAssertGreaterThanOrEqual(fit.frame.minY, headerBottom)
      fit.tap()
      XCTAssertTrue(fit.isHittable)
      XCTAssertTrue(tools.isHittable)
      capture("drawing-fit-\(orientation.rawValue)")
    }
  }

  func testEmbeddedDiagramDraft() {
    enter()
    open("welcome.mdx")
    choose("Rendered")
    let diagram = target("View diagram flow.d2")
    XCTAssertTrue(diagram.waitForExistence(timeout: 15), app.debugDescription)
    if !diagram.isHittable { app.webViews.firstMatch.swipeUp() }
    diagram.tap()
    let edit = target("Edit diagram")
    XCTAssertTrue(edit.waitForExistence(timeout: 10), app.debugDescription)
    edit.tap()
    let input = target("Diagram source")
    XCTAssertTrue(input.waitForExistence(timeout: 10), app.debugDescription)
    input.tap()
    input.typeText("# Preview\n")
    capture("embedded-editor")
    target("Keep diagram draft").tap()
    XCTAssertTrue(edit.wait(for: \.isHittable, toEqual: true, timeout: 18), app.debugDescription)
    edit.tap()
    XCTAssertTrue(input.waitForExistence(timeout: 10))
    XCTAssertTrue((input.value as? String)?.contains("# Preview") == true)
    target("Cancel").tap()
    target("Close").tap()
    XCTAssertTrue(diagram.wait(for: \.isHittable, toEqual: true, timeout: 8))
  }

  func testEmbeddedDrawing() {
    enter()
    open("welcome.mdx")
    choose("Rendered")
    let drawing = target("View drawing sketch.excalidraw")
    XCTAssertTrue(drawing.waitForExistence(timeout: 20), app.debugDescription)
    drawing.tap()
    let zoom = target("Zoom in")
    XCTAssertTrue(zoom.waitForExistence(timeout: 15), app.debugDescription)
    zoom.tap()
    capture("embedded-zoom")
    let expand = target("Full screen")
    XCTAssertTrue(expand.isHittable)
    let location = expand.frame
    expand.tap()
    let exit = target("Exit full screen")
    XCTAssertTrue(exit.waitForExistence(timeout: 10), app.debugDescription)
    XCTAssertTrue(zoom.waitForNonExistence(timeout: 6))
    XCTAssertEqual(exit.frame.midX, location.midX, accuracy: 2)
    XCTAssertEqual(exit.frame.midY, location.midY, accuracy: 2)
    capture("embedded-focus")
    exit.tap()
    XCTAssertTrue(zoom.waitForExistence(timeout: 10))
    target("Fit").tap()
    capture("embedded-fit")
    target("Close").tap()
    XCTAssertTrue(zoom.waitForNonExistence(timeout: 10))
    XCTAssertTrue(app.buttons["Share"].waitForExistence(timeout: 10))
    XCTAssertTrue(drawing.isHittable)
    capture("embedded-return")
  }

  func testDrawingControls() {
    enter()
    open("sketch.excalidraw")
    let tools = target("More tools")
    let focus = app.buttons["Full screen"]
    XCTAssertTrue(tools.waitForExistence(timeout: 20))
    if app.buttons["Got it"].exists { app.buttons["Got it"].tap() }
    let hand = app.buttons["Hand"]
    XCTAssertTrue(hand.wait(for: \.isSelected, toEqual: true, timeout: 10), app.debugDescription)
    XCTAssertFalse(app.buttons["Save"].exists)
    capture("drawing-tools")
    let fit = app.buttons["Fit drawing"]
    XCTAssertTrue(fit.isHittable)
    XCTAssertFalse(focus.frame.intersects(fit.frame))
    XCTAssertTrue(tools.isHittable)
    fit.tap()
    let shape = app.buttons["Shape"]
    shape.press(forDuration: 0.75)
    let ellipse = app.buttons["Ellipse"]
    XCTAssertTrue(ellipse.waitForExistence(timeout: 5), app.debugDescription)
    capture("shape-chooser")
    ellipse.tap()
    XCTAssertTrue(shape.wait(for: \.isSelected, toEqual: true, timeout: 5))
    hand.tap()
    shape.tap()
    XCTAssertEqual(shape.value as? String, "Ellipse")
    let surface = app.windows.firstMatch
    let top = surface.coordinate(withNormalizedOffset: CGVector(dx: 0.35, dy: 0.31))
    let bottom = surface.coordinate(withNormalizedOffset: CGVector(dx: 0.64, dy: 0.42))
    top.press(forDuration: 0.1, thenDragTo: bottom)
    let undo = app.buttons["Undo"]
    XCTAssertTrue(undo.wait(for: \.isEnabled, toEqual: true, timeout: 7), app.debugDescription)
    XCTAssertTrue(app.buttons["Save"].exists)
    capture("selected-shape")
    let style = app.buttons["Style"]
    XCTAssertTrue(style.waitForExistence(timeout: 5))
    style.tap()
    let colour = target("Stroke colour")
    XCTAssertTrue(colour.waitForExistence(timeout: 6), app.debugDescription)
    colour.tap()
    let blue = target("Blue")
    XCTAssertTrue(blue.wait(for: \.isHittable, toEqual: true, timeout: 5), app.debugDescription)
    capture("stroke-menu")
    blue.tap()
    XCTAssertTrue(style.wait(for: \.isHittable, toEqual: true, timeout: 8))
    capture("styled-shape")
    app.buttons["Duplicate selection"].tap()
    XCTAssertTrue(app.buttons["Delete selection"].waitForExistence(timeout: 4))
    capture("duplicate")
    app.buttons["Delete selection"].tap()
    XCTAssertTrue(style.waitForNonExistence(timeout: 6), app.debugDescription)
    undo.tap()
    XCTAssertTrue(style.waitForExistence(timeout: 6))
    for _ in 0..<3 { undo.tap() }

    let redo = app.buttons["Redo"]
    XCTAssertTrue(redo.wait(for: \.isEnabled, toEqual: true, timeout: 7))
    redo.tap()
    XCTAssertTrue(undo.wait(for: \.isEnabled, toEqual: true, timeout: 7))
    undo.tap()
    let start = focus.frame
    focus.tap()
    let exit = app.buttons["Exit full screen"]
    XCTAssertTrue(exit.waitForExistence(timeout: 10))
    XCTAssertTrue(tools.waitForNonExistence(timeout: 5))
    XCTAssertEqual(start.midX, exit.frame.midX, accuracy: 2)
    XCTAssertEqual(start.midY, exit.frame.midY, accuracy: 2)
    capture("drawing-tools-focus")
    exit.tap()
    XCTAssertTrue(tools.waitForExistence(timeout: 8))
  }

  func testCanvasFocus() {
    enter()
    open("sketch.excalidraw")
    XCTAssertTrue(target("More tools").waitForExistence(timeout: 20), app.debugDescription)
    if app.buttons["Got it"].exists { app.buttons["Got it"].tap() }
    cycleFocus(name: "drawing")
  }
}
