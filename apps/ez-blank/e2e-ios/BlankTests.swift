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
        guard let run = testRun, run.totalFailureCount > 0 else { return }
        picture("failed")
        add(XCTAttachment(string: app.debugDescription))
    }

    func testKeepsWhatWasTypedLast() {
        XCTAssertTrue(button("Open pages").waitForExistence(timeout: patience))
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
        XCTAssertLessThan(button("Google").frame.maxX, app.frame.maxX, "the page keeps its size")
        tap("Send Email")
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
        tap("Google")
        // iOS asks whether this app may sign in with that site.
        let allow = springboard.alerts.buttons["Continue"]
        XCTAssertTrue(allow.waitForExistence(timeout: patience), "the system's question")
        picture("provider")
        allow.tap()
        expectText("From the account")
    }

    func testOpensALinkInSafari() {
        write("[A site](https://example.com)")
        tap("Rendered view")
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
        tap("Export PDF")
        tap("Save as PDF")
        let sheet = app.otherElements["ActivityListView"]
        XCTAssertTrue(sheet.waitForExistence(timeout: 60), "the share sheet")
        // It opens out of a corner, and a file that is cut off there is no use.
        let whole = NSPredicate { [app] _, _ in sheet.frame.width > app.frame.width * 0.9 }
        let opened = XCTNSPredicateExpectation(predicate: whole, object: nil)
        picture("share-start")
        let result = XCTWaiter.wait(for: [opened], timeout: 60)
        picture("share")
        XCTAssertEqual(result, .completed, "the whole sheet: \(sheet.frame)")
    }

    func testOpensInTheDark() {
        write("# Dark\n\nThe theme holds from the first paint.")
        openSettings()
        tap("Dark mode")
        // The menu stays open, over the text.
        openSettings()
        write(" It reaches the clock and the keyboard.")
        picture("dark-writing")
        tap("Open pages")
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

    private func tap(_ name: String) {
        XCTAssertTrue(button(name).waitForExistence(timeout: patience), name)
        button(name).tap()
    }

    private func write(_ text: String) {
        // At the end of the last line, so the caret goes after what is there.
        if !app.keyboards.firstMatch.exists {
            editor.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.95)).tap()
        }
        // The first one on a new simulated iPhone takes a while.
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 90), "a keyboard")
        app.typeText(text)
        // The keys can be ahead of the page.
        let last = text.components(separatedBy: "\n").last ?? text
        wait("the editor to hold \(last)") { ($0 ?? "").contains(last) }
    }

    private func openSettings() {
        tap("Open editor settings")
    }

    private func openLogin() {
        openSettings()
        tap("Login")
        XCTAssertTrue(button("Google").waitForExistence(timeout: patience))
    }

    private func expectText(_ text: String) {
        wait("the editor to hold only \(text)") {
            $0?.trimmingCharacters(in: .whitespacesAndNewlines) == text
        }
    }

    private func wait(_ what: String, until holds: @escaping (String?) -> Bool) {
        let done = NSPredicate { [editor] _, _ in editor.exists && holds(editor.value as? String) }
        let waiting = XCTNSPredicateExpectation(predicate: done, object: nil)
        XCTAssertEqual(
            XCTWaiter.wait(for: [waiting], timeout: 60), .completed,
            "waited for \(what), and it holds \(String(describing: editor.value))")
    }

    private func picture(_ name: String) {
        // Whatever was moving has come to rest.
        Thread.sleep(forTimeInterval: 2)
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
