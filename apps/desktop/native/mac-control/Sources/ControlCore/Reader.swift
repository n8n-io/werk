import AppKit
import ApplicationServices

public struct ControlError: LocalizedError {
  public var message: String
  public var retry: Bool
  public init(_ message: String, retry: Bool = false) {
    self.message = message
    self.retry = retry
  }
  public var errorDescription: String? { message }
}

public enum AX {
  public static func copy(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
  }

  public static func element(_ value: CFTypeRef?) -> AXUIElement? {
    guard let value, CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
    return (value as! AXUIElement)
  }

  public static func elements(_ value: CFTypeRef?) -> [AXUIElement] {
    (value as? [AnyObject])?.compactMap { element($0) } ?? []
  }

  public static func string(_ element: AXUIElement, _ name: String) -> String? {
    copy(element, name) as? String
  }

  static func text(_ value: CFTypeRef?) -> String? {
    if let value = value as? String { return value }
    if let value = value as? NSNumber { return value.stringValue }
    return nil
  }

  static func rect(_ position: CFTypeRef?, _ size: CFTypeRef?) -> CGRect? {
    guard let position, let size, CFGetTypeID(position) == AXValueGetTypeID(),
      CFGetTypeID(size) == AXValueGetTypeID()
    else { return nil }
    var point = CGPoint.zero
    var extent = CGSize.zero
    guard AXValueGetValue(position as! AXValue, .cgPoint, &point),
      AXValueGetValue(size as! AXValue, .cgSize, &extent)
    else { return nil }
    return CGRect(origin: point, size: extent)
  }

  public static func frame(_ element: AXUIElement) -> CGRect? {
    rect(copy(element, kAXPositionAttribute), copy(element, kAXSizeAttribute))
  }
}

public final class Reader {
  static let names: [String] = [
    kAXRoleAttribute, kAXSubroleAttribute, kAXTitleAttribute, kAXDescriptionAttribute,
    kAXValueAttribute, kAXEnabledAttribute, kAXFocusedAttribute, kAXSelectedAttribute,
    kAXPositionAttribute, kAXSizeAttribute, kAXPlaceholderValueAttribute, kAXHelpAttribute,
    kAXVisibleRowsAttribute, kAXVisibleChildrenAttribute, kAXChildrenAttribute,
  ]
  static let interactive: Set<String> = [
    "button", "checkbox", "radiobutton", "popupbutton", "menubutton", "textfield", "textarea",
    "combobox", "slider", "link", "row", "cell", "disclosuretriangle", "incrementor", "menuitem",
    "colorwell", "switch", "datefield", "timefield", "segmentedcontrol", "scrollarea",
  ]
  static let quiet: Set<String> = [
    "scrollbar", "valueindicator", "growarea", "ruler", "rulermarker", "splitter", "menubar",
  ]

  private var prepared: Set<pid_t> = []
  private var announced: Set<pid_t> = []
  private var hidden = false
  private var cellIds: Set<String> = []
  private var tables: [AXUIElement: String] = [:]
  public init() {}

