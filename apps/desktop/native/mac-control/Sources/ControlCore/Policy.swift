import Foundation

public enum Decision: Equatable {
  case allow
  case ask(String)
  case refuse(String)
}

/// A cell and what it held before.
public struct Cell {
  let place: String
  let was: String
  public init(_ place: String, _ was: String?) {
    self.place = place
    self.was = (was ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
  }

  public static func list(_ cells: [Cell]) -> String {
    let named = cells.prefix(8).map { "\($0.place) (\($0.was.isEmpty ? "was empty" : "“\($0.was.prefix(40))”"))" }
    return named.joined(separator: ", ") + (cells.count > 8 ? " and \(cells.count - 8) more" : "")
  }
}

public enum Policy {
  static func matches(_ text: String, _ pattern: String) -> Bool {
    text.range(of: pattern, options: [.regularExpression, .caseInsensitive]) != nil
  }

  static let blocked: [(String, String)] = [
    (#"^com\.riqwan\.rokura|^dev\.luka\.livecontrol$"#, "n8n Werk itself, which voice uses directly"),
    (#"n8n.*(werk|loop|nod)|^dev\.nod|^com\.openai\.(chat|codex)|^com\.anthropic\."#, "an agent app that can approve its own work"),
    (
      #"^(com\.apple\.terminal|com\.googlecode\.iterm2|dev\.warp\..*|com\.mitchellh\.ghostty|net\.kovidgoyal\.kitty|(io|org)\.alacritty|co\.zeit\.hyper|com\.github\.wez\.wezterm)$"#,
      "a terminal"
    ),
    (
      #"^(com\.apple\.scripteditor2|com\.apple\.automator|com\.apple\.shortcuts|com\.raycast\.macos|com\.runningwithcrayons\.alfred)$"#,
      "an app that runs scripts"
    ),
    (
      #"^(com\.apple\.systempreferences|com\.apple\.settings|com\.apple\.keychainaccess|com\.apple\.activitymonitor|com\.apple\.diskutility|com\.apple\.securityagent|com\.apple\.installer|com\.apple\.loginwindow)$"#,
      "system settings or security"
    ),
    (#"^com\.apple\.passwords$|1password|onepassword|bitwarden|dashlane|lastpass|keepass|nordpass|enpass|proton\.pass"#, "a password manager"),
    (#"ledger\.live|exodus|electrum|trezor|metamask|phantom|wallet"#, "a wallet"),
  ]

  static let editors =
    #"^(com\.microsoft\.vscode.*|com\.todesktop\..*|com\.exafunction\..*|dev\.zed\..*|com\.jetbrains\..*|com\.apple\.dt\.xcode)$"#
  static let messaging =
    #"slack|mobilesms|whatsapp|telegram|discord|teams|com\.apple\.mail|outlook|signal|messenger|spark|superhuman|linear|notion"#
  static let browsers =
    #"chrome|safari|firefox|edgemac|brave|company\.thebrowser|vivaldi|opera|chromium|atlas"#
  /// Where Return only starts a new line, or finishes a cell or an item. Anywhere unknown it might send.
  static let writing =
    #"^com\.apple\.(notes|reminders|textedit|stickies|freeform|ical|iwork\..*)$|^com\.microsoft\.(word|excel|powerpoint|onenote.*)$|obsidian|bear|evernote|iawriter|ulysses"#
  static let committing =
    #"\b(send|submit|buy|pay|purchase|order|checkout|delete|remove|discard|erase|publish|post|share|transfer|sign out|log out|install|allow|authori[sz]e|trash|empty|unsubscribe|invite|confirm|accept|merge|deploy|reset|revoke|don.t save|replace|overwrite|call|book)\b"#

  static let systemKeys: Set<String> = [
    "cmd+shift+q", "cmd+ctrl+q", "cmd+opt+shift+q", "cmd+opt+esc", "cmd+space", "ctrl+space",
    "cmd+tab", "cmd+shift+tab", "cmd+shift+3", "cmd+shift+4", "cmd+shift+5", "cmd+shift+delete",
    "ctrl+up", "ctrl+down", "ctrl+left", "ctrl+right",
  ]

  public static func blockedReason(_ bundle: String) -> String? {
    blocked.first { matches(bundle, $0.0) }?.1
  }

  public static func normalise(_ keys: String) -> String {
    let names = [
      "command": "cmd", "⌘": "cmd", "meta": "cmd", "control": "ctrl", "⌃": "ctrl", "option": "opt",
      "alt": "opt", "⌥": "opt", "⇧": "shift", "escape": "esc", "enter": "return", "backspace": "delete",
    ]
    let parts = keys.lowercased().split(separator: "+").map {
      let part = $0.trimmingCharacters(in: .whitespaces)
      return names[part] ?? part
    }
    guard let key = parts.last else { return "" }
    let order = ["cmd", "ctrl", "opt", "shift"]
    return (order.filter { parts.dropLast().contains($0) } + [key]).joined(separator: "+")
  }

  static let fields: Set<String> = ["textfield", "textarea", "searchfield", "combobox"]

  public static func decide(
    _ step: Step, in snapshot: Snapshot, focused: Node? = nil, picturesAllowed: Bool = false
  ) -> Decision {
    if step.op == "wait" { return .allow }
    if step.op == "open_app" { return .allow }
    if let why = blockedReason(snapshot.bundle) {
      return .refuse("\(snapshot.app) is \(why), so n8n Werk doesn't use it.")
    }
    if step.op == "look" {
      return picturesAllowed ? .allow : .refuse("Window pictures are turned off.")
    }
    if step.op == "scroll" || step.op == "point" { return .allow }
    if matches(snapshot.bundle, editors) {
      return .refuse("\(snapshot.app) can run code, so n8n Werk only reads it.")
    }
    let node = snapshot.node(step.target)
    if node?.secure == true || (["type", "key"].contains(step.op) && focused?.secure == true) {
      return .refuse("That is a password field. Fill it in yourself.")
    }
    let into = node ?? focused
    let takesText = into.map { fields.contains($0.role) || $0.gridRow != nil } ?? false
    let letter = step.op == "key" && normalise(step.text).count == 1
    if step.op == "type" || letter, !takesText {
      return .refuse("No text field is selected, and loose letters are commands in many apps. Give the field as target.")
    }
    // An app that won't take text in one go gets it typed, and then its line breaks may send it. One yes covers both.
    func ask(_ what: String) -> Decision {
      if step.op == "set_text", step.text.contains("\n"), case .ask(let more) = enter(what, snapshot, node) {
        return .ask(more)
      }
      return .ask(what)
    }
    // No yes makes these all right, so they come before anything that asks.
    if step.op == "key", systemKeys.contains(normalise(step.text)) {
      return .refuse("\(step.text) is a system shortcut.")
    }
    if step.op == "set_text", snapshot.isCut(step.target) {
      return .refuse(
        "Only a part of this text was shown, so replacing it would lose the rest. Add to its end with type, or leave this change to them.")
    }
    let action = step.describe(snapshot)
    if step.commits { return ask(action) }
    if step.op == "set_text", let value = node?.value, value.count > 400, !keeps(value, in: step.text) {
      return ask("Replace the text that is there now")
    }
    if ["press", "select", "click_at"].contains(step.op), let node, node.role != "row",
      matches(node.label, committing)
    {
      return .ask(action)
    }
    if step.op == "menu", matches(step.text, committing + #"|\bquit\b"#) { return .ask(action) }
    let returns = (step.op == "type" && step.text.contains("\n"))
    if step.op == "key" {
      let keys = normalise(step.text)
      if ["cmd+q", "cmd+delete", "cmd+shift+d", "cmd+return"].contains(keys) { return .ask(action) }
      if keys.hasSuffix("return") { return enter(action, snapshot, focused) }
    }
    if returns { return enter(action, snapshot, node ?? focused) }
    return .allow
  }

  /// Whether new text only adds to what was there, or changes a little of it. A line that is gone with nothing in its
  /// place was more likely forgotten than meant.
  static func keeps(_ old: String, in new: String) -> Bool {
    func lines(_ text: String) -> [String] {
      text.components(separatedBy: .newlines).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    }
    let (before, after) = (lines(old), lines(new))
    var gone: Set<Int> = []
    var added: Set<Int> = []
    for change in after.difference(from: before) {
      switch change {
      case .remove(let offset, _, _): gone.insert(offset)
      case .insert(let offset, _, _): added.insert(offset)
      }
    }
    var (i, j, lost) = (0, 0, 0)
    while i < before.count || j < after.count {
      var (was, now): ([String], [String]) = ([], [])
      while gone.contains(i) {
        was.append(before[i])
        i += 1
      }
      while added.contains(j) {
        now.append(after[j])
        j += 1
      }
      if was.count > now.count { return false }
      let (a, b) = (was.joined(separator: "\n"), now.joined(separator: "\n"))
      let start = a.commonPrefix(with: b).count
      let rest = String(a.dropFirst(start).reversed())
      lost += rest.count - rest.commonPrefix(with: String(b.dropFirst(start).reversed())).count
      if i < before.count { i += 1 }
      if j < after.count { j += 1 }
    }
    return lost <= max(80, old.count / 10)
  }

  public static func guardsDocument(
    _ step: Step, in snapshot: Snapshot, wasOpen: Bool, request: String
  ) -> Bool {
    let deletes = step.op == "key" && ["delete", "cmd+x", "cmd+v"].contains(normalise(step.text))
    let edits = ["type", "set_text"].contains(step.op) || deletes || (step.op == "menu" && matches(step.text, #"^(edit|insert|format|table)"#))
    guard edits, snapshot.document, wasOpen else { return false }
    let title = snapshot.window.replacingOccurrences(of: #"\.\w{2,8}$"#, with: "", options: .regularExpression)
    return title.count < 3 || request.range(of: title, options: .caseInsensitive) == nil
  }

  static func enter(_ action: String, _ snapshot: Snapshot, _ field: Node?) -> Decision {
    if matches(snapshot.bundle, messaging) { return .ask(action + " (this may send it)") }
    let label = (field?.label ?? "") + " " + (field?.role ?? "")
    if matches(label, #"address|search|url|find"#) { return .allow }
    if matches(snapshot.bundle, browsers) { return .ask(action + " (this may submit it)") }
    if snapshot.document || field?.gridRow != nil || matches(snapshot.bundle, writing) { return .allow }
    return .ask(action + " (this may send it)")
  }
}
