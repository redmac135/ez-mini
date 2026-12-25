import XCTest

// TEMPORARY: the entry screen in Safari on a simulated iPhone. Removed before merge.
final class JourneyTests: XCTestCase {
	let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
	override func setUp() { continueAfterFailure = true }

	func shot(_ name: String) {
		let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
		picture.name = name
		picture.lifetime = .keepAlways
		add(picture)
	}
	func item(_ label: String) -> XCUIElement {
		safari.webViews.descendants(matching: .any).matching(NSPredicate(format: "label == %@", label)).firstMatch
	}
	func anywhere(_ label: String) -> Bool {
		safari.descendants(matching: .any).matching(NSPredicate(format: "label == %@", label)).firstMatch.waitForExistence(timeout: 4)
	}
	func dismissTips() {
		for title in ["Continue", "Not Now", "Close", "Don’t Allow", "Don't Allow"] {
			let button = safari.buttons[title]
			if button.exists && button.isHittable { button.tap() }
		}
		let board = XCUIApplication(bundleIdentifier: "com.apple.springboard")
		for title in ["Don’t Allow", "Don't Allow"] where board.buttons[title].exists { board.buttons[title].tap() }
	}
	/// Safari's own tips sit over the page; tapping an empty part of it closes them.
	func closePopover() {
		if safari.staticTexts.matching(NSPredicate(format: "label CONTAINS 'View Bookmarks'")).firstMatch.exists {
			safari.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)).tap()
			sleep(1)
		}
	}
	func open() {
		XCUIDevice.shared.system.open(URL(string: "http://localhost:1353/")!)
		_ = safari.wait(for: .runningForeground, timeout: 20)
		sleep(12)
		dismissTips()
		closePopover()
		_ = item("Add").waitForExistence(timeout: 40)
		// The page shows before the app has started; wait until the menu opens.
		var tries = 0
		while !item("Entry").exists && tries < 12 {
			closePopover()
			if item("Add").exists { item("Add").tap() }
			tries += 1
			sleep(2)
		}
		print("RESULT menu opens \(item("Entry").exists) after \(tries)")
		shot("0-menu")
		if item("Close").exists { item("Close").tap() }
		sleep(1)
		// A tap in the last seconds would still count as one for the slide.
		sleep(6)
		closePopover()
		print("RESULT ready \(item("Add").exists)")
	}
	func report(_ stage: String) {
		for name in ["Close new entry", "Add a photo", "Save journal entry"] {
			let button = item(name)
			print("RESULT \(stage) \(name) exists=\(button.exists) hittable=\(button.exists && button.isHittable) frame=\(button.exists ? "\(button.frame)" : "-")")
		}
		let board = safari.keyboards.firstMatch
		print("RESULT \(stage) keyboard \(board.exists ? "\(board.frame)" : "none")")
		shot(stage)
	}
	func type(_ text: String) {
		let board = safari.keyboards.firstMatch
		for character in text {
			if character == "\n" {
				for name in ["Return", "return"] where board.buttons[name].exists { board.buttons[name].tap(); break }
				continue
			}
			let lower = board.keys[String(character)]
			if lower.exists { lower.tap() } else { board.keys[String(character).uppercased()].tap() }
		}
	}

	func testWriting() {
		open()
		item("Add").tap()
		sleep(1)
		shot("1-menu")
		item("Entry").tap()
		sleep(3)
		dismissTips()
		report("2-opened")
		let editor = safari.webViews.textViews["Markdown editor"].firstMatch
		editor.tap()
		sleep(2)
		dismissTips()
		report("3-keyboard")
		// A short entry has nothing to scroll; dragging must not move the bar.
		let middle = safari.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.42))
		middle.press(forDuration: 0.05, thenDragTo: safari.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.15)))
		sleep(1)
		report("4-dragged-short")
		type("a\nb\nc\nd\ne\nf\ng\nh\ni\nj\nk\nl\nm")
		sleep(1)
		report("5-long")
		middle.press(forDuration: 0.05, thenDragTo: safari.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.2)))
		sleep(1)
		report("6-dragged-long")
		item("Add a photo").tap()
		print("RESULT top bar photo menu \(anywhere("Photo Library"))")
		report("7-photo-menu")
	}

	func slide(_ dy: CGFloat) {
		let add = item("Add").coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
		add.press(forDuration: 1, thenDragTo: add.withOffset(CGVector(dx: 0, dy: dy)), withVelocity: .slow, thenHoldForDuration: 0.3)
	}
	func testSlidePhoto() {
		open()
		slide(-107)
		print("RESULT slide opened the photo menu \(anywhere("Photo Library"))")
		print("RESULT menu still open \(item("Photo").exists)")
		shot("slide-photo")
		if item("Photo").exists {
			item("Photo").tap()
			print("RESULT one tap opened the photo menu \(anywhere("Photo Library"))")
			shot("slide-photo-tapped")
		}
	}
	func testSlideEntry() {
		open()
		slide(-62)
		sleep(3)
		dismissTips()
		report("slide-entry")
	}
}
