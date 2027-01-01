import XCTest

/// What a person does with Blank on an iPhone, by touch.
final class BlankTests: AppTests {
    private var editor: XCUIElement { app.webViews.textViews["Markdown editor"] }

    override var ready: XCUIElement { editor }

    func testKeepsWhatWasTypedLast() {
        XCTAssertTrue(named("Open pages").waitForExistence(timeout: patience))
        picture("empty")
        write("Written on a phone, with no connection.")
        XCTAssertFalse(app.toolbars.firstMatch.exists, "a bar above the keyboard")
        picture("writing")

        // Straight to the Home Screen, and then ended, as iOS does to an app it needs the memory of.
        XCUIDevice.shared.press(.home)
        XCTAssertTrue(app.wait(for: .runningBackground, timeout: patience))
        picture("home")
        startAgain()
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
        signInWithAnEmailedCode()
        expectText("From another device")
        write(", and from a phone")
        expectText("From another device, and from a phone")
        Thread.sleep(forTimeInterval: 3)

        // The keychain has the sign-in, so the next start is signed in too.
        startAgain()
        expectText("From another device, and from a phone")
        openSettings()
        XCTAssertTrue(named("Logout").waitForExistence(timeout: patience))
    }

    func testSignsInWithAProvider() {
        openLogin()
        signInWithAProvider()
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
        picture("share")
        XCTAssertGreaterThan(sheet.frame.width, app.frame.width * 0.9, "the whole sheet")

        // Put away, it leaves the page as it was.
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)).tap()
        XCTAssertTrue(sheet.waitForNonExistence(timeout: patience), "the sheet is away")
        write(" Then on with it.")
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
        XCTAssertTrue(named("New page").waitForExistence(timeout: patience))
        picture("pages")
        startAgain()
        picture("dark")
    }

    private func write(_ text: String) {
        write(text, in: editor)
    }

    private func openSettings() {
        tap("Open editor settings")
    }

    private func openLogin() {
        openSettings()
        tap("Login")
        XCTAssertTrue(named("Google").waitForExistence(timeout: patience))
    }

    private func expectText(_ text: String) {
        wait("the editor to hold only \(text)", in: editor) {
            $0?.trimmingCharacters(in: .whitespacesAndNewlines) == text
        }
    }
}
