import XCTest

/// What a person does with Journey on an iPhone, by touch.
final class JourneyTests: AppTests {
    private var editor: XCUIElement { app.webViews.textViews["Markdown editor"] }
    private var photoMenu: XCUIElement { app.buttons["Photo Library"] }

    override var ready: XCUIElement { named("Add") }

    func testKeepsAnEntryWithNoNetwork() {
        picture("empty")
        openNewEntry()
        write("Written on a phone, with no connection.", in: editor)
        XCTAssertFalse(app.toolbars.firstMatch.exists, "a bar above the keyboard")
        picture("writing")
        tap("Save journal entry")
        XCTAssertTrue(editor.waitForNonExistence(timeout: patience), "the entry closes")
        picture("timeline")

        XCUIDevice.shared.press(.home)
        XCTAssertTrue(app.wait(for: .runningBackground, timeout: patience))
        picture("home")
        startAgain()
        openLatestEntry()
        XCTAssertEqual(text, "Written on a phone, with no connection.")
        picture("entry")
    }

    func testSlidesToAPhoto() {
        // Where Photo is, which shows once the menu is open.
        openAddMenu()
        picture("menu")
        let photo = center(of: named("Photo"))
        tap("Close")
        XCTAssertTrue(named("Photo").waitForNonExistence(timeout: patience))

        // Longer than a tap may take, and further than a tap may move.
        center(of: named("Add")).press(
            forDuration: 1.2, thenDragTo: photo, withVelocity: .slow, thenHoldForDuration: 0.5)
        XCTAssertTrue(photoMenu.waitForExistence(timeout: patience), "the photo menu")
        picture("photo-menu")
        photoMenu.tap()
        addAPhoto("A view")
        picture("photo")
        startAgain()
        expectPhoto("A view")

        // Inside an entry its own button does it, with a tap.
        openNewEntry()
        tap("Add a photo")
        XCTAssertTrue(photoMenu.waitForExistence(timeout: patience), "the photo menu")
    }

