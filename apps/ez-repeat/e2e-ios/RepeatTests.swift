import XCTest

/// What a person does with Repeat on an iPhone, by touch.
final class RepeatTests: AppTests {
    override var ready: XCUIElement { named("Add habit") }

    func testKeepsAHabitWithNoNetwork() {
        picture("empty")
        addHabit("read twice a day")
        tap("read twice a day, 0 of 2")
        expectHabit("read twice a day, 1 of 2")
        picture("habit")

        XCUIDevice.shared.press(.home)
        XCTAssertTrue(app.wait(for: .runningBackground, timeout: patience))
        picture("home")
        startAgain()
        expectHabit("read twice a day, 1 of 2")
    }

    func testSwipes() {
        addHabit("stretch")
        named("stretch, 0 of 1").swipeRight()
        expectHabit("stretch, 1 of 1")
        picture("done")
        named("stretch, 1 of 1").swipeLeft()
        expectHabit("stretch, 0 of 1")
    }

    func testOpensInTheDark() {
        addHabit("read")
        openSettings("Dark mode")
        picture("settings")
        tap("Dark mode")
        XCTAssertTrue(named("Light mode").waitForExistence(timeout: patience), "the dark theme")
        startAgain()
        expectHabit("read, 0 of 1")
        picture("dark")
        open("Open calendar", toShow: "Close calendar")
        picture("calendar")
    }

    func testSignsInWithAnEmailedCode() {
        openSettings("Login")
        tap("Login")
        XCTAssertTrue(named("Google").waitForExistence(timeout: patience))
        picture("login")
        signInWithAnEmailedCode()
        expectHabit("habit 1, 0 of 1")
        picture("habits")
        tap("habit 1, 0 of 1")
        expectHabit("habit 1, 1 of 1")

        // The habits pass under the bar, and the bar keeps them off the clock.
        let button = named("Add habit")
        let place = button.frame
        app.swipeUp()
        app.swipeUp()
        picture("scrolled")
        XCTAssertEqual(button.frame.minY, place.minY, accuracy: 1, "the bar stays")
        XCTAssertGreaterThan(button.frame.minY, 54, "below the clock")
        addHabit("from a phone")
        Thread.sleep(forTimeInterval: 8)

        // The keychain has the sign-in, so the next start is signed in too.
        startAgain()
        expectHabit("habit 1, 1 of 1")
        openSettings("Logout")
    }

    func testSignsInWithAProvider() {
        openSettings("Login")
        tap("Login")
        XCTAssertTrue(named("Google").waitForExistence(timeout: patience))
        signInWithAProvider()
        expectHabit("from the account, 0 of 1")
    }

    private func openSettings(_ choice: String) {
        open("Open settings", toShow: choice)
    }

    private func addHabit(_ title: String) {
        let field = app.webViews.textFields["Habit"]
        for _ in 1...3 where !field.exists {
            tap("Add habit")
            _ = field.waitForExistence(timeout: 5)
        }
        field.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 90), "a keyboard")
        app.typeText(title)
        picture("new-habit")
        XCTAssertLessThan(named("Create").frame.maxY, app.keyboards.firstMatch.frame.minY, "Create shows")
        tap("Create")
        XCTAssertTrue(field.waitForNonExistence(timeout: patience), "the habit is added")
    }

    private func expectHabit(_ label: String) {
        XCTAssertTrue(named(label).waitForExistence(timeout: 60), label)
    }
}
