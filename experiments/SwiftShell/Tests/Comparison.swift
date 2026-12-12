import XCTest

@MainActor final class Comparison: XCTestCase {
    private let swift = XCUIApplication(bundleIdentifier: "ing.elaborat.SwiftLab")
    private let react = XCUIApplication(bundleIdentifier: "ing.elaborat.mobile")
    private let note = "welcome.mdx"
    private let sketch = "sketch.excalidraw"

    override func setUpWithError() throws {
        continueAfterFailure = false
    }
    private func capture(_ name: String) {
        let item = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        item.name = name
        item.lifetime = .keepAlways
        add(item)
    }
    private func file(_ name: String, _ app: XCUIApplication) -> XCUIElement {
        app.tables["Project files and folders"].cells.containing(.staticText, identifier: name).firstMatch
    }
    private func target(_ label: String, _ app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", label)).firstMatch
    }
    private func enter(_ app: XCUIApplication, _ tag: String) {
        XCUIDevice.shared.orientation = .portrait
        app.launch()
        let start = app === swift ? app.tables.cells.firstMatch : app.buttons["Start writing"]
        XCTAssertTrue(start.waitForExistence(timeout: 25), app.debugDescription)
        capture(tag + "-projects")
        start.tap()
        XCTAssertTrue(file(note, app).waitForExistence(timeout: 15), app.debugDescription)
        capture(tag + "-files")
    }
    private func open(_ filename: String, _ app: XCUIApplication) {
        let row = file(filename, app)
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
        XCTAssertTrue(app.buttons["Full screen"].waitForExistence(timeout: 18), app.debugDescription)
        if filename == sketch { XCTAssertTrue(target("More tools", app).waitForExistence(timeout: 16)) }
    }
    private func choose(_ mode: String, _ app: XCUIApplication) {
        app.buttons["File actions"].tap()
        app.buttons[mode].tap()
        if mode == "Source" { XCTAssertTrue(target("Source text", app).waitForExistence(timeout: 10)) }
        if mode == "Rendered" { XCTAssertTrue(app.buttons["Insert block"].waitForExistence(timeout: 10)) }
    }
    private func drag(_ app: XCUIApplication, end: CGFloat) {
        let window = app.windows.firstMatch
        window.coordinate(withNormalizedOffset: CGVector(dx: 0.001, dy: 0.5)).press(forDuration: 0.01,
            thenDragTo: window.coordinate(withNormalizedOffset: CGVector(dx: end, dy: 0.5)),
            withVelocity: XCUIGestureVelocity(rawValue: 300), thenHoldForDuration: end < 0.3 ? 0.3 : 0)
    }
    private func journey(_ app: XCUIApplication, _ tag: String) {
        enter(app, tag)
        open(note, app)
        choose("Rendered", app)
        capture(tag + "-note")
        drag(app, end: 0.2)
        XCTAssertTrue(app.buttons["File actions"].exists)
        drag(app, end: 0.95)
        XCTAssertTrue(file(note, app).waitForExistence(timeout: 6))
        open(sketch, app)
        capture(tag + "-canvas")
        if app.buttons["Got it"].exists { app.buttons["Got it"].tap() }
        app.buttons["Full screen"].tap()
        XCTAssertTrue(app.buttons["Exit full screen"].waitForExistence(timeout: 6))
        capture(tag + "-canvas-focus")
        app.buttons["Exit full screen"].tap()
        app.buttons["Back"].tap()
        XCTAssertTrue(file(note, app).waitForExistence(timeout: 6))
        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssertTrue(app.navigationBars["Projects"].waitForExistence(timeout: 6))
        app.terminate()
    }
    func testSwiftJourney() { journey(swift, "swift") }
    func testReactJourney() { journey(react, "react") }

    private func launchPerformance(_ app: XCUIApplication) {
        app.terminate()
        let options = XCTMeasureOptions()
        options.iterationCount = 4
        measure(metrics: [XCTApplicationLaunchMetric(waitUntilResponsive: true)], options: options) {
            app.launch()
        }
        app.terminate()
    }
    func testSwiftLaunch() { launchPerformance(swift) }
    func testReactLaunch() { launchPerformance(react) }