    // TEMP: how often the slide works.
    func testSlidesAgainAndAgain() {
        continueAfterFailure = true
        openAddMenu()
        let photo = center(of: named("Photo"))
        let add = center(of: named("Close"))
        tap("Close")
        for round in 1...36 {
            // As the failing runs did: open it, close it, and press right after.
            add.tap()
            _ = named("Photo").waitForExistence(timeout: 5)
            add.tap()
            if round % 2 == 0 { _ = named("Photo").waitForNonExistence(timeout: 5) }
            add.press(
                forDuration: round % 2 == 0 ? 1.2 : 0.6, thenDragTo: photo,
                withVelocity: round % 3 == 0 ? .fast : .slow,
                thenHoldForDuration: round % 4 == 0 ? 0 : 0.5)
            let shown = photoMenu.waitForExistence(timeout: 6)
            if !shown {
                picture("slide-\(round)")
                let log = app.webViews.descendants(matching: .any)
                    .matching(NSPredicate(format: "label BEGINSWITH 'LOG'")).firstMatch
                XCTFail("round \(round): \(log.exists ? log.label : "no log")")
            }
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)).tap()
            if named("Close").exists { tap("Close") }
        }
    }

    func testNotesTheCity() {
        openNewEntry()
        let allow = springboard.alerts.buttons["Allow While Using App"]
        XCTAssertTrue(allow.waitForExistence(timeout: 60), "the system's question")
        picture("location")
        allow.tap()
        let city = app.webViews.descendants(matching: .any)
            .matching(NSPredicate(format: "label BEGINSWITH 'Place: Toronto'")).firstMatch
        XCTAssertTrue(city.waitForExistence(timeout: 60), "the city")
        write("In the city.", in: editor)
        picture("city")
        tap("Save journal entry")

        // Once is enough, also after a new start.
        startAgain()
        openNewEntry()
        XCTAssertTrue(city.waitForExistence(timeout: 60), "the city")
        XCTAssertFalse(springboard.alerts.firstMatch.exists, "asked again")
    }

    func testOpensInTheDark() {
        openMenu()
        picture("app-menu")
        tap("Dark mode")
        openNewEntry()
        write("The theme reaches the clock and the keyboard.", in: editor)
        picture("dark-writing")
        tap("Save journal entry")
        XCTAssertTrue(editor.waitForNonExistence(timeout: patience), "the entry closes")
        startAgain()
        picture("dark")
        tap("Open pages")
        picture("dark-pages")
    }

    func testSignsInWithAnEmailedCode() {
        openLogin()
        picture("login")
        signInWithAnEmailedCode()
        openLatestEntry()
        XCTAssertEqual(text, "From another device")
        tap("Close journal entry")
        openNewEntry()
        write("From a phone", in: editor)
        tap("Save journal entry")
        XCTAssertTrue(editor.waitForNonExistence(timeout: patience), "the entry closes")
        openAddMenu()
        tap("Photo")
        XCTAssertTrue(photoMenu.waitForExistence(timeout: patience), "the photo menu")
        photoMenu.tap()
        addAPhoto("A view")
        picture("signed-in")
        Thread.sleep(forTimeInterval: 8)

        // The keychain has the sign-in, so the next start is signed in too.
        startAgain()
        expectPhoto("A view")
        openMenu()
        XCTAssertTrue(named("Log out").waitForExistence(timeout: patience))
    }

    func testSignsInWithAProvider() {
        openLogin()
        signInWithAProvider()
        openLatestEntry()
        XCTAssertEqual(text, "From the account")
    }

    private var text: String? {
        (editor.value as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// The button is there a moment before the app is, and a tap in that moment does nothing.
    private func openAddMenu() {
        for _ in 1...3 where !named("Entry").exists {
            tap("Add")
            _ = named("Entry").waitForExistence(timeout: 5)
        }
        XCTAssertTrue(named("Entry").exists, "the Add menu")
    }

    private func openNewEntry() {
        openAddMenu()
        tap("Entry")
        XCTAssertTrue(editor.waitForExistence(timeout: patience), "a new entry")
    }

    private func openLatestEntry() {
        let entry = app.webViews.descendants(matching: .any)
            .matching(NSPredicate(format: "label BEGINSWITH 'Open journal entry'")).firstMatch
        XCTAssertTrue(entry.waitForExistence(timeout: 60), "an entry on the timeline")
        entry.tap()
        XCTAssertTrue(editor.waitForExistence(timeout: patience), "the entry")
    }

    private func openMenu() {
        tap("Open app menu")
    }

    private func openLogin() {
        openMenu()
        tap("Login")
        XCTAssertTrue(named("Google").waitForExistence(timeout: patience))
    }

    /// Takes the first photo of the library that is open, and saves it with a caption.
    private func addAPhoto(_ caption: String) {
        let first = app.images.matching(NSPredicate(format: "label BEGINSWITH 'Photo'")).firstMatch
        XCTAssertTrue(first.waitForExistence(timeout: 60), "the photo library")
        // By its place, because the library is another process's. It slides in, so the first tap can
        // miss, and it then shows the photo to confirm.
        let confirm = app.buttons["Done"]
        for _ in 1...3 where !confirm.exists {
            center(of: first).tap()
            _ = confirm.waitForExistence(timeout: 10)
        }
        XCTAssertTrue(confirm.exists, "the photo to confirm")
        confirm.tap()
        let field = app.webViews.textFields["Caption"]
        XCTAssertTrue(field.waitForExistence(timeout: 60), "the new photo")
        field.tap()
        app.typeText(caption)
        picture("new-photo")
        tap("Save")
        XCTAssertTrue(field.waitForNonExistence(timeout: patience), "the photo is saved")
    }

    /// On the page that shows every photo.
    private func expectPhoto(_ caption: String) {
        tap("Open pages")
        tap("Photos")
        let photo = app.webViews.descendants(matching: .any)
            .matching(NSPredicate(format: "label BEGINSWITH %@", "Open the entry with \(caption)"))
        XCTAssertTrue(photo.firstMatch.waitForExistence(timeout: patience), "the photo")
        picture("photos")
    }

    /// A place on the screen, which stays when what is there goes.
    private func center(of element: XCUIElement) -> XCUICoordinate {
        let frame = element.frame
        return app.coordinate(withNormalizedOffset: .zero)
            .withOffset(CGVector(dx: frame.midX - app.frame.minX, dy: frame.midY - app.frame.minY))
    }
}
