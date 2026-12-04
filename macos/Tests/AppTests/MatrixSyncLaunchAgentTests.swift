import Foundation
import XCTest
@testable import MatrixOS

final class MatrixSyncLaunchAgentTests: XCTestCase {
    func testBootstrapsInstalledEnabledAgentWhenItIsNotLoaded() {
        let plist = URL(fileURLWithPath: "/test/Library/LaunchAgents/com.matrixos.sync.plist")
        var calls: [[String]] = []

        MatrixSyncLaunchAgent.startIfInstalled(plist: plist, uid: 501, exists: { $0 == plist.path }) { args in
            calls.append(args)
            return args.first == "print" ? nil : ""
        }

        XCTAssertEqual(calls, [
            ["print-disabled", "gui/501"],
            ["print", "gui/501/com.matrixos.sync"],
            ["bootstrap", "gui/501", plist.path],
        ])
    }

    func testDoesNotStartDisabledAgent() {
        var calls: [[String]] = []
        MatrixSyncLaunchAgent.startIfInstalled(plist: URL(fileURLWithPath: "/test/agent.plist"), uid: 501, exists: { _ in true }) { args in
            calls.append(args)
            return "    \"com.matrixos.sync\" => disabled"
        }
        XCTAssertEqual(calls, [["print-disabled", "gui/501"]])
    }

    func testDoesNotStartAnUninstalledAgent() {
        MatrixSyncLaunchAgent.startIfInstalled(plist: URL(fileURLWithPath: "/test/agent.plist"), uid: 501, exists: { _ in false }) { _ in
            XCTFail("An uninstalled agent should not call launchctl")
            return nil
        }
    }

    func testLeavesARunningAgentAlone() {
        XCTAssertEqual(launchctlCalls(whenJobPrints: "\tstate = running\n\tpid = 42\n"), [
            ["print-disabled", "gui/501"],
            ["print", "gui/501/com.matrixos.sync"],
        ])
    }

    func testStartsALoadedAgentThatExitedCleanly() {
        // A nested endpoint state must not be read as the job's own state.
        let stopped = "\tstate = not running\n\tlast exit code = 0\n\tendpoints = {\n\t\tstate = running\n\t}\n"
        XCTAssertEqual(launchctlCalls(whenJobPrints: stopped), [
            ["print-disabled", "gui/501"],
            ["print", "gui/501/com.matrixos.sync"],
            ["kickstart", "gui/501/com.matrixos.sync"],
        ])
    }

    private func launchctlCalls(whenJobPrints output: String) -> [[String]] {
        var calls: [[String]] = []
        MatrixSyncLaunchAgent.startIfInstalled(plist: URL(fileURLWithPath: "/test/agent.plist"), uid: 501, exists: { _ in true }) { args in
            calls.append(args)
            return args.first == "print" ? "gui/501/com.matrixos.sync = {\n\(output)}\n" : ""
        }
        return calls
    }
}
