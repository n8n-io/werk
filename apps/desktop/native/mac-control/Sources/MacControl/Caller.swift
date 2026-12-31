import Darwin
import Foundation
import Security

/// Only a plain global can be read in a signal handler.
nonisolated(unsafe) private var worker: pid_t = 0

/// This process can use every app on the Mac, so it answers only to the n8n Werk it ships in: not to a shell, an agent
/// or n8n Werk's own binary run as plain Node.
enum Caller {
  static func path(_ pid: pid_t) -> String {
    var buffer = [CChar](repeating: 0, count: 4096)
    return proc_pidpath(pid, &buffer, UInt32(buffer.count)) > 0 ? String(cString: buffer) : ""
  }

  static func runsAsNode(_ pid: pid_t) -> Bool {
    var name = [CTL_KERN, KERN_PROCARGS2, pid]
    var size = 0
    guard sysctl(&name, 3, nil, &size, nil, 0) == 0, size > 0 else { return true }
    var buffer = [UInt8](repeating: 0, count: size)
    guard sysctl(&name, 3, &buffer, &size, nil, 0) == 0 else { return true }
    return Data(buffer.prefix(size)).range(of: Data("ELECTRON_RUN_AS_NODE=".utf8)) != nil
  }

  /// The team that signed this binary; nil for a development build.
  static func team() -> String? {
    var own: SecCode?
    var file: SecStaticCode?
    var info: CFDictionary?
    guard SecCodeCopySelf([], &own) == errSecSuccess, let own,
      SecCodeCopyStaticCode(own, [], &file) == errSecSuccess, let file,
      SecCodeCopySigningInformation(file, SecCSFlags(rawValue: kSecCSSigningInformation), &info) == errSecSuccess
    else { return nil }
    return (info as? [String: Any])?[kSecCodeInfoTeamIdentifier as String] as? String
  }

  /// A path can be imitated by a copy of this helper placed elsewhere, a signature can't.
  static func isSigned(_ pid: pid_t, by team: String) -> Bool {
    let rule =
      "anchor apple generic and identifier \"com.riqwan.rokura\" and certificate leaf[subject.OU] = \"\(team)\""
    var code: SecCode?
    var requirement: SecRequirement?
    guard
      SecCodeCopyGuestWithAttributes(nil, [kSecGuestAttributePid: pid] as CFDictionary, [], &code) == errSecSuccess,
      SecRequirementCreateWithString(rule as CFString, [], &requirement) == errSecSuccess, let code
    else { return false }
    return SecCodeCheckValidity(code, [], requirement) == errSecSuccess
  }

  static func isWerk(_ pid: pid_t) -> Bool {
    if let team = team() { return isSigned(pid, by: team) && !runsAsNode(pid) }
    let caller = path(pid)
    let own = path(getpid())
    if let end = own.range(of: ".app/Contents/Resources/") {
      let app = String(own[..<end.lowerBound]) + ".app/Contents/MacOS/"
      return caller.hasPrefix(app) && !runsAsNode(pid)
    }
    let name = (caller as NSString).lastPathComponent
    return ["Electron", "n8n Werk"].contains(name) && !runsAsNode(pid)
  }

  /// Starts this binary again as its own responsible process, so macOS asks for and grants Accessibility to the helper
  /// alone. Without it the permission would go to n8n Werk, and with it to every command an agent runs.
  static func relaunchAlone() -> Never {
    typealias Disclaim = @convention(c) (UnsafeMutablePointer<posix_spawnattr_t?>, Int32) -> Int32
    guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "responsibility_spawnattrs_setdisclaim")
    else { fail("This version of macOS can't start n8n Werk Control on its own.") }
    var attributes: posix_spawnattr_t?
    posix_spawnattr_init(&attributes)
    guard unsafeBitCast(symbol, to: Disclaim.self)(&attributes, 1) == 0 else {
      fail("macOS refused to start n8n Werk Control on its own.")
    }
    var pid: pid_t = 0
    let own = path(getpid())
    var arguments: [UnsafeMutablePointer<CChar>?] = [
      strdup(own), strdup("--alone"), strdup(String(getppid())), nil,
    ]
    guard posix_spawn(&pid, own, nil, &attributes, &arguments, environ) == 0 else {
      fail("n8n Werk Control could not start.")
    }
    close(STDIN_FILENO)
    // n8n Werk knows only this process, so ending it has to end the one that does the work, and it goes last.
    worker = pid
    signal(SIGTERM) { _ in if worker > 0 { kill(worker, SIGTERM) } }
    var status: Int32 = 0
    while waitpid(pid, &status, 0) == -1, errno == EINTR {}
    exit(status == 0 ? 0 : 1)
  }

  static func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
  }
}
