import Foundation
import OSLog

enum MatrixSyncLaunchAgent {
    private static let label = "com.matrixos.sync"
    private static let logger = Logger(subsystem: "com.matrix-os.operator", category: "Sync")

    static func startIfInstalled() {
        let files = FileManager.default
        let plist = files.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/LaunchAgents/\(label).plist")
        startIfInstalled(plist: plist, uid: getuid(), exists: files.fileExists(atPath:), launchctl: runLaunchctl)
    }

    static func startIfInstalled(
        plist: URL,
        uid: uid_t,
        exists: (String) -> Bool,
        launchctl: ([String]) -> String?
    ) {
        let domain = "gui/\(uid)"
        let service = "\(domain)/\(label)"
        guard exists(plist.path),
              let overrides = launchctl(["print-disabled", domain]),
              !overrides.split(separator: "\n").contains(where: { line in
                  let entry = line.trimmingCharacters(in: .whitespaces)
                  return entry == "\"\(label)\" => disabled" || entry == "\"\(label)\" => true"
              }) else { return }
        guard let job = launchctl(["print", service]) else {
            _ = launchctl(["bootstrap", domain, plist.path])
            return
        }
        // A clean exit (sign-out) leaves the job loaded but stopped. The job's own state is the
        // first `state` line. Without -k, kickstart never restarts a daemon that is already running.
        let state = job.split(separator: "\n").lazy
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .first { $0.hasPrefix("state = ") }
        if state != "state = running" {
            _ = launchctl(["kickstart", service])
        }
    }

    private static func runLaunchctl(_ arguments: [String]) -> String? {
        let output = Pipe()
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/bin/launchctl")
        process.arguments = arguments
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        do {
            try process.run()
            let data = output.fileHandleForReading.readDataToEndOfFile()
            process.waitUntilExit()
            return process.terminationStatus == 0 ? String(decoding: data, as: UTF8.self) : nil
        } catch {
            logger.error("Could not run launchctl for Matrix Sync")
            return nil
        }
    }
}
