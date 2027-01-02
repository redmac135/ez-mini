import XCTest

/// What a person does with Connect on an iPhone, by touch.
final class ConnectTests: AppTests {
    override var ready: XCUIElement { named("Add") }

    func testKeepsAPersonWithNoNetwork() {
        picture("empty")
        addPerson("Maya", city: "Lisb", picked: "Lisbon, Portugal")
        picture("person")

        XCUIDevice.shared.press(.home)
        XCTAssertTrue(app.wait(for: .runningBackground, timeout: patience))
        picture("home")
        startAgain()
        XCTAssertTrue(person("Maya").waitForExistence(timeout: 60), "the person")
        picture("people")
    }

    func testSortsByDistance() {
        addPerson("Maya", city: "Lisb", picked: "Lisbon, Portugal")
        tap("Back to contacts")
        open("Sort contacts", toShow: "Distance from you")
        picture("sort")
        tap("Distance from you")
        let allow = springboard.alerts.buttons["Allow While Using App"]
        XCTAssertTrue(allow.waitForExistence(timeout: 60), "the system's question")
        picture("location")
        allow.tap()
        let from = app.webViews.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS 'Distance from Toronto'")).firstMatch
        XCTAssertTrue(from.waitForExistence(timeout: 60), "the city")
        picture("distance")

        // Asked again in the app, iOS has the answer already.
        tap("change")
        tap("Use my location")
        Thread.sleep(forTimeInterval: 3)
        XCTAssertFalse(springboard.alerts.firstMatch.exists, "asked again")

        tap("Open views")
        let map = app.webViews.descendants(matching: .any)
            .matching(NSPredicate(format: "label BEGINSWITH 'Map'")).firstMatch
        XCTAssertTrue(map.waitForExistence(timeout: patience), "the map in the views")
        picture("views")
        map.tap()
        picture("map")
    }

    func testOpensInTheDark() {
        addPerson("Maya")
        tap("Back to contacts")
        open("Open app menu", toShow: "Dark mode")
        picture("app-menu")
        tap("Dark mode")
        XCTAssertTrue(named("Light mode").waitForExistence(timeout: patience), "the dark theme")
        startAgain()
        XCTAssertTrue(person("Maya").waitForExistence(timeout: 60), "the person")
        picture("dark")
        person("Maya").tap()
        XCTAssertTrue(named("Back to contacts").waitForExistence(timeout: patience))
        picture("dark-person")
    }

    func testSignsInWithAnEmailedCode() {
        openLogin()
        picture("login")
        signInWithAnEmailedCode()
        XCTAssertTrue(person("Person10").waitForExistence(timeout: 60), "someone of the account")
        staysWhileScrolling("Open app menu", "scrolled")

        person("Person10").tap()
        tap("Contact menu")
        tap("Edit contact")
        staysWhileScrolling("Close without saving", "scrolled-form")
        tap("Close without saving")
        tap("Check in")
        tap("Save check-in")
        XCTAssertTrue(named("Save check-in").waitForNonExistence(timeout: patience), "it is saved")
        picture("checked-in")
        Thread.sleep(forTimeInterval: 8)

        // The keychain has the sign-in, so the next start is signed in too.
        startAgain()
        XCTAssertTrue(person("Person10").waitForExistence(timeout: 60), "someone of the account")
        open("Open app menu", toShow: "Log out")
    }

    func testSignsInWithAProvider() {
        openLogin()
        signInWithAProvider()
        XCTAssertTrue(person("Maya").waitForExistence(timeout: 60), "someone of the account")
        person("Maya").tap()
        XCTAssertTrue(named("Message on iMessage").waitForExistence(timeout: patience))
        picture("channels")
        tap("Message on iMessage")
        expectApp("com.apple.MobileSMS", "Messages")
        channel("example.com").tap()
        expectApp("com.apple.mobilesafari", "Safari")
    }

    /// Another app came to the front; then back to Connect, which stayed where it was.
    private func expectApp(_ id: String, _ name: String) {
        let other = XCUIApplication(bundleIdentifier: id)
        XCTAssertTrue(other.wait(for: .runningForeground, timeout: patience), name)
        picture(name)
        app.activate()
        XCTAssertTrue(named("Back to contacts").waitForExistence(timeout: patience), "the same page")
    }

    /// What is under the bar passes it, and the bar keeps it off the clock.
    private func staysWhileScrolling(_ button: String, _ name: String) {
        let place = named(button).frame
        XCTAssertGreaterThan(place.minY, 54, "below the clock")
        app.swipeUp()
        app.swipeUp()
        picture(name)
        XCTAssertEqual(named(button).frame.minY, place.minY, accuracy: 1, "the bar stays")
    }

    /// A row of the list, which also holds initials, a city and when they are due.
    private func person(_ name: String) -> XCUIElement {
        app.webViews.buttons.matching(NSPredicate(format: "label CONTAINS %@", name)).firstMatch
    }

    private func channel(_ value: String) -> XCUIElement {
        app.webViews.buttons.matching(NSPredicate(format: "label CONTAINS %@", value)).firstMatch
    }

    /// Not its caption, which reads the same, in capitals.
    private func field(_ name: String) -> XCUIElement {
        app.webViews.descendants(matching: .any).matching(
            NSPredicate(
                format: "label ==[c] %@ AND elementType != %lu", name,
                XCUIElement.ElementType.staticText.rawValue)
        ).firstMatch
    }

    private func openLogin() {
        open("Open app menu", toShow: "Login")
        tap("Login")
        XCTAssertTrue(named("Google").waitForExistence(timeout: patience))
    }

    private func addPerson(_ name: String, city: String? = nil, picked: String = "") {
        open("Add", toShow: "New contact")
        picture("menu")
        tap("New contact")
        let first = field("First name")
        XCTAssertTrue(first.waitForExistence(timeout: patience), "a new contact")
        first.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 90), "a keyboard")
        app.typeText(name)
        if let city {
            field("City").tap()
            app.typeText(city)
            let place = app.webViews.descendants(matching: .any)
                .matching(NSPredicate(format: "label BEGINSWITH %@", picked)).firstMatch
            XCTAssertTrue(place.waitForExistence(timeout: patience), picked)
            picture("city")
            place.tap()
        }
        picture("new-person")
        tap("Save")
        XCTAssertTrue(named("Back to contacts").waitForExistence(timeout: patience), "the person's page")
    }
}
