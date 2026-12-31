import ApplicationServices
import Foundation

public struct Node {
  public var id: String?
  public var role: String
  public var label: String
  public var value: String?
  public var states: [String]
  public var frame: CGRect?
  public var secure: Bool
  public var depth: Int
  public var element: AXUIElement?
  /// The table a cell belongs to. The number in its id is only for reading: that changes when tables are added or moved.
  public var table: AXUIElement?

  public init(
    id: String?, role: String, label: String, value: String? = nil, states: [String] = [],
    frame: CGRect? = nil, secure: Bool = false, depth: Int = 0, element: AXUIElement? = nil
  ) {
    self.id = id
    self.role = role
    self.label = label
    self.value = value
    self.states = states
    self.frame = frame
    self.secure = secure
    self.depth = depth
    self.element = element
  }

  public var gridRow: Int? {
    guard role == "cell", let first = label.first, first.isLetter else { return nil }
    return Int(label.drop(while: \.isLetter))
  }

  var cell: String {
    var text = id ?? label
    if let value, !value.isEmpty { text += " \"\(Node.clean(value, 80))\"" }
    if !states.isEmpty { text += " (\(states.joined(separator: ", ")))" }
    return text
  }

  public var line: String { line(showing: 0) }

  /// `showing` is how much of a text area is written out. Exactly as it is, quotes and all, since it may be written back.
  func line(showing limit: Int) -> String {
    var text = String(repeating: "  ", count: min(depth, 8))
    if let id { text += id + " " }
    text += role
    if secure { return text + " [password, hidden]" }
    if !label.isEmpty { text += " \"\(Node.clean(label, 140))\"" }
    if let value, !value.isEmpty, role == "textarea" {
      text += " = " + Node.quoted(String(value.prefix(limit)))
      if value.count > limit { text += " [only the first \(limit) of \(value.count) characters]" }
    } else if let value, !value.isEmpty, value != label {
      text += " = \"\(Node.clean(value, 400))\""
    }
    if !states.isEmpty { text += " (\(states.joined(separator: ", ")))" }
    return text
  }

  static func quoted(_ text: String) -> String {
    let encoder = JSONEncoder()
    encoder.outputFormatting = .withoutEscapingSlashes
    return (try? encoder.encode(text)).map { String(decoding: $0, as: UTF8.self) } ?? "\"\""
  }

  static func clean(_ text: String, _ limit: Int) -> String {
    let flat = text.replacingOccurrences(of: "\n", with: "\\n").replacingOccurrences(of: "\"", with: "'")
    return flat.count > limit ? String(flat.prefix(limit)) + "…" : flat
  }
}

public struct Snapshot {
  public var app: String
  public var bundle: String
  public var pid: pid_t
  public var window: String
  public var windowElement: AXUIElement?
  public var windowFrame: CGRect?
  public var nodes: [Node]
  public var menus: [String]
  public var truncated: Bool
  public var hidden = false
  public var document = false
  public var milliseconds: Double

  public init(
    app: String, bundle: String, pid: pid_t = 0, window: String, windowFrame: CGRect? = nil,
    nodes: [Node], menus: [String] = [], truncated: Bool = false, milliseconds: Double = 0
  ) {
    self.app = app
    self.bundle = bundle
    self.pid = pid
    self.window = window
    self.windowFrame = windowFrame
    self.nodes = nodes
    self.menus = menus
    self.truncated = truncated
    self.milliseconds = milliseconds
  }

  public func node(_ id: String) -> Node? {
    if let node = nodes.first(where: { $0.id == id }) { return node }
    // A cell named without its table counts only when no other table has one there.
    let cells = nodes.filter { $0.gridRow != nil && $0.label == id }
    return cells.count == 1 ? cells[0] : nil
  }

  /// How much of one text area is shown, and of all in a window: a plan is made from a limited amount of text.
  static let textLimit = 6000
  static let textTotal = 12_000

  /// By place in `nodes`, first come first served.
  func showing() -> [Int: Int] {
    var left = Snapshot.textTotal
    var found: [Int: Int] = [:]
    for (index, node) in nodes.enumerated() where node.role == "textarea" && !node.secure {
      let count = min(node.value?.count ?? 0, Snapshot.textLimit, left)
      found[index] = count
      left -= count
    }
    return found
  }

  /// Not all of this text was shown, so whoever only read the window can't write it back whole.
  public func isCut(_ id: String) -> Bool {
    guard let index = nodes.firstIndex(where: { $0.id == id }), nodes[index].role == "textarea" else { return false }
    return (nodes[index].value?.count ?? 0) > showing()[index] ?? 0
  }

  public func render() -> String {
    let texts = showing()
    var lines = ["app: \(app)  window: \"\(Node.clean(window, 120))\""]
    if !menus.isEmpty { lines.append("menus: " + menus.joined(separator: ", ")) }
    var index = 0
    var empty = 0
    while index < nodes.count {
      guard let row = nodes[index].gridRow else {
        lines.append(nodes[index].line(showing: texts[index] ?? 0))
        index += 1
        continue
      }
      var cells: [Node] = []
      while index < nodes.count, nodes[index].gridRow == row {
        cells.append(nodes[index])
        index += 1
      }
      if cells.allSatisfy({ ($0.value ?? "").isEmpty && $0.states.isEmpty }) {
        empty += 1
        if empty > 4 { continue }
      }
      lines.append("row \(row): " + cells.map(\.cell).joined(separator: "  "))
    }
    if empty > 4 { lines.append("[\(empty - 4) more empty rows]") }
    if hidden { lines.append("[part of this window has content that can't be read as text]") }
    if truncated { lines.append("[more controls not shown]") }
    return lines.joined(separator: "\n")
  }
}

public struct Step: Codable, Equatable {
  public var op: String
  public var target: String
  public var text: String
  public var commits: Bool

  public init(op: String, target: String = "", text: String = "", commits: Bool = false) {
    self.op = op
    self.target = target
    self.text = text
    self.commits = commits
  }

  public static let ops = [
    "open_app", "press", "select", "focus", "set_text", "type", "key", "menu", "scroll", "point",
    "look", "click_at", "wait",
  ]

  public var repaired: Step {
    guard ["open_app", "key", "menu", "type", "scroll"].contains(op), text.isEmpty, !target.isEmpty
    else { return self }
    return Step(op: op, text: target, commits: commits)
  }

  public func describe(_ snapshot: Snapshot) -> String {
    let node = snapshot.node(target)
    let name = node.map { $0.label.isEmpty ? $0.role : "“\(Node.clean($0.label, 50))”" } ?? ""
    let words = Node.clean(text, 60)
    switch op {
    case "open_app": return "Open \(words)"
    case "press": return "Press \(name)"
    case "select": return "Select \(name)"
    case "focus": return "Go to \(name)"
    case "set_text": return "Fill \(name) with “\(words)”"
    case "type": return text.contains("\t") ? "Fill in the table" : "Type “\(words)”"
    case "key": return "Press \(words)"
    case "menu": return "Choose \(words)"
    case "scroll": return "Scroll \(words)"
    case "point": return "Show \(name)"
    case "look": return "Look at the window"
    case "click_at": return "Click at \(words)"
    default: return "Wait"
    }
  }
}
