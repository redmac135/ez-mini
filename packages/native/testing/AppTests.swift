import XCTest

/// What the iPhone tests of every app share. Each app's own class is beside its spec, which runs one
/// of its tests at a time, on a newly installed app, and plays the API.
class AppTests: XCTestCase {
    let app = XCUIApplication(bundleIdentifier: ProcessInfo.processInfo.environment["APP_ID"]!)
    let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    let patience: TimeInterval = 20

    /// What is on the screen once the app has started.
    var ready: XCUIElement { fatalError("Say what shows first.") }

    override func setUp() {
        continueAfterFailure = false
        app.launchEnvironment["EZ_API_URL"] =
            ProcessInfo.processInfo.environment["EZ_API_URL"] ?? "http://127.0.0.1:9/v1"
        app.launch()
        XCTAssertTrue(ready.waitForExistence(timeout: 60), "the first screen")
    }

    override func tearDown() {
        guard let run = testRun, run.totalFailureCount > 0 else { return }
        picture("failed")
        add(XCTAttachment(string: app.debugDescription))
    }

    /// iOS may stop an app that is out of sight at once, which is another state.
    func goHome() {
        XCUIDevice.shared.press(.home)
        let away = NSPredicate { [app] _, _ in
            app.state == .runningBackground || app.state == .runningBackgroundSuspended
        }
        let waiting = XCTNSPredicateExpectation(predicate: away, object: nil)
        // The first time on a new simulated iPhone, as with the keyboard, this takes a while.
        XCTAssertEqual(
            XCTWaiter.wait(for: [waiting], timeout: 90), .completed,
            "out of sight, and it is in state \(app.state.rawValue)")
    }

    /// Ends the app, as iOS does to one it needs the memory of, and starts it again.
    func startAgain() {
        app.terminate()
        app.launch()
        XCTAssertTrue(ready.waitForExistence(timeout: patience), "the first screen")
    }

    /// By name alone: iOS takes a button that opens a menu or a dialog for another kind of control.
    func named(_ name: String) -> XCUIElement {
        app.webViews.descendants(matching: .any)
            .matching(NSPredicate(format: "label == %@", name)).firstMatch
    }

    func tap(_ name: String) {
        XCTAssertTrue(named(name).waitForExistence(timeout: patience), name)
        named(name).tap()
    }

    /// The buttons are there a moment before the app is, and a tap in that moment does nothing.
    func open(_ button: String, toShow choice: String) {
        for _ in 1...3 where !named(choice).exists {
            tap(button)
            _ = named(choice).waitForExistence(timeout: 5)
        }
        XCTAssertTrue(named(choice).exists, "\(choice), after \(button)")
    }

    func write(_ text: String, in editor: XCUIElement) {
        // At the end of the last line, so the caret goes after what is there.
        if !app.keyboards.firstMatch.exists {
            editor.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.95)).tap()
        }
        // The first one on a new simulated iPhone takes a while.
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 90), "a keyboard")
        app.typeText(text)
        // The keys can be ahead of the page.
        let last = text.components(separatedBy: "\n").last ?? text
        wait("the editor to hold \(last)", in: editor) { ($0 ?? "").contains(last) }
    }

    func wait(
        _ what: String, in editor: XCUIElement, until holds: @escaping (String?) -> Bool
    ) {
        let done = NSPredicate { _, _ in editor.exists && holds(editor.value as? String) }
        let waiting = XCTNSPredicateExpectation(predicate: done, object: nil)
        XCTAssertEqual(
            XCTWaiter.wait(for: [waiting], timeout: 60), .completed,
            "waited for \(what), and it holds \(String(describing: editor.value))")
    }

    /// Signs in from the open Login dialog with the emailed code.
    func signInWithAnEmailedCode() {
        let email = app.webViews.textFields["you@example.com"]
        email.tap()
        email.typeText("a@example.test")
        XCTAssertLessThan(named("Google").frame.maxX, app.frame.maxX, "the page keeps its size")
        tap("Send Email")
        let code = named("8-digit verification code")
        XCTAssertTrue(code.waitForExistence(timeout: patience))
        // What is typed while the email's letters give way to the number keys goes nowhere, and that
        // can go on a moment after they show.
        for _ in 1...3 where code.exists {
            code.tap()
            XCTAssertTrue(app.keyboards.keys["1"].waitForExistence(timeout: patience), "number keys")
            app.typeText("12345678")
            _ = code.waitForNonExistence(timeout: patience)
        }
        XCTAssertFalse(code.exists, "the code is taken")
    }

    /// Signs in from the open Login dialog with a provider, which answers by itself.
    func signInWithAProvider() {
        tap("Google")
        // iOS asks whether this app may sign in with that site.
        let allow = springboard.alerts.buttons["Continue"]
        XCTAssertTrue(allow.waitForExistence(timeout: patience), "the system's question")
        picture("provider")
        allow.tap()
    }

    func picture(_ name: String) {
        // Whatever was moving has come to rest.
        Thread.sleep(forTimeInterval: 2)
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