  public func read(_ app: NSRunningApplication) throws -> Snapshot {
    guard AXIsProcessTrusted() else { throw ControlError("Accessibility is turned off for n8n Werk.") }
    let root = AXUIElementCreateApplication(app.processIdentifier)
    AXUIElementSetMessagingTimeout(root, 1.5)
    let first = !prepared.contains(app.processIdentifier)
    if first {
      prepared.insert(app.processIdentifier)
      AXUIElementSetAttributeValue(root, "AXManualAccessibility" as CFString, kCFBooleanTrue)
    }
    var snapshot = walk(app, root)
    if first, snapshot.nodes.count < 8, !snapshot.window.isEmpty {
      if Policy.matches(app.bundleIdentifier ?? "", Policy.browsers) {
        AXUIElementSetAttributeValue(root, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
      }
      for _ in 0..<6 where snapshot.nodes.count < 8 {
        Thread.sleep(forTimeInterval: 0.15)
        snapshot = walk(app, root)
      }
    }
    if snapshot.hidden, !announced.contains(app.processIdentifier) {
      announced.insert(app.processIdentifier)
      AXUIElementSetAttributeValue(root, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
      for _ in 0..<8 where snapshot.hidden {
        Thread.sleep(forTimeInterval: 0.12)
        snapshot = walk(app, root)
      }
    }
    return snapshot
  }

  private func walk(_ app: NSRunningApplication, _ root: AXUIElement) -> Snapshot {
    let started = ProcessInfo.processInfo.systemUptime
    let focus = AX.element(AX.copy(root, kAXFocusedWindowAttribute))
    let main = AX.element(AX.copy(root, kAXMainWindowAttribute))
    let editing = focus.flatMap { AX.string($0, kAXSubroleAttribute) } == "AXFormulaEditingWindow"
    let window =
      (editing ? main : focus) ?? main
      ?? AX.elements(AX.copy(root, kAXWindowsAttribute)).first
    var nodes: [Node] = []
    var visited = 0
    var next = 1
    var truncated = false
    hidden = false
    cellIds = []
    tables = [:]
    if let window {
      visit(window, 0, false, started + 1.2, &nodes, &visited, &next, &truncated)
    }
    let menuBar = AX.element(AX.copy(root, kAXMenuBarAttribute))
    let menus = menuBar.map { AX.elements(AX.copy($0, kAXChildrenAttribute)) } ?? []
    var snapshot = Snapshot(
      app: app.localizedName ?? "App", bundle: app.bundleIdentifier ?? "", pid: app.processIdentifier,
      window: window.flatMap { AX.string($0, kAXTitleAttribute) } ?? (window == nil ? "" : "Untitled"),
      windowFrame: window.flatMap { AX.frame($0) }, nodes: nodes,
      menus: menus.dropFirst().compactMap { AX.string($0, kAXTitleAttribute) }, truncated: truncated,
      milliseconds: (ProcessInfo.processInfo.systemUptime - started) * 1000)
    snapshot.windowElement = window
    snapshot.hidden = hidden
    let types = app.bundleURL.flatMap { Bundle(url: $0)?.object(forInfoDictionaryKey: "CFBundleDocumentTypes") as? [[String: Any]] } ?? []
    snapshot.document = types.contains { $0["NSDocumentClass"] != nil } || !cellIds.isEmpty || window.map { AX.copy($0, kAXDocumentAttribute) != nil || AX.copy($0, kAXProxyAttribute) != nil } == true
    return snapshot
  }

  private func grid(_ row: AXUIElement, _ number: Int) -> [Node]? {
    let cells = AX.elements(AX.copy(row, kAXChildrenAttribute)).prefix(26)
    guard cells.count > 1 else { return nil }
    var nodes: [Node] = []
    for (column, cell) in cells.enumerated() {
      let a = Reader.attributes(cell)
      guard a[0] as? String == "AXCell", AX.elements(a[14]).isEmpty else { return nil }
      var node = Reader.make(cell, a, depth: 0)
      node.value = Reader.cellText(cell, a)
      node.label = String(UnicodeScalar(UInt8(65 + column))) + String(number)
      nodes.append(node)
    }
    // Counted per table, not per row: rows only one of two tables has would otherwise all seem to be the first one's.
    let owner = AX.element(AX.copy(row, kAXParentAttribute))
    var table = owner.flatMap { tables[$0] } ?? (tables.isEmpty ? "" : "t\(tables.count + 1).")
    var count = tables.count + 1
    while cellIds.contains(table + nodes[0].label) {
      count += 1
      table = "t\(count)."
    }
    if let owner, tables[owner] == nil { tables[owner] = table }
    for index in nodes.indices {
      nodes[index].table = owner
      nodes[index].id = table + nodes[index].label
      cellIds.insert(table + nodes[index].label)
    }
    return nodes
  }

  static func cellText(_ cell: AXUIElement, _ a: [CFTypeRef?]) -> String? {
    let texts: [CFTypeRef?] = [a[4], AX.copy(cell, kAXValueDescriptionAttribute), a[2], a[3]]
    for item in texts {
      let text = AX.text(item) ?? (item as? NSAttributedString)?.string ?? ""
      let plain = text.replacingOccurrences(
        of: #"(,\s*)?((column header|row header|header|footer) cell|formula result|is editing)"#, with: "", options: [.regularExpression, .caseInsensitive]
      ).trimmingCharacters(in: CharacterSet(charactersIn: ", \n"))
      if !plain.isEmpty { return plain }
    }
    return nil
  }

  static func attributes(_ element: AXUIElement) -> [CFTypeRef?] {
    var result: CFArray?
    guard
      AXUIElementCopyMultipleAttributeValues(
        element, names as CFArray, AXCopyMultipleAttributeOptions(rawValue: 0), &result) == .success,
      let list = result as? [AnyObject], list.count == names.count
    else { return Array(repeating: nil, count: names.count) }
    return list.map { value in
      if CFGetTypeID(value) == AXValueGetTypeID(), AXValueGetType(value as! AXValue) == .axError {
        return nil
      }
      return value
    }
  }

  static func role(_ raw: String?, _ subrole: String?) -> String {
    if subrole == "AXSearchField" { return "searchfield" }
    if subrole == "AXSwitch" { return "switch" }
    if subrole == "AXTabButton" { return "tab" }
    return (raw ?? "AXElement").replacingOccurrences(of: "AX", with: "").lowercased()
  }

  static func make(_ element: AXUIElement, _ a: [CFTypeRef?], depth: Int) -> Node {
    let role = role(a[0] as? String, a[1] as? String)
    let secure = (a[1] as? String) == "AXSecureTextField"
    let label =
      [a[2], a[3], a[10], a[11]].compactMap { $0 as? String }.first {
        !$0.trimmingCharacters(in: .whitespaces).isEmpty
      } ?? ""
    var states: [String] = []
    if (a[5] as? Bool) == false { states.append("disabled") }
    if (a[6] as? Bool) == true { states.append("focused") }
    if (a[7] as? Bool) == true { states.append("selected") }
    return Node(
      id: nil, role: role, label: label, value: secure ? nil : AX.text(a[4]), states: states,
      frame: AX.rect(a[8], a[9]), secure: secure, depth: depth, element: element)
  }

  public static func describe(_ element: AXUIElement) -> Node {
    make(element, attributes(element), depth: 0)
  }

  private func visit(
    _ element: AXUIElement, _ depth: Int, _ insideRow: Bool, _ deadline: TimeInterval,
    _ nodes: inout [Node], _ visited: inout Int, _ next: inout Int, _ truncated: inout Bool
  ) {
    if visited > 2500 || nodes.count > 700 || depth > 40
      || ProcessInfo.processInfo.systemUptime > deadline
    {
      truncated = true
      return
    }
    visited += 1
    let a = Reader.attributes(element)
    var node = Reader.make(element, a, depth: 0)
    if Reader.quiet.contains(node.role) { return }
    var childDepth = depth
    var inRow = insideRow
    if depth > 0 {
      let acts = Reader.interactive.contains(node.role) || ["searchfield", "tab"].contains(node.role)
      if node.role == "row", let number = Int(node.label), let cells = grid(element, number) {
        nodes += cells
        return
      }
      if node.role == "row" {
        if node.label.isEmpty { node.label = rowText(element) }
        inRow = true
      }
      let labelled = !node.label.isEmpty || !(node.value ?? "").isEmpty
      let isText = node.role == "statictext" || node.role == "heading"
      let shown =
        (acts && !(node.role == "scrollarea") && !(insideRow && node.role == "cell" && !labelled))
        || (isText && labelled && !insideRow) || (node.role == "image" && labelled && !insideRow)
        || (["group", "sheet", "dialog", "list", "outline", "table", "tabgroup", "toolbar", "webarea"]
          .contains(node.role) && labelled)
      if shown {
        if acts || node.role == "image" {
          node.id = "#\(next)"
          next += 1
        }
        node.depth = max(0, depth - 1)
        nodes.append(node)
        childDepth = depth + 1
      }
      if node.secure || isText { return }
    } else {
      childDepth = 1
    }
    let rows = AX.elements(a[12])
    let visible = AX.elements(a[13])
    let children = !rows.isEmpty ? rows : !visible.isEmpty ? visible : AX.elements(a[14])
    if node.role == "scrollarea", let frame = node.frame, frame.width * frame.height > 60_000,
      children.allSatisfy({ AX.string($0, kAXRoleAttribute) == kAXScrollBarRole })
    {
      hidden = true
    }
    for child in children {
      visit(child, childDepth, inRow, deadline, &nodes, &visited, &next, &truncated)
    }
  }

  private func rowText(_ element: AXUIElement) -> String {
    var words: [String] = []
    var queue = [(element, 0)]
    var seen = 0
    while !queue.isEmpty, seen < 24, words.count < 6 {
      let (item, depth) = queue.removeFirst()
      seen += 1
      let role = AX.string(item, kAXRoleAttribute)
      if role == "AXStaticText" || role == "AXTextField" {
        if let text = AX.string(item, kAXValueAttribute) ?? AX.string(item, kAXTitleAttribute),
          !text.isEmpty
        {
          words.append(text)
        }
      } else if depth < 5 {
        queue += AX.elements(AX.copy(item, kAXChildrenAttribute)).map { ($0, depth + 1) }
      }
    }
    return String(words.joined(separator: " · ").prefix(120))
  }

  public static func windows(_ pid: pid_t) -> [AXUIElement] {
    AX.elements(AX.copy(AXUIElementCreateApplication(pid), kAXWindowsAttribute))
  }

  public func focused(_ pid: pid_t) -> Node? {
    let root = AXUIElementCreateApplication(pid)
    return AX.element(AX.copy(root, kAXFocusedUIElementAttribute)).map { Reader.describe($0) }
  }
}
