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
      for hidden in ["Back", "File actions", "More tools", "Fit drawing", "Hide keyboard"] {
        XCTAssertFalse(control(hidden, in: app).exists, "\(hidden) must leave the accessibility tree in Focus.")
      }
      capture("\(name)-\(suffix)-focus", in: app)
      exit.tap()
      XCTAssertTrue(control("File actions", in: app).waitForExistence(timeout: 10))
    }
    XCUIDevice.shared.orientation = .portrait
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
    XCTAssertTrue(app.buttons["Fit drawing"].waitForExistence(timeout: 45))
    if app.buttons["Got it"].exists { app.buttons["Got it"].tap() }
    checkFocus(app, name: "canvas")
    XCTAssertTrue(app.buttons["Fit drawing"].exists)
  }
  func testCancelledCompletedAndGuardedBack() {
    continueAfterFailure = false
    let app = XCUIApplication(bundleIdentifier: "ing.elaborat.mobile")
    open(app)
    XCTAssertTrue(app.buttons["File actions"].waitForExistence(timeout: 30))
    XCTAssertFalse(app.buttons["Save"].exists, "Start with a clean disposable guest note.")
    drag(app, end: 0.2, hold: 0.3)
    XCTAssertTrue(app.buttons["File actions"].exists)
    XCTAssertFalse(app.buttons["Start writing"].exists)
    drag(app, end: 0.95)
    XCTAssertTrue(app.buttons["Start writing"].waitForExistence(timeout: 10))
    app.buttons["Start writing"].tap()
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
    XCTAssertFalse(app.buttons["Start writing"].exists)
    app.buttons["Save"].tap()
    XCTAssertTrue(app.buttons["Save"].waitForNonExistence(timeout: 10))
    choose("Rendered", in: app)
    // Source/Rendered are local state. One native pop still returns to Home.
    drag(app, end: 0.95)
    XCTAssertTrue(app.buttons["Start writing"].waitForExistence(timeout: 10))
    app.buttons["Start writing"].tap()
    XCTAssertTrue(app.buttons["File actions"].waitForExistence(timeout: 10))
  }

  func testSearchReturnsToQuery() {
    continueAfterFailure = false
    let app = XCUIApplication(bundleIdentifier: "ing.elaborat.mobile")
    open(app)
    XCTAssertTrue(app.buttons["File actions"].waitForExistence(timeout: 30))
    XCTAssertTrue(app.buttons["Back"].waitForExistence(timeout: 10))
    app.buttons["Back"].tap()
    XCTAssertTrue(app.buttons["Start writing"].waitForExistence(timeout: 10))
    app.buttons["Search projects and documents"].tap()
    let query = app.searchFields["Search projects and documents"]
    XCTAssertTrue(query.waitForExistence(timeout: 10))
    query.tap()
    XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10))
    query.typeText("welcome")
    XCTAssertEqual(query.value as? String, "welcome")
    let result = app.links.matching(NSPredicate(format: "label BEGINSWITH %@", "welcome.mdx")).firstMatch
    XCTAssertTrue(result.waitForExistence(timeout: 10))
    result.tap()
    XCTAssertTrue(app.buttons["File actions"].waitForExistence(timeout: 15))
    drag(app, end: 0.2, hold: 0.3)
    XCTAssertTrue(app.buttons["File actions"].exists)
    drag(app, end: 0.95)
    XCTAssertTrue(query.waitForExistence(timeout: 10))
    XCTAssertEqual(query.value as? String, "welcome")
    XCTAssertTrue(result.waitForExistence(timeout: 10))
    app.buttons["Back"].tap()
    XCTAssertTrue(app.buttons["Start writing"].waitForExistence(timeout: 10))
    app.buttons["Start writing"].tap()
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
