import XCTest

/// What a person does with Blank on an iPhone, by touch. app.spec.ts runs one of these at a time,
/// on a newly installed app, and plays the API.
final class BlankTests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "ca.ethanzhao.blank")
    private let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    private let patience: TimeInterval = 20

    private var editor: XCUIElement { app.webViews.textViews["Markdown editor"] }

    override func setUp() {
        continueAfterFailure = false
        app.launchEnvironment["BLANK_API_URL"] =
            ProcessInfo.processInfo.environment["BLANK_API_URL"] ?? "http://127.0.0.1:9/v1"
        app.launch()
        XCTAssertTrue(editor.waitForExistence(timeout: 60), "the editor")
    }

    override func tearDown() {
        guard let run = testRun, !run.hasSucceeded else { return }
        picture("failed")
        add(XCTAttachment(string: app.debugDescription))
    }

    func testKeepsWhatWasTypedLast() {
        picture("empty")
        write("Written on a phone, with no connection.")
        XCTAssertFalse(app.toolbars.firstMatch.exists, "a bar above the keyboard")
        picture("writing")

        // Straight to the Home Screen, and then ended, as iOS does to an app it needs the memory of.
        XCUIDevice.shared.press(.home)
        XCTAssertTrue(app.wait(for: .runningBackground, timeout: patience))
        picture("home")
        app.terminate()
        app.launch()
        expectText("Written on a phone, with no connection.")

        // A page that can go on, and not only the picture of it.
        write(" And after.")
        expectText("Written on a phone, with no connection. And after.")
    }

    func testPutsTheKeyboardAway() {
        write((1...40).map { "Line \($0)" }.joined(separator: "\n"))
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(keyboard.exists)
        let screen = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3))
        screen.press(
            forDuration: 0.05,
            thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.98)))
        XCTAssertTrue(keyboard.waitForNonExistence(timeout: patience), "the keyboard is away")
        picture("reading")
    }

    func testSignsInWithAnEmailedCode() {
        openLogin()
        picture("login")
        let email = app.webViews.textFields["you@example.com"]
        email.tap()
        email.typeText("a@example.test")
        button("Send Email").tap()
        let code = app.webViews.descendants(matching: .any)["8-digit verification code"]
        XCTAssertTrue(code.waitForExistence(timeout: patience))
        code.tap()
        app.typeText("12345678")
        expectText("From another device")
        write(", and from a phone")
        expectText("From another device, and from a phone")
        Thread.sleep(forTimeInterval: 3)

        // The keychain has the sign-in, so the next start is signed in too.
        app.terminate()
        app.launch()
        expectText("From another device, and from a phone")
        openSettings()
        XCTAssertTrue(button("Logout").waitForExistence(timeout: patience))
    }

    func testSignsInWithAProvider() {
        openLogin()
        button("Google").tap()
        // iOS asks whether this app may sign in with that site.
        let allow = springboard.alerts.buttons["Continue"]
        XCTAssertTrue(allow.waitForExistence(timeout: patience), "the system's question")
        picture("provider")
        allow.tap()
        expectText("From the account")
    }

    func testOpensALinkInSafari() {
        write("[A site](https://example.com)")
        button("Rendered view").tap()
        let link = app.webViews.links["A site"]
        XCTAssertTrue(link.waitForExistence(timeout: patience))
        link.tap()
        let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
        XCTAssertTrue(safari.wait(for: .runningForeground, timeout: patience))
        app.activate()
        XCTAssertTrue(link.waitForExistence(timeout: patience), "Blank stays on its page")
    }

    func testSharesAnExportedPage() {
        write("# A page to send\n\nAs a PDF.")
        button("Export PDF").tap()
        button("Save as PDF").tap()
        let sheet = app.otherElements["ActivityListView"]
        XCTAssertTrue(sheet.waitForExistence(timeout: 60), "the share sheet")
        picture("share")
    }

    func testOpensInTheDark() {
        write("# Dark\n\nThe theme holds from the first paint.")
        openSettings()
        button("Dark mode").tap()
        button("Open pages").tap()
        XCTAssertTrue(button("New page").waitForExistence(timeout: patience))
        picture("pages")
        app.terminate()
        app.launch()
        XCTAssertTrue(editor.waitForExistence(timeout: patience))
        picture("dark")
    }

    /// By name alone: iOS takes a button that opens a menu or a dialog for another kind of control.
    private func button(_ name: String) -> XCUIElement {
        app.webViews.descendants(matching: .any)
            .matching(NSPredicate(format: "label == %@", name)).firstMatch
    }

    private func write(_ text: String) {
        if !app.keyboards.firstMatch.exists { editor.tap() }
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: patience), "a keyboard")
        // A new iPhone first explains its keyboard.
        let tip = app.buttons["Continue"]
        if tip.exists { tip.tap() }
        app.typeText(text)
    }

    private func openSettings() {
        button("Open editor settings").tap()
    }

    private func openLogin() {
        openSettings()
        button("Login").tap()
        XCTAssertTrue(button("Google").waitForExistence(timeout: patience))
    }

    private func expectText(_ text: String) {
        let shown = NSPredicate { [editor] _, _ in
            editor.exists && (editor.value as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) == text
        }
        let wait = XCTNSPredicateExpectation(predicate: shown, object: nil)
        XCTAssertEqual(
            XCTWaiter.wait(for: [wait], timeout: patience), .completed,
            "expected \(text), and the editor holds \(String(describing: editor.value))")
    }

    private func picture(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