    private func roundTrip(_ app: XCUIApplication, _ tag: String) {
        enter(app, tag)
        let options = XCTMeasureOptions()
        options.iterationCount = 4
        var metrics: [XCTMetric] = [XCTClockMetric(), XCTMemoryMetric(application: app), XCTOSSignpostMetric.navigationTransitionMetric]
        if #available(iOS 26, *) { metrics.append(XCTHitchMetric(application: app)) }
        measure(metrics: metrics, options: options) {
            file(note, app).tap()
            let menu = app.buttons["File actions"]
            XCTAssertTrue(menu.waitForExistence(timeout: 10))
            XCTAssertTrue(app.buttons["Full screen"].waitForExistence(timeout: 10))
            app.buttons["Back"].tap()
            XCTAssertTrue(file(note, app).waitForExistence(timeout: 10))
        }
        app.terminate()
    }
    func testSwiftRoundTrip() { roundTrip(swift, "swift") }
    func testReactRoundTrip() { roundTrip(react, "react") }

    private func checkFocus(_ app: XCUIApplication, _ name: String) {
        let full = app.buttons["Full screen"]
        XCTAssertTrue(full.wait(for: \.isHittable, toEqual: true, timeout: 4))
        let original = full.frame
        if app === swift && app.windows.firstMatch.frame.width > 650 {
            // A native hit target can still cover an interactive desktop sidebar.
            XCTAssertFalse(app.webViews.buttons["New file"].exists)
            XCTAssertFalse(app.webViews.buttons["New folder"].exists)
        }
        capture(name)
        full.tap()
        if app.buttons["Got it"].exists { app.buttons["Got it"].tap() }
        let exit = app.buttons["Exit full screen"]
        XCTAssertTrue(exit.waitForExistence(timeout: 5))
        XCTAssertEqual(exit.frame.midX, original.midX, accuracy: 2)
        XCTAssertEqual(exit.frame.midY, original.midY, accuracy: 2)
        for item in ["Back", "Document view", "Drawing view", "Insert block", "File actions", "More tools"] {
            XCTAssertFalse(target(item, app).exists, item)
        }
        capture(name + "-focus")
        exit.tap()
        XCTAssertTrue(app.buttons["File actions"].waitForExistence(timeout: 6))
    }

    private func layout(_ app: XCUIApplication, _ tag: String) {
        enter(app, tag)
        for name in [note, sketch] {
            open(name, app)
            if name == note { choose("Rendered", app) }
            if app.buttons["Got it"].exists { app.buttons["Got it"].tap() }
            for (orientation, suffix) in [(UIDeviceOrientation.portrait, "portrait"),(.landscapeLeft,"landscape"),(.landscapeRight,"right")] {
                XCUIDevice.shared.orientation = orientation
                // A 180 degree turn keeps the same width and height. Wait for
                // UIKit to complete the turn before sampling the hit target.
                _ = app.buttons["Full screen"].waitForExistence(timeout: 5)
                let frame = app.windows.firstMatch.frame
                XCTAssertEqual(frame.width > frame.height, orientation != .portrait)
                checkFocus(app, tag + "-" + name + "-" + suffix)
            }
            XCUIDevice.shared.orientation = .portrait
            app.buttons["Back"].tap()
        }
        app.terminate()
    }
    func testSwiftLayout() { layout(swift, "swift") }
    func testReactLayout() { layout(react, "react") }
    private func documentCrop() throws -> Data {
      let image = try XCTUnwrap(XCUIScreen.main.screenshot().image.cgImage)
      let rect = CGRect(x: image.width / 6, y: image.height / 3, width: image.width * 2 / 3, height: image.height / 4)
      return try XCTUnwrap(UIImage(cgImage: XCTUnwrap(image.cropping(to: rect))).pngData())
    }

