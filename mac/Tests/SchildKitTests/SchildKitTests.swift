// The Swift side of the bridge to the Rust core, with the real model (../model, written by
// `cargo run -p schild-assets`).
import XCTest
@testable import SchildKit

final class SchildKitTests: XCTestCase {
    static let model = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .appendingPathComponent("model")

    func testHidesPersonalData() throws {
        let engine = try XCTUnwrap(Engine(modelDirectory: Self.model))
        let text = "Hi, I am Laura Becker from Hamburg. Call me on +49 171 3920045 or write to laura.becker@nordwind.de. Grüße, Laura Becker 🙂"
        let hidden = try engine.hide(text, groups: Group.defaults).get()
        XCTAssertEqual(hidden.text, "Hi, I am [PERSON_1] from Hamburg. Call me on [PHONE_1] or write to [EMAIL_1]. Grüße, [PERSON_1] 🙂")
        XCTAssertEqual(hidden.total, 4)
        XCTAssertEqual(hidden.counts.map(\.group), [.names, .contact])
        XCTAssertEqual(hidden.counts.map(\.count), [2, 2])

        let all = try engine.hide(text, groups: Group.defaults | Group.places.rawValue).get()
        XCTAssertTrue(all.text.contains("from [LOCATION_1]"))
        XCTAssertEqual(try engine.hide("a\0b", groups: Group.defaults).get().text, "ab")
        XCTAssertEqual(engine.hide(String(repeating: "a ", count: 200_000), groups: 1), .failure(.tooLong))

        engine.unload()
        XCTAssertEqual(try engine.hide(text, groups: Group.defaults).get().total, 4)
    }

    func testMissingModelIsAnError() throws {
        let engine = try XCTUnwrap(Engine(modelDirectory: URL(fileURLWithPath: "/nowhere")))
        guard case .failure(.model) = engine.hide("Laura Becker", groups: 1) else { return XCTFail("expected an error") }
    }

    func testUpdateAnswerIsRead() throws {
        let found = try JSONDecoder().decode(Update.self, from: Data(#"{"ok":true,"current":"0.1.1","latest":"0.1.2","newer":true,"url":"https://example.org"}"#.utf8))
        XCTAssertEqual(found.latest, "0.1.2")
        XCTAssertEqual(found.newer, true)
        let failed = try JSONDecoder().decode(Update.self, from: Data(#"{"ok":false,"error":"offline","message":"x","current":"0.1.1","url":"https://example.org"}"#.utf8))
        XCTAssertFalse(failed.ok)
        XCTAssertNil(failed.latest)
        XCTAssertEqual(failed.current, "0.1.1")
    }

    func testAllowance() {
        var state = ""
        var status = Account.status(state: state)
        XCTAssertEqual(status.gate, .free)
        XCTAssertEqual(status.left, status.free)
        XCTAssertGreaterThan(status.free, 0)
        for _ in 0..<status.free { state = Account.count(state: state) }
        status = Account.status(state: state)
        XCTAssertEqual(status.gate, .limit)
        XCTAssertEqual(status.used, status.free)

        // without credentials the check says "not connected" and changes nothing about the allowance
        let check = Account.check(credentials: "", state: state)
        XCTAssertFalse(check.ok)
        XCTAssertEqual(check.error, "rejected")
        XCTAssertEqual(Account.status(state: check.state).gate, .limit)
        XCTAssertTrue(Account.credentials(apiKey: " bp_x\n").contains("\"bp_x\""))
    }
}
