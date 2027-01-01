import XCTest

// Run only on the disposable guest installation described in .maestro/README.md.
final class GestureTests: XCTestCase {
  override func setUpWithError() throws {
    XCUIDevice.shared.orientation = .portrait
  }
  private func open(_ app: XCUIApplication, file: String = "welcome.mdx") {
    app.terminate()
    app.open(URL(string: "elaborating://projects/6c0ca1a0-0000-4000-8000-000000000001/\(file)")!)
    // A new simulator asks before opening this app's custom-scheme link.
    let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    let confirmation = springboard.alerts.buttons["Open"]
    if confirmation.exists { confirmation.tap() }
  }
  private func drag(_ app: XCUIApplication, end: CGFloat, hold: TimeInterval = 0) {
    let window = app.windows.firstMatch
    window.coordinate(withNormalizedOffset: CGVector(dx: 0.001, dy: 0.5))
      .press(forDuration: 0.01,
        thenDragTo: window.coordinate(withNormalizedOffset: CGVector(dx: end, dy: 0.5)),
        withVelocity: XCUIGestureVelocity(rawValue: 300), thenHoldForDuration: hold)
  }
  private func choose(_ title: String, in app: XCUIApplication) {
    app.buttons["File actions"].tap()
    app.buttons[title].tap()
  }
  private func control(_ label: String, in app: XCUIApplication) -> XCUIElement {
    // WebKit exposes aria-pressed buttons as switches on newer iOS runtimes.
    app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", label)).firstMatch
  }
  private func capture(_ name: String, in app: XCUIApplication) {
    let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    attachment.name = name
    attachment.lifetime = .keepAlways
    add(attachment)
  }
  private func orient(_ orientation: UIDeviceOrientation, in app: XCUIApplication) {
    XCUIDevice.shared.orientation = orientation
    let landscape = orientation == .landscapeLeft || orientation == .landscapeRight
    let settled = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
      let frame = app.windows.firstMatch.frame
      return landscape ? frame.width > frame.height : frame.height > frame.width
    }, object: nil)
    wait(for: [settled], timeout: 5)
  }
  private func audit(_ app: XCUIApplication) throws {
    try app.performAccessibilityAudit { issue in
      let details = [issue.compactDescription, issue.detailedDescription, issue.element?.debugDescription ?? "No element"].joined(separator: "\n")
      let attachment = XCTAttachment(string: details)
      attachment.name = "accessibility-issue"
      attachment.lifetime = .keepAlways
      self.add(attachment)
      // RN scales the backing font itself instead of setting UIKit's automatic
      // font flag. Verified on the installed SE: 17pt -> 60.707pt at AX XXXL.
      // Keep this one metadata warning visible in the receipt; audit every
      // other issue, and exercise the large-text layout separately.
      if issue.auditType == .dynamicType && issue.element?.identifier == "comment-composer" { return true }
      return false
    }
  }
  private func checkVisibleBounds(_ element: XCUIElement, in app: XCUIApplication) {
    XCTAssertTrue(element.isHittable)
    let bounds = app.windows.firstMatch.frame
    XCTAssertGreaterThanOrEqual(element.frame.minX, bounds.minX)
    XCTAssertLessThanOrEqual(element.frame.maxX, bounds.maxX)
    XCTAssertGreaterThanOrEqual(element.frame.minY, bounds.minY)
    XCTAssertLessThanOrEqual(element.frame.maxY, bounds.maxY)
    if app.keyboards.firstMatch.exists {
      XCTAssertLessThanOrEqual(element.frame.maxY, app.keyboards.firstMatch.frame.minY)
    }
  }
  private func checkFocus(_ app: XCUIApplication, name: String) {
    for (orientation, suffix) in [(UIDeviceOrientation.portrait, "portrait"), (.landscapeLeft, "landscape-left"), (.landscapeRight, "landscape-right")] {
      XCUIDevice.shared.orientation = orientation
      let enter = control("Full screen", in: app)
      XCTAssertTrue(enter.waitForExistence(timeout: 15))
      XCTAssertTrue(enter.isHittable)
      let original = enter.frame
      capture("\(name)-\(suffix)-normal", in: app)
      enter.tap()
      if app.buttons["Got it"].exists { app.buttons["Got it"].tap() }
      let exit = control("Exit full screen", in: app)
      XCTAssertTrue(exit.waitForExistence(timeout: 10))
      XCTAssertTrue(exit.isHittable)
      XCTAssertEqual(exit.frame.midX, original.midX, accuracy: 2)
      XCTAssertEqual(exit.frame.midY, original.midY, accuracy: 2)
      for hidden in ["Back", "File actions", "More tools", "Fit drawing", "Hide keyboard", "Document view", "Drawing view", "Insert block"] {
        XCTAssertFalse(control(hidden, in: app).exists, "\(hidden) must leave the accessibility tree in Focus.")
      }
      capture("\(name)-\(suffix)-focus", in: app)
      exit.tap()
      XCTAssertTrue(control("File actions", in: app).waitForExistence(timeout: 10))
    }
    XCUIDevice.shared.orientation = .portrait
  }
  func testProjectHierarchyAndNativeMenu() {
    continueAfterFailure = false
    let app = XCUIApplication(bundleIdentifier: "ing.elaborat.mobile")
    open(app)
    XCTAssertTrue(app.buttons["File actions"].waitForExistence(timeout: 30))
    choose("Source", in: app)
    choose("Rendered", in: app)
    app.buttons["Back"].tap()
    let files = app.tables["Project files and folders"]
    XCTAssertTrue(files.waitForExistence(timeout: 10))
    let note = files.cells.containing(.staticText, identifier: "welcome.mdx").firstMatch
    XCTAssertTrue(note.waitForExistence(timeout: 10))
    capture("project-files-native", in: app)
    note.tap()
    XCTAssertTrue(app.buttons["File actions"].waitForExistence(timeout: 10))
    drag(app, end: 0.2, hold: 0.3)
    XCTAssertTrue(app.buttons["File actions"].exists)
    drag(app, end: 0.95)
    XCTAssertTrue(files.waitForExistence(timeout: 10))
    app.navigationBars.buttons.element(boundBy: 0).tap()
    XCTAssertTrue(app.navigationBars["Projects"].waitForExistence(timeout: 10))
    // UIKit exposes the native action as a table cell. Expo exposes a button.
    XCTAssertTrue(control("Start writing", in: app).waitForExistence(timeout: 10))
    app.buttons["Project actions"].tap()
    XCTAssertTrue(app.buttons["Open workspace link"].waitForExistence(timeout: 5))
    capture("projects-native-menu", in: app)
    app.buttons["Open workspace link"].tap()
    XCTAssertTrue(app.alerts["Open workspace link"].waitForExistence(timeout: 5))
    app.alerts.buttons["Cancel"].tap()
    control("Start writing", in: app).tap()
    XCTAssertTrue(files.waitForExistence(timeout: 10))
  }

  func testFirstNoteInEmptyFolder() {
    continueAfterFailure = false
    let app = XCUIApplication(bundleIdentifier: "ing.elaborat.mobile")
    open(app)
    XCTAssertTrue(app.buttons["File actions"].waitForExistence(timeout: 30))
    app.buttons["Back"].tap()
    let files = app.tables["Project files and folders"]
    let add = app.buttons["Add to project"]
    XCTAssertTrue(add.waitForExistence(timeout: 10))
    XCTAssertTrue(add.wait(for: \.isEnabled, toEqual: true, timeout: 5))
    add.tap()
    app.buttons["New folder"].tap()
    let folder = "Drafts " + UUID().uuidString.prefix(6)
    let name = app.alerts.textFields.firstMatch
    name.typeText(String(folder))
    app.alerts.buttons["Create"].tap()
    let row = files.cells.containing(.staticText, identifier: String(folder)).firstMatch
    XCTAssertTrue(app.alerts.firstMatch.waitForNonExistence(timeout: 5))
    XCTAssertTrue(row.waitForExistence(timeout: 10))
    XCTAssertTrue(row.isHittable)
    capture("created-folder", in: app)
    row.tap()
    XCTAssertTrue(app.navigationBars[String(folder)].waitForExistence(timeout: 5), app.debugDescription)
    let create = files.cells.containing(.staticText, identifier: "New note").firstMatch
    XCTAssertTrue(create.waitForExistence(timeout: 5), app.debugDescription)
    XCTAssertTrue(create.isHittable)
    XCTAssertGreaterThanOrEqual(create.frame.minY, app.navigationBars.firstMatch.frame.maxY - 1)
    capture("empty-folder", in: app)
    create.tap()
    name.typeText("First note")
    app.alerts.buttons["Create"].tap()
    XCTAssertTrue(app.buttons["File actions"].waitForExistence(timeout: 15))
    choose("Source", in: app)
    XCTAssertTrue(control("Source text", in: app).waitForExistence(timeout: 10))
    app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.4, dy: 0.20)).tap()
    if app.buttons["Continue"].exists { app.buttons["Continue"].tap() }
    app.typeText("A line saved locally")
    app.buttons["Hide keyboard"].tap()
    app.buttons["Save"].tap()
    XCTAssertTrue(app.buttons["Save"].waitForNonExistence(timeout: 10))
    // The system back chevron can take the previous folder title as its
    // accessibility label. It remains icon-only on screen.
    let returnToFolder = app.navigationBars.buttons.matching(
      NSPredicate(format: "label IN %@", ["Back", String(folder)])).firstMatch
    returnToFolder.tap()
    let note = files.cells.containing(.staticText, identifier: "First note.mdx").firstMatch
    XCTAssertTrue(note.waitForExistence(timeout: 10))
    note.tap()
    XCTAssertTrue(app.buttons["File actions"].waitForExistence(timeout: 15))
    choose("Rendered", in: app)
    XCTAssertTrue(control("A line saved locally", in: app).waitForExistence(timeout: 10))
    capture("reopened-note-rendered", in: app)
    returnToFolder.tap()
    XCTAssertTrue(app.navigationBars[String(folder)].waitForExistence(timeout: 5), app.debugDescription)
    XCTAssertTrue(files.cells.containing(.staticText, identifier: "First note.mdx").firstMatch.waitForExistence(timeout: 10), app.debugDescription)
    capture("return-to-folder", in: app)
    app.navigationBars.buttons.element(boundBy: 0).tap()
    XCTAssertTrue(files.cells.containing(.staticText, identifier: String(folder)).firstMatch.waitForExistence(timeout: 10), app.debugDescription)
  }

  // The middle excludes the bars and keyboard. A frozen editor must not
  // pass merely because its controls stayed in place.
  private func documentCrop() throws -> Data {
    let image = try XCTUnwrap(XCUIScreen.main.screenshot().image.cgImage)
    let rect = CGRect(x: image.width / 6, y: image.height / 3, width: image.width * 2 / 3, height: image.height / 4)
    return try XCTUnwrap(UIImage(cgImage: XCTUnwrap(image.cropping(to: rect))).pngData())
  }

  func testScrollingKeepsKeyboardClosedAndControlsFixed() throws {
    continueAfterFailure = false
    let app = XCUIApplication(bundleIdentifier: "ing.elaborat.mobile")
    open(app)
    XCTAssertTrue(app.buttons["File actions"].waitForExistence(timeout: 30))
    XCTAssertTrue(app.buttons["Full screen"].waitForExistence(timeout: 15))
    for mode in ["Rendered", "Source"] {
      choose(mode, in: app)
      if mode == "Rendered" {
        XCTAssertTrue(app.buttons["Insert block"].waitForExistence(timeout: 10))
      } else {
        XCTAssertTrue(control("Source text", in: app).waitForExistence(timeout: 10))
      }
      if app.buttons["Hide keyboard"].exists && app.keyboards.firstMatch.exists { app.buttons["Hide keyboard"].tap() }
      let focus = app.buttons["Full screen"]
      XCTAssertTrue(focus.waitForExistence(timeout: 10))
      let original = focus.frame
      let view = app.buttons["Document view"], insert = app.buttons["Insert block"]
      let originalView = view.frame
      let rendered = mode == "Rendered"
      let originalInsert = rendered ? insert.frame : .zero
      let window = app.windows.firstMatch
      let before = try documentCrop()
      for step in 0..<4 {
        let down = step % 2 == 0
        window.coordinate(withNormalizedOffset: CGVector(dx: 0.55, dy: down ? 0.75 : 0.35))
          .press(forDuration: 0.01, thenDragTo: window.coordinate(withNormalizedOffset: CGVector(dx: 0.55, dy: down ? 0.35 : 0.75)), withVelocity: .slow, thenHoldForDuration: 0)
        let bar = app.buttons["File actions"]
        XCTAssertTrue(down ? bar.waitForNonExistence(timeout: 4) : bar.waitForExistence(timeout: 4))
        if step == 0 {
          XCTAssertFalse(try documentCrop() == before, "The visible document did not scroll.")
          capture("scrolled-\(mode)", in: app)
        }
        XCTAssertEqual(view.frame, originalView)
        if rendered { XCTAssertEqual(insert.frame, originalInsert) }
        XCTAssertFalse(app.keyboards.firstMatch.exists, "A scroll must not focus the \(mode) editor.")
        XCTAssertEqual(focus.frame.midX, original.midX, accuracy: 1)
        XCTAssertEqual(focus.frame.midY, original.midY, accuracy: 1)
      }
      capture("scroll-\(mode)-controls-fixed", in: app)
    }
  }

  func testLandscapeControlsUseDeviceEdges() {
    continueAfterFailure = false
    let app = XCUIApplication(bundleIdentifier: "ing.elaborat.mobile")
    open(app)
    XCTAssertTrue(app.buttons["File actions"].waitForExistence(timeout: 30))
    choose("Rendered", in: app)
    for orientation in [UIDeviceOrientation.landscapeLeft, .landscapeRight] {
      orient(orientation, in: app)
      let bounds = app.windows.firstMatch.frame
      let focus = app.buttons["Full screen"], view = app.buttons["Document view"]
      XCTAssertTrue(focus.isHittable)
      XCTAssertTrue(view.isHittable)
      XCTAssertGreaterThan(focus.frame.midX, bounds.maxX - 120)
      XCTAssertLessThan(view.frame.midX, bounds.minX + 120)
      let insert = app.buttons["Insert block"]
      XCTAssertTrue(insert.waitForExistence(timeout: 5))
      XCTAssertTrue(insert.isHittable)
      XCTAssertEqual(insert.frame.midX, view.frame.midX, accuracy: 2)
      XCTAssertLessThanOrEqual(insert.frame.maxY + 8, view.frame.minY)
      capture("landscape-controls-" + (orientation == .landscapeLeft ? "left" : "right"), in: app)
      let original = focus.frame
      focus.tap()
      let exit = app.buttons["Exit full screen"]
      XCTAssertTrue(exit.waitForExistence(timeout: 5))
      XCTAssertEqual(exit.frame.midX, original.midX, accuracy: 2)
      XCTAssertEqual(exit.frame.midY, original.midY, accuracy: 2)
      XCTAssertFalse(app.buttons["Document view"].exists)
      XCTAssertFalse(app.buttons["Insert block"].exists)
      capture("landscape-native-focus", in: app)
      exit.tap()
    }
  }

  func testProjectsSearchAndCategoriesInPlace() {
    continueAfterFailure = false
    let app = XCUIApplication(bundleIdentifier: "ing.elaborat.mobile")
    app.terminate()
    app.open(URL(string: "elaborating://s/c5-library.html")!)
    XCTAssertTrue(app.navigationBars["Projects"].waitForExistence(timeout: 30))
    XCTAssertTrue(app.buttons["Field notes, Work · Saved"].waitForExistence(timeout: 10))
    XCTAssertTrue(app.buttons["Garden plans, Personal · Saved"].exists)
    let first = app.buttons["Field notes, Work · Saved"]
    XCTAssertGreaterThanOrEqual(first.frame.minY, app.navigationBars.firstMatch.frame.maxY - 1)
    capture("projects-native-list", in: app)
    XCTAssertFalse(app.searchFields["Search projects"].isHittable)
    app.buttons["Search"].tap()
    let query = app.searchFields["Search projects"]
    XCTAssertTrue(query.waitForExistence(timeout: 5))
    query.tap()
    query.typeText("Field")
    XCTAssertTrue(app.buttons["Garden plans, Personal · Saved"].waitForNonExistence(timeout: 5))
    XCTAssertTrue(app.buttons["Field notes, Work · Saved"].exists)
    XCTAssertFalse(app.buttons["Back"].exists, "Searching must not push a destination.")
    capture("projects-native-inline-search", in: app)
    let dismiss = app.buttons["close"].exists ? app.buttons["close"] : app.buttons["Cancel"]
    dismiss.tap()
    XCTAssertTrue(app.buttons["Garden plans, Personal · Saved"].waitForExistence(timeout: 5))
    app.buttons["Filter projects by category"].tap()
    app.buttons["Work"].tap()
    XCTAssertTrue(app.buttons["Garden plans, Personal · Saved"].waitForNonExistence(timeout: 5))
    XCTAssertTrue(app.buttons["Field notes, Work · Saved"].exists)
    XCTAssertTrue(first.isHittable)
    XCTAssertGreaterThanOrEqual(first.frame.minY, app.navigationBars.firstMatch.frame.maxY - 1)
    capture("projects-native-category-filter", in: app)
    app.buttons["Project actions"].tap()
    app.buttons["New project"].tap()
    XCTAssertTrue(app.alerts["New project"].waitForExistence(timeout: 5))
    app.alerts.buttons["Cancel"].tap()
  }

  func testDocumentFocusAcrossOrientations() {
    continueAfterFailure = false
    let app = XCUIApplication(bundleIdentifier: "ing.elaborat.mobile")
    open(app)
    XCTAssertTrue(app.buttons["File actions"].waitForExistence(timeout: 30))
    choose("Rendered", in: app)
    checkFocus(app, name: "document")
  }
  func testCanvasFocusAcrossOrientations() {
    continueAfterFailure = false
    let app = XCUIApplication(bundleIdentifier: "ing.elaborat.mobile")
    open(app, file: "sketch.excalidraw")
    let tools = control("More tools", in: app)
    XCTAssertTrue(app.buttons["Full screen"].waitForExistence(timeout: 30))
    capture("canvas-loaded", in: app)
    XCTAssertTrue(tools.waitForExistence(timeout: 12), app.debugDescription)
    if app.buttons["Got it"].exists { app.buttons["Got it"].tap() }
    checkFocus(app, name: "canvas")
    XCTAssertTrue(tools.isHittable)
  }
  func testCancelledCompletedAndGuardedBack() {
    continueAfterFailure = false
    let app = XCUIApplication(bundleIdentifier: "ing.elaborat.mobile")
    open(app)
    XCTAssertTrue(app.buttons["File actions"].waitForExistence(timeout: 30))
    XCTAssertFalse(app.buttons["Save"].exists, "Start with a clean disposable guest note.")
    drag(app, end: 0.2, hold: 0.3)
    XCTAssertTrue(app.buttons["File actions"].exists)
    XCTAssertFalse(control("Start writing", in: app).exists)
    drag(app, end: 0.95)
    let files = app.tables["Project files and folders"]
    XCTAssertTrue(files.waitForExistence(timeout: 10))
    files.cells.containing(.staticText, identifier: "welcome.mdx").firstMatch.tap()
    XCTAssertTrue(app.buttons["File actions"].waitForExistence(timeout: 10))

    choose("Source", in: app)
    let source = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Source text")).firstMatch
    XCTAssertTrue(source.waitForExistence(timeout: 15))
    // WebKit reports the whole scrollable text view, whose center can be
    // behind the keyboard. Tap visible document content instead.
    app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.45, dy: 0.22)).tap()
    if app.buttons["Continue"].exists { app.buttons["Continue"].tap() }
    app.typeText("Native gesture draft. ")
    app.buttons["Hide keyboard"].tap()
    XCTAssertTrue(app.buttons["Save"].waitForExistence(timeout: 5))
    drag(app, end: 0.95)
    XCTAssertTrue(app.buttons["Save"].exists)
    XCTAssertTrue(app.buttons["File actions"].exists)
    XCTAssertFalse(control("Start writing", in: app).exists)
    app.buttons["Save"].tap()
    XCTAssertTrue(app.buttons["Save"].waitForNonExistence(timeout: 10))
    choose("Rendered", in: app)
    // Source/Rendered are local state. One native pop returns to project files.
    drag(app, end: 0.95)
    XCTAssertTrue(files.waitForExistence(timeout: 10))
    files.cells.containing(.staticText, identifier: "welcome.mdx").firstMatch.tap()
    XCTAssertTrue(app.buttons["File actions"].waitForExistence(timeout: 10))
  }

  func testProjectSearchReturnsToQuery() {
    continueAfterFailure = false
    let app = XCUIApplication(bundleIdentifier: "ing.elaborat.mobile")
    open(app)
    XCTAssertTrue(app.buttons["File actions"].waitForExistence(timeout: 30))
    app.buttons["Back"].tap()
    let files = app.tables["Project files and folders"]
    XCTAssertTrue(files.waitForExistence(timeout: 10))
    app.buttons["Search"].tap()
    let query = app.searchFields["Search project files"]
    XCTAssertTrue(query.waitForExistence(timeout: 10))
    query.tap()
    query.typeText("welcome")
    let result = files.cells.containing(.staticText, identifier: "welcome.mdx").firstMatch
    XCTAssertTrue(result.waitForExistence(timeout: 10))
    result.tap()
    XCTAssertTrue(app.buttons["File actions"].waitForExistence(timeout: 15))
    drag(app, end: 0.2, hold: 0.3)
    XCTAssertTrue(app.buttons["File actions"].exists)
    drag(app, end: 0.95)
    XCTAssertTrue(query.waitForExistence(timeout: 10))
    XCTAssertEqual(query.value as? String, "welcome")
    capture("project-search-return", in: app)
    let restored = files.cells.containing(.staticText, identifier: "welcome.mdx").firstMatch
    XCTAssertTrue(restored.waitForExistence(timeout: 10), app.debugDescription)
    XCTAssertTrue(restored.isHittable)
    capture("project-search-restored", in: app)
  }

  func testDocumentAccessibility() throws {
    let app = XCUIApplication(bundleIdentifier: "ing.elaborat.mobile")
    open(app)
    XCTAssertTrue(app.buttons["File actions"].waitForExistence(timeout: 30))
    choose("Rendered", in: app)
    let title = app.navigationBars.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "welcome.mdx, Saved locally"))
    XCTAssertEqual(title.count, 1, "The title and save status should be announced once together.")
    XCTAssertFalse(app.navigationBars.staticTexts["welcome.mdx"].exists)
    capture("document-accessibility", in: app)
    try audit(app)
  }

  // Set the simulator's appearance before this journey. The runner receives
  // C5_SYSTEM_APPEARANCE=dark for the dark-system run; otherwise use light.
  func testDocumentAppearance() throws {
    continueAfterFailure = false
    let app = XCUIApplication(bundleIdentifier: "ing.elaborat.mobile")
    open(app)
    XCTAssertTrue(app.buttons["File actions"].waitForExistence(timeout: 30))
    choose("Rendered", in: app)
    let systemDark = ProcessInfo.processInfo.environment["C5_SYSTEM_APPEARANCE"] == "dark"
    for (mode, dark) in [("Dark", true), ("Light", false), ("System", systemDark)] {
      choose("Manage files", in: app)
      XCTAssertTrue(app.buttons["Look and theme"].waitForExistence(timeout: 10))
      app.buttons["Look and theme"].tap()
      let choice = control(mode, in: app)
      XCTAssertTrue(choice.waitForExistence(timeout: 10))
      choice.tap()
      app.buttons["Close"].tap()
      app.buttons["Back to document"].tap()
      XCTAssertTrue(app.buttons["File actions"].waitForExistence(timeout: 10))
      try checkHeaderAppearance(dark: dark, in: app)
      capture("appearance-\(mode.lowercased())", in: app)
      open(app)
      XCTAssertTrue(app.buttons["File actions"].waitForExistence(timeout: 30))
      try checkHeaderAppearance(dark: dark, in: app)
      capture("appearance-\(mode.lowercased())-relaunch", in: app)
    }
  }

  private func checkHeaderAppearance(dark: Bool, in app: XCUIApplication) throws {
    // Sample the material between Back and the filename. A dark web page and
    // a white native edge can both pass accessibility-tree/layout assertions.
    let bar = app.navigationBars.firstMatch.frame
    let screenshot = XCUIScreen.main.screenshot().image
    let image = try XCTUnwrap(screenshot.cgImage)
    let scale = CGFloat(image.width) / app.windows.firstMatch.frame.width
    let patch = CGRect(x: bar.width * 0.25, y: bar.midY - 3, width: 6, height: 6)
      .applying(CGAffineTransform(scaleX: scale, y: scale))
    let crop = try XCTUnwrap(image.cropping(to: patch))
    var rgba = [UInt8](repeating: 0, count: 4)
    let luminance = try rgba.withUnsafeMutableBytes { bytes -> Double in
      let context = try XCTUnwrap(CGContext(data: bytes.baseAddress, width: 1, height: 1,
        bitsPerComponent: 8, bytesPerRow: 4, space: CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
      context.draw(crop, in: CGRect(x: 0, y: 0, width: 1, height: 1))
      return (Double(bytes[0]) + Double(bytes[1]) + Double(bytes[2])) / (3 * 255)
    }
    if dark { XCTAssertLessThan(luminance, 0.4, "Dark mode must not leave a pale native header.") }
    else { XCTAssertGreaterThan(luminance, 0.6, "Light mode must restore a light native header.") }
  }

  func testCommentAccessibility() throws {
    let app = XCUIApplication(bundleIdentifier: "ing.elaborat.mobile")
    app.terminate()
    app.open(URL(string: "elaborating://s/c5-comments.html")!)
    let openComment = app.buttons["Comment on passage"]
    XCTAssertTrue(openComment.waitForExistence(timeout: 30))
    openComment.tap()
    XCTAssertTrue(app.buttons["Done"].waitForExistence(timeout: 10))
    XCTAssertTrue(app.staticTexts["A café by the sea 🌊"].exists, "The native quote must preserve the fixture's Unicode text.")
    let composer = app.textViews["comment-composer"]
    XCTAssertTrue(composer.waitForExistence(timeout: 10))
    composer.tap()
    composer.typeText("Review this passage.")
    XCTAssertEqual(composer.value as? String, "Review this passage.")
    checkVisibleBounds(app.buttons["Done"], in: app)
    checkVisibleBounds(app.buttons["Post comment"], in: app)
    checkVisibleBounds(composer, in: app)
    XCTAssertLessThanOrEqual(app.buttons["Done"].frame.maxY, composer.frame.minY)
    capture("comment-accessibility", in: app)
    try audit(app)
    for (orientation, suffix) in [(UIDeviceOrientation.landscapeLeft, "left"), (.landscapeRight, "right")] {
      orient(orientation, in: app)
      composer.tap()
      XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
      checkVisibleBounds(app.buttons["Done"], in: app)
      checkVisibleBounds(app.buttons["Post comment"], in: app)
      checkVisibleBounds(composer, in: app)
      XCTAssertEqual(composer.value as? String, "Review this passage.")
      capture("comment-keyboard-landscape-\(suffix)", in: app)
    }
    orient(.portrait, in: app)
    app.buttons["Done"].tap()
    openComment.tap()
    XCTAssertEqual(composer.value as? String, "Review this passage.")
  }
}