    private func scroll(_ app: XCUIApplication, _ tag: String) throws {
      enter(app, tag)
      open(note, app)
      XCTAssertTrue(app.buttons["File actions"].waitForExistence(timeout: 30))
      XCTAssertTrue(app.buttons["Full screen"].waitForExistence(timeout: 15))
      for mode in ["Rendered", "Source"] {
        choose(mode, app)
        if mode == "Rendered" {
          XCTAssertTrue(app.buttons["Insert block"].waitForExistence(timeout: 10))
        } else {
          XCTAssertTrue(target("Source text", app).waitForExistence(timeout: 10))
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
            capture(tag + "-scrolled-\(mode)")
          }
          XCTAssertEqual(view.frame, originalView)
          if rendered { XCTAssertEqual(insert.frame, originalInsert) }
          XCTAssertFalse(app.keyboards.firstMatch.exists, "A scroll must not focus the \(mode) editor.")
          XCTAssertEqual(focus.frame.midX, original.midX, accuracy: 1)
          XCTAssertEqual(focus.frame.midY, original.midY, accuracy: 1)
        }
        capture(tag + "-scroll-\(mode)-controls-fixed")
      }
      app.terminate()
    }
    func testSwiftScroll() throws { try scroll(swift, "swift") }
    func testReactScroll() throws { try scroll(react, "react") }

    private func editAndRelaunch(_ app: XCUIApplication, _ tag: String) {
        enter(app, tag)
        open(note, app)
        choose("Source", app)
        let window = app.windows.firstMatch
        let marker = "spruce" + UUID().uuidString.prefix(6).lowercased()
        window.coordinate(withNormalizedOffset: CGVector(dx: 0.45, dy: 0.22)).tap()
        if app.buttons["Continue"].exists { app.buttons["Continue"].tap() }
        app.typeText(marker + " ")
        let dismiss = app.buttons["Hide keyboard"]
        if dismiss.exists { dismiss.tap() }
        let save = app.buttons["Save"]
        XCTAssertTrue(save.waitForExistence(timeout: 6))
        drag(app, end: 0.95)
        XCTAssertTrue(save.exists)
        capture(tag + "-draft")
        save.tap()
        XCTAssertTrue(save.waitForNonExistence(timeout: 8))
        choose("Rendered", app)
        drag(app, end: 0.95)
        XCTAssertTrue(file(note, app).waitForExistence(timeout: 6))
        app.terminate()
        enter(app, tag)
        open(note, app)
        choose("Source", app)
        let saved = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS[c] %@ OR value CONTAINS[c] %@", marker, marker)).firstMatch
        XCTAssertTrue(saved.waitForExistence(timeout: 10), app.debugDescription)
        choose("Rendered", app)
        app.terminate()
    }
    func testSwiftEdit() { editAndRelaunch(swift, "swift") }
    func testReactEdit() { editAndRelaunch(react, "react") }

    // Launch signposts can be absent for a separately installed comparison
    // target. Also record a user-visible milestone using the identical runner.
    func testProjectReady() {
        XCUIDevice.shared.orientation = .portrait
        for pair in [[swift, react], [react, swift], [swift, react]] {
            for app in pair {
                app.terminate()
                let isSwift = app === swift
                let start = ProcessInfo.processInfo.systemUptime
                app.launch()
                let entry = isSwift ? app.tables.cells.firstMatch : app.buttons["Start writing"]
                XCTAssertTrue(entry.waitForExistence(timeout: 25))
                let projects = ProcessInfo.processInfo.systemUptime
                entry.tap()
                let row = file(note, app)
                XCTAssertTrue(row.waitForExistence(timeout: 15))
                XCTAssertTrue(row.isHittable)
                let ready = ProcessInfo.processInfo.systemUptime
                print("SWIFT_LAB \(isSwift ? "Swift" : "React") \(projects - start) \(ready - start)")
                app.terminate()
            }
        }
    }

    func testSwiftSearch() {
        enter(swift, "swift")
        let search = swift.buttons["Search"].firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap()
        let field = swift.searchFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.typeText("wel")
        XCTAssertTrue(file(sketch, swift).waitForNonExistence(timeout: 5))
        XCTAssertTrue(file(note, swift).isHittable)
        capture("swift-search")
        open(note, swift)
        drag(swift, end: 0.95)
        XCTAssertTrue(file(note, swift).waitForExistence(timeout: 6))
        XCTAssertFalse(file(sketch, swift).exists)
        XCTAssertEqual(field.value as? String, "wel")
        capture("swift-search-return")
        swift.terminate()
    }
}
