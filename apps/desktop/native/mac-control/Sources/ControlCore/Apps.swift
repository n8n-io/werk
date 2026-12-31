import AppKit

public struct InstalledApp {
  public var name: String
  public var bundle: String
  public var url: URL?

  public init(name: String, bundle: String, url: URL? = nil) {
    self.name = name
    self.bundle = bundle
    self.url = url
  }
}

public enum Apps {
  public static var all: [InstalledApp] {
    let folders = [
      "/Applications", NSHomeDirectory() + "/Applications", "/System/Applications", "/System/Applications/Utilities",
      "/Applications/Utilities", "/System/Cryptexes/App/System/Applications",
    ]
    var urls = folders.flatMap { folder in
      ((try? FileManager.default.contentsOfDirectory(atPath: folder)) ?? []).filter { $0.hasSuffix(".app") }
        .map { URL(fileURLWithPath: folder).appendingPathComponent($0) }
    }
    urls += NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular }.compactMap(\.bundleURL)
    var found: [String: InstalledApp] = [:]
    for url in urls {
      let name = url.deletingPathExtension().lastPathComponent
      if found[name] == nil {
        found[name] = InstalledApp(name: name, bundle: Bundle(url: url)?.bundleIdentifier ?? "", url: url)
      }
    }
    return found.values.sorted { $0.name < $1.name }
  }

  static let nicknames = [
    "vscode": "visualstudiocode", "systempreferences": "systemsettings", "preferences": "systemsettings",
    "itunes": "music", "imessage": "messages",
  ]

  static func words(_ text: String) -> [String] {
    text.lowercased().replacingOccurrences(of: ".app", with: "").split { !$0.isLetter && !$0.isNumber }.map(String.init)
  }

  static func distance(_ a: [Character], _ b: [Character]) -> Int {
    var row = Array(0...b.count)
    for i in 0..<a.count {
      var previous = row[0]
      row[0] = i + 1
      for j in 0..<b.count {
        let next = min(row[j + 1] + 1, row[j] + 1, previous + (a[i] == b[j] ? 0 : 1))
        previous = row[j + 1]
        row[j + 1] = next
      }
    }
    return row[b.count]
  }

  public static func find(_ name: String, in apps: [InstalledApp]? = nil) -> InstalledApp? {
    let apps = apps ?? all
    let asked = words(name)
    let joined = asked.joined()
    guard !joined.isEmpty else { return nil }
    let target = nicknames[joined] ?? joined
    let named = apps.map { (app: $0, words: words($0.name)) }
    for spelling in [target, target + "s"] {
      if let exact = named.first(where: { $0.words.joined() == spelling }) { return exact.app }
    }
    let partial = named.filter { item in
      item.words.count <= asked.count + 1 && asked.allSatisfy(item.words.contains)
    }
    if !partial.isEmpty { return partial.count == 1 ? partial[0].app : nil }
    guard target.count >= 5 else { return nil }
    let close = named.filter {
      let other = $0.words.joined()
      return other.first == target.first && abs(other.count - target.count) <= 1
        && distance(Array(other), Array(target)) == 1
    }
    return close.count == 1 ? close[0].app : nil
  }

  public static func wanted(_ request: String, in apps: [InstalledApp]? = nil) -> InstalledApp? {
    let text = words(request).joined(separator: " ")
    let pattern =
      #"^(?:(?:hey|hi|ok|okay|so|now|just|please|can you|could you|would you|will you|i want you to|i want to|i need you to) )*(?:open up|open|launch|switch over to|switch to|go to|go back to|bring up|pull up) (?:(?:the|my) )?(.+?)(?: (?:app|application|please|for me|now|again))*$"#
    guard let regex = try? NSRegularExpression(pattern: pattern),
      let match = regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)),
      let range = Range(match.range(at: 1), in: text)
    else { return nil }
    return find(String(text[range]), in: apps)
  }
}
