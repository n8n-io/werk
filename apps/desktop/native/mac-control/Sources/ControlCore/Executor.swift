import AppKit
import ApplicationServices
import Carbon.HIToolbox
import ScreenCaptureKit

public enum Outcome {
  case done(String)
  case refresh(String)
  case picture(Data)
}

public final class Executor {
  public static let mark: Int64 = 0x4C49_5645
  static let keyCodes: [String: Int] = [
    "return": kVK_Return, "tab": kVK_Tab, "space": kVK_Space, "delete": kVK_Delete, "esc": kVK_Escape,
    "up": kVK_UpArrow, "down": kVK_DownArrow, "left": kVK_LeftArrow, "right": kVK_RightArrow,
    "home": kVK_Home, "end": kVK_End, "pageup": kVK_PageUp, "pagedown": kVK_PageDown,
    "a": kVK_ANSI_A, "b": kVK_ANSI_B, "c": kVK_ANSI_C, "d": kVK_ANSI_D, "e": kVK_ANSI_E,
    "f": kVK_ANSI_F, "g": kVK_ANSI_G, "h": kVK_ANSI_H, "i": kVK_ANSI_I, "j": kVK_ANSI_J,
    "k": kVK_ANSI_K, "l": kVK_ANSI_L, "m": kVK_ANSI_M, "n": kVK_ANSI_N, "o": kVK_ANSI_O,
    "p": kVK_ANSI_P, "q": kVK_ANSI_Q, "r": kVK_ANSI_R, "s": kVK_ANSI_S, "t": kVK_ANSI_T,
    "u": kVK_ANSI_U, "v": kVK_ANSI_V, "w": kVK_ANSI_W, "x": kVK_ANSI_X, "y": kVK_ANSI_Y,
    "z": kVK_ANSI_Z, "0": kVK_ANSI_0, "1": kVK_ANSI_1, "2": kVK_ANSI_2, "3": kVK_ANSI_3,
    "4": kVK_ANSI_4, "5": kVK_ANSI_5, "6": kVK_ANSI_6, "7": kVK_ANSI_7, "8": kVK_ANSI_8,
    "9": kVK_ANSI_9, ",": kVK_ANSI_Comma, ".": kVK_ANSI_Period, "/": kVK_ANSI_Slash,
    "-": kVK_ANSI_Minus, "=": kVK_ANSI_Equal, "[": kVK_ANSI_LeftBracket, "]": kVK_ANSI_RightBracket,
  ]

  let source = CGEventSource(stateID: .privateState)
  let reader: Reader
  /// Turns true when the person stopped the work. Asked before every key, click and change, so a long fill ends midway.
  let stopped: () -> Bool
  public init(reader: Reader, stopped: @escaping () -> Bool = { false }) {
    self.reader = reader
    self.stopped = stopped
  }

  func proceed() throws {
    if stopped() { throw ControlError("The person stopped it.") }
  }

  /// Whether the window a step was planned on is still the one in front. A cell being edited has a window of its own.
  func inFront(_ snapshot: Snapshot) -> Bool {
    guard NSWorkspace.shared.frontmostApplication?.processIdentifier == snapshot.pid else { return false }
    let root = AXUIElementCreateApplication(snapshot.pid)
    let window =
      AX.element(AX.copy(root, kAXFocusedWindowAttribute)) ?? AX.element(AX.copy(root, kAXMainWindowAttribute))
    guard let meant = snapshot.windowElement, let window else { return true }
    return CFEqual(meant, window) || AX.string(window, kAXSubroleAttribute) == "AXFormulaEditingWindow"
  }

  /// Keys go wherever the focus is by now. People, shortcuts and Tab all move it, so this is asked before every piece.
  func landing(_ snapshot: Snapshot) throws {
    try proceed()
    guard inFront(snapshot) else { throw ControlError("Another window came to the front, so it stopped there.") }
    let root = AXUIElementCreateApplication(snapshot.pid)
    if let field = AX.element(AX.copy(root, kAXFocusedUIElementAttribute)), Reader.describe(field).secure {
      throw ControlError("A password field has the cursor. Passwords are for them to type.")
    }
  }

  /// `theirs` is a document that was open before the work began, so what it holds is not ours to replace.
  public func run(_ step: Step, _ snapshot: Snapshot, confirmed: Bool = false, theirs: Bool = false) async throws
    -> Outcome
  {
    try proceed()
    let node = try target(step, snapshot)
    if let node, node.gridRow != nil, ["press", "select", "focus"].contains(step.op) {
      try await settle(node, false, snapshot)
      return .done("\(node.label) is selected")
    }
    switch step.op {
    case "open_app":
      return .refresh(try await open(step.text))
    case "press":
      try press(node!, snapshot)
      await pause(90)
      return .done("pressed")
    case "select":
      try select(node!, snapshot)
      await pause(90)
      return .done("selected")
    case "focus":
      try focus(node!, snapshot)
      return .done("focused")
    case "set_text":
      if node!.gridRow != nil { return try await fill(step.text, node!, snapshot, asks: theirs && !confirmed) }
      return try await setText(node!, step.text, snapshot, confirmed)
    case "type":
      if let start = cell(node, snapshot) {
        return try await fill(step.text, start, snapshot, asks: theirs && !confirmed)
      }
      if let node {
        try focus(node, snapshot)
        if node.role == "textarea", let element = node.element, let text = AX.string(element, kAXValueAttribute) {
          var end = CFRange(location: text.utf16.count, length: 0)
          if let range = AXValueCreate(.cfRange, &end) {
            AXUIElementSetAttributeValue(element, kAXSelectedTextRangeAttribute as CFString, range)
          }
        }
      }
      try replaces(step, snapshot, confirmed)
      return try await type(step.text, snapshot)
    case "key":
      try replaces(step, snapshot, confirmed)
      try key(step.text, snapshot)
      await pause(90)
      return .done("pressed")
    case "menu":
      try menu(step.text, snapshot.pid)
      await pause(140)
      return .done("chosen")
    case "scroll":
      try scroll(step.text, node, snapshot)
      await pause(120)
      return .refresh("scrolled")
    case "look":
      return .picture(try await picture(snapshot))
    case "click_at":
      try click(try point(step.text, snapshot), snapshot)
      await pause(120)
      return .refresh("clicked")
    case "wait":
      await pause(500)
      return .refresh("waited")
    default:
      return .done("shown")
    }
  }

  func pause(_ milliseconds: UInt64) async {
    try? await Task.sleep(nanoseconds: milliseconds * 1_000_000)
  }

  func target(_ step: Step, _ snapshot: Snapshot) throws -> Node? {
    let needed = ["press", "select", "focus", "set_text", "point"].contains(step.op)
    if step.target.isEmpty {
      if needed { throw ControlError("\(step.op) needs a control id.") }
      return nil
    }
    guard let node = snapshot.node(step.target), let element = node.element else {
      throw ControlError("There is no control \(step.target) in this window.")
    }
    var raw: CFTypeRef?
    let status = AXUIElementCopyAttributeValue(element, kAXRoleAttribute as CFString, &raw)
    guard status == .success else { throw ControlError("Control \(step.target) is no longer there.") }
    let now = Reader.describe(element)
    if !["row", "cell"].contains(node.role), !node.label.isEmpty, now.label != node.label {
      throw ControlError("Control \(step.target) changed from “\(node.label)” to “\(now.label)”.")
    }
    if now.states.contains("disabled") { throw ControlError("“\(node.label)” is turned off right now.") }
    return node
  }

  func open(_ name: String) async throws -> String {
    guard let app = Apps.find(name) else { throw ControlError("No app called “\(name)” is installed.") }
    return try await open(app)
  }

  func open(_ wanted: InstalledApp) async throws -> String {
    guard let url = wanted.url else { throw ControlError("\(wanted.name) could not be found on this Mac.") }
    let why = Policy.blockedReason(wanted.bundle)
    let old = NSRunningApplication.runningApplications(withBundleIdentifier: wanted.bundle).first
      .flatMap { Reader.windows($0.processIdentifier).first }
      .map { AX.string($0, kAXTitleAttribute) ?? "Untitled" }
    let options = NSWorkspace.OpenConfiguration()
    options.activates = true
    let app: NSRunningApplication
    do { app = try await NSWorkspace.shared.openApplication(at: url, configuration: options) } catch {
      throw ControlError("macOS couldn't open \(wanted.name). \(error.localizedDescription)")
    }
    let root = AXUIElementCreateApplication(app.processIdentifier)
    func inFront() -> Bool {
      NSWorkspace.shared.frontmostApplication?.processIdentifier == app.processIdentifier
    }
    for round in 0..<100 where !inFront() {
      try proceed()
      if round > 0, round % 10 == 0 {
        app.activate()
        AXUIElementSetAttributeValue(root, kAXFrontmostAttribute as CFString, kCFBooleanTrue)
      }
      try Task.checkCancellation()
      await pause(50)
    }
    guard inFront() else { throw ControlError("\(wanted.name) started, but it didn't come to the front.") }
    if let why { return "opened. It is \(why), so the rest is up to the person" }
    for _ in 0..<40 where Reader.windows(app.processIdentifier).isEmpty { await pause(50) }
    return old.map { "opened. Its window “\($0)” was already there" } ?? "opened"
  }

  func press(_ node: Node, _ snapshot: Snapshot) throws {
    if node.gridRow != nil, (AX.copy(node.element!, kAXSelectedAttribute) as? Bool) == true { return }
    try proceed()
    let status = AXUIElementPerformAction(node.element!, kAXPressAction as CFString)
    if status == .success || status == .cannotComplete { return }
    guard let frame = AX.frame(node.element!), frame.width > 0 else {
      throw ControlError("“\(node.label)” can't be pressed.")
    }
    try click(CGPoint(x: frame.midX, y: frame.midY), snapshot)
  }

  func select(_ node: Node, _ snapshot: Snapshot) throws {
    try proceed()
    let element = node.element!
    if AXUIElementSetAttributeValue(element, kAXSelectedAttribute as CFString, kCFBooleanTrue) == .success,
      (AX.copy(element, kAXSelectedAttribute) as? Bool) == true
    {
      return
    }
    try press(node, snapshot)
  }

  func focus(_ node: Node, _ snapshot: Snapshot) throws {
    let element = node.element!
    AXUIElementSetAttributeValue(element, kAXFocusedAttribute as CFString, kCFBooleanTrue)
    if (AX.copy(element, kAXFocusedAttribute) as? Bool) == true { return }
    try press(node, snapshot)
  }

  /// Typing, deleting and pasting take the place of whatever is selected, which can be a whole document.
  func replaces(_ step: Step, _ snapshot: Snapshot, _ confirmed: Bool) throws {
    let keys = Policy.normalise(step.text)
    guard !confirmed, step.op == "type" || ["delete", "cmd+x", "cmd+v"].contains(keys) || keys.count == 1 else { return }
    let root = AXUIElementCreateApplication(snapshot.pid)
    guard let field = AX.element(AX.copy(root, kAXFocusedUIElementAttribute)),
      let picked = AX.string(field, kAXSelectedTextAttribute), picked.count > 400
    else { return }
    throw NeedsYes(what: "Replace the text that is selected")
  }

  /// Changes only the part that differs, so the rest keeps its formatting and can't be changed by mistake.
  func change(_ element: AXUIElement, from old: String, to new: String) -> Bool {
    let (a, b) = (Array(old.utf16), Array(new.utf16))
    var start = 0
    while start < min(a.count, b.count), a[start] == b[start] { start += 1 }
    var end = 0
    while end < min(a.count, b.count) - start, a[a.count - 1 - end] == b[b.count - 1 - end] { end += 1 }
    if start > 0, UTF16.isLeadSurrogate(a[start - 1]) { start -= 1 }
    if end > 0, UTF16.isTrailSurrogate(a[a.count - end]) { end -= 1 }
    var range = CFRange(location: start, length: a.count - start - end)
    let words = String(decoding: b[start..<(b.count - end)], as: UTF16.self)
    guard let place = AXValueCreate(.cfRange, &range),
      AXUIElementSetAttributeValue(element, kAXSelectedTextRangeAttribute as CFString, place) == .success
    else { return false }
    return AXUIElementSetAttributeValue(element, kAXSelectedTextAttribute as CFString, words as CFString) == .success
  }

  func setText(_ node: Node, _ text: String, _ snapshot: Snapshot, _ confirmed: Bool) async throws -> Outcome {
    let element = node.element!
    let old = AX.string(element, kAXValueAttribute) ?? ""
    if node.role == "textarea", old != node.value ?? "" {
      throw ControlError("The text changed since it was read. Look at it again.")
    }
    AXUIElementSetAttributeValue(element, kAXFocusedAttribute as CFString, kCFBooleanTrue)
    if node.role == "textarea", !old.isEmpty, change(element, from: old, to: text) {
      await pause(40)
      if AX.string(element, kAXValueAttribute) == text { return .done("changed and checked") }
    }
    try proceed()
    AXUIElementSetAttributeValue(element, kAXValueAttribute as CFString, text as CFString)
    await pause(40)
    if AX.string(element, kAXValueAttribute) == text { return .done("filled and checked") }
    // The app wants it typed instead, and then every line break is a Return, which may send what is there so far.
    let typing = Step(op: "type", target: node.id ?? "", text: text)
    switch Policy.decide(typing, in: snapshot, focused: node) {
    case .refuse(let why): throw ControlError(why)
    case .ask(let what) where !confirmed: throw NeedsYes(what: what)
    case .ask, .allow: break
    }
    try focus(node, snapshot)
    try key("cmd+a", snapshot)
    return try await type(text, snapshot)
  }

  func insert(_ text: String, _ snapshot: Snapshot) async throws {
    var units = Array(text.utf16)[...]
    while !units.isEmpty {
      try landing(snapshot)
      var size = min(18, units.count)
      if size < units.count, UTF16.isLeadSurrogate(units[units.startIndex + size - 1]) { size -= 1 }
      let chunk = Array(units.prefix(size))
      units = units.dropFirst(size)
      for down in [true, false] {
        guard let event = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: down) else {
          throw ControlError("macOS refused a typing event.")
        }
        event.flags = []
        event.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: chunk)
        event.setIntegerValueField(.eventSourceUserData, value: Executor.mark)
        event.postToPid(snapshot.pid)
      }
      await pause(4)
    }
  }

  func type(_ text: String, _ snapshot: Snapshot) async throws -> Outcome {
    let root = AXUIElementCreateApplication(snapshot.pid)
    let field = AX.element(AX.copy(root, kAXFocusedUIElementAttribute))
    let lines = text.components(separatedBy: "\n")
    for (index, line) in lines.enumerated() {
      if index > 0 { try key("return", snapshot) }
      for (column, part) in line.components(separatedBy: "\t").enumerated() {
        if column > 0 {
          try key("tab", snapshot)
          // The app moves the cursor a moment later, and what it lands in decides whether typing goes on.
          await pause(60)
        }
        try await insert(part, snapshot)
      }
    }
    guard let field else { return .done("typed, not confirmed") }
    let sample = lines.last { !$0.trimmingCharacters(in: .whitespaces).isEmpty } ?? ""
    for _ in 0..<12 {
      await pause(35)
      guard let value = AX.string(field, kAXValueAttribute) else { break }
      if value.contains(sample) { return .done("typed and checked") }
    }
    return .refresh("typed, but the text could not be confirmed. Check the window before typing again")
  }

  func cell(_ target: Node?, _ snapshot: Snapshot) -> Node? {
    if let target { return target.gridRow == nil ? nil : target }
    return snapshot.nodes.first {
      guard $0.gridRow != nil, let element = $0.element else { return false }
      return (AX.copy(element, kAXSelectedAttribute) as? Bool) == true
    }
  }

  func matches(_ shown: String, _ value: String) -> Bool {
    if value.hasPrefix("=") { return !shown.isEmpty }
    func plain(_ text: String) -> String { text.lowercased().filter { $0.isLetter || $0.isNumber } }
    let (a, b) = (plain(shown), plain(value))
    return a == b || (Double(b) != nil && a.hasPrefix(b) && a.dropFirst(b.count).allSatisfy { $0 == "0" })
  }

  func settle(_ cell: Node, _ clicking: Bool, _ snapshot: Snapshot) async throws {
    let element = cell.element!
    let root = AXUIElementCreateApplication(snapshot.pid)
    guard let frame = AX.frame(element) else { throw ControlError("Cell \(cell.label) is out of view.") }
    func typing() -> (field: Bool, here: Bool) {
      guard let focus = AX.element(AX.copy(root, kAXFocusedUIElementAttribute)) else { return (false, false) }
      let node = Reader.describe(focus)
      let field = ["textarea", "textfield", "searchfield", "combobox"].contains(node.role)
      let window = AX.element(AX.copy(focus, kAXWindowAttribute)).flatMap { AX.string($0, kAXSubroleAttribute) }
      let over = node.frame.map { $0.intersects(frame.insetBy(dx: 2, dy: 2)) } ?? false
      return (field, over || window == "AXFormulaEditingWindow")
    }
    if typing().field {
      try key("esc", snapshot)
      await pause(40)
    }
    // A cell can say it is selected while the keyboard is still in another table. A click brings it over.
    func hasKeyboard() -> Bool? { cell.table.flatMap { AX.copy($0, kAXFocusedAttribute) as? Bool } }
    if !clicking { try select(cell, snapshot) }
    await pause(30)
    var state = typing()
    if clicking || (state.field && !state.here) || (!state.field && hasKeyboard() != true) {
      try click(CGPoint(x: frame.midX, y: frame.midY), snapshot)
      await pause(90)
      state = typing()
    }
    if state.field && !state.here { throw ControlError("Cell \(cell.label) would not take the cursor.") }
    if state.field {
      try key("esc", snapshot)
      await pause(40)
    }
    for _ in 0..<5 where hasKeyboard() == false { await pause(40) }
    if hasKeyboard() == false { throw ControlError("Cell \(cell.label) would not take the cursor, so nothing was typed.") }
  }

  static func same(_ a: AXUIElement?, _ b: AXUIElement?) -> Bool {
    guard let a, let b else { return a == nil && b == nil }
    return CFEqual(a, b)
  }

  func enter(_ cell: Node, _ clicking: Bool, _ snapshot: Snapshot, touching: () -> Void) async throws {
    try await settle(cell, clicking, snapshot)
    touching()
    if !(cell.value ?? "").isEmpty || Reader.cellText(cell.element!, Reader.attributes(cell.element!)) != nil {
      try key("delete", snapshot)
      await pause(40)
    }
  }

  func fill(_ text: String, _ start: Node, _ snapshot: Snapshot, asks: Bool) async throws -> Outcome {
    guard let app = NSRunningApplication(processIdentifier: snapshot.pid), let first = start.gridRow,
      let letter = start.label.utf8.first
    else { throw ControlError("The sheet is no longer open.") }
    var sheet = snapshot
    var values: [(place: String, value: String)] = []
    for (down, line) in text.components(separatedBy: "\n").enumerated() {
      for (across, value) in line.components(separatedBy: "\t").enumerated() where !value.isEmpty {
        guard Int(letter) + across <= 90 else { throw ControlError("The table is wider than column Z.") }
        values.append((String(UnicodeScalar(letter + UInt8(across))) + String(first + down), value))
      }
    }
    func find(_ place: String) -> Node? {
      sheet.nodes.first { $0.gridRow != nil && $0.label == place && Executor.same($0.table, start.table) }
    }
    // Someone may add a table or a row meanwhile. The first cell has to be the same one, in the same place and table.
    func refresh() throws {
      sheet = try reader.read(app)
      guard Executor.same(find(start.label)?.element, start.element) else {
        throw ControlError("The table changed in the meantime, so it stopped there. Look at it again.")
      }
    }
    if asks {
      // The sheet may have changed since the step was planned.
      try refresh()
      let lost = values.map { Cell($0.place, find($0.place)?.value) }.filter { cell in
        !cell.was.isEmpty && !values.contains { $0.place == cell.place && matches(cell.was, $0.value) && !$0.value.hasPrefix("=") }
      }
      if !lost.isEmpty { throw NeedsYes(what: "Replace what is in \(Cell.list(lost))") }
    }
    var touched: [Cell] = []
    func write(_ place: String, _ value: String, _ clicking: Bool) async throws {
      var node = find(place)
      if node.flatMap({ AX.string($0.element!, kAXRoleAttribute) }) == nil {
        try refresh()
        node = find(place)
      }
      guard let node else { throw ControlError("The sheet has no cell \(place) yet.") }
      try await enter(node, clicking, sheet) {
        if !touched.contains(where: { $0.place == place }) { touched.append(Cell(place, node.value)) }
      }
      try await insert(value, snapshot)
      await pause(value.hasPrefix("=") ? 120 : 15)
      try key("return", snapshot)
      await pause(40)
    }
    do {
      for (place, value) in values { try await write(place, value, false) }
      await pause(150)
      try refresh()
      let again = values.filter { !matches(find($0.place)?.value ?? "", $0.value) }
      if !again.isEmpty {
        for (place, value) in again { try await write(place, value, true) }
        await pause(200)
        try refresh()
      }
    } catch {
      // It stays the way it is: stopped means nothing more is typed. What was there is said, so it can be put back.
      // A cell being written when it was stopped can't be read yet. Otherwise the sheet itself says what changed.
      if !stopped(), (try? refresh()) != nil {
        touched.removeAll { Cell($0.place, find($0.place)?.value).was == $0.was }
      }
      guard !touched.isEmpty else { throw error }
      throw ControlError("\(error.localizedDescription) Changed before that: \(Cell.list(touched)).")
    }
    var wrong: [String] = []
    var formulas: [String] = []
    for (place, value) in values {
      let shown = find(place)?.value ?? ""
      if value.hasPrefix("=") {
        formulas.append("\(place) shows “\(shown)”")
      } else if !matches(shown, value) {
        wrong.append("\(place) shows “\(shown)” instead of “\(value)”")
      }
    }
    let whole = values.count == 1 ? "\(values[0].place) is now “\(find(values[0].place)?.value ?? "")”" : "filled \(values.first?.place ?? "nothing") to \(values.last?.place ?? "nothing") and checked them"
    let note = wrong.isEmpty ? whole : "filled, but " + wrong.prefix(8).joined(separator: ", ")
    return .refresh(([note] + formulas).joined(separator: ". "))
  }

  func key(_ keys: String, _ snapshot: Snapshot) throws {
    try landing(snapshot)
    let parts = Policy.normalise(keys).split(separator: "+").map(String.init)
    guard let name = parts.last, let code = Executor.keyCodes[name] else {
      throw ControlError("“\(keys)” isn't a key n8n Werk knows.")
    }
    var flags: CGEventFlags = []
    if parts.contains("cmd") { flags.insert(.maskCommand) }
    if parts.contains("ctrl") { flags.insert(.maskControl) }
    if parts.contains("opt") { flags.insert(.maskAlternate) }
    if parts.contains("shift") { flags.insert(.maskShift) }
    for down in [true, false] {
      guard let event = CGEvent(keyboardEventSource: source, virtualKey: CGKeyCode(code), keyDown: down)
      else { throw ControlError("macOS refused a key event.") }
      event.flags = flags
      event.setIntegerValueField(.eventSourceUserData, value: Executor.mark)
      event.postToPid(snapshot.pid)
    }
  }

  func menu(_ path: String, _ pid: pid_t) throws {
    let root = AXUIElementCreateApplication(pid)
    guard let bar = AX.element(AX.copy(root, kAXMenuBarAttribute)) else {
      throw ControlError("This app has no menu bar.")
    }
    func clean(_ text: String) -> String {
      text.lowercased().replacingOccurrences(of: "…", with: "").replacingOccurrences(of: "...", with: "")
        .trimmingCharacters(in: .whitespaces)
    }
    var items = Array(AX.elements(AX.copy(bar, kAXChildrenAttribute)).dropFirst())
    let parts = path.components(separatedBy: ">").map(clean).filter { !$0.isEmpty }
    guard parts.count > 1 else { throw ControlError("A menu path looks like “File > Save”.") }
    for (index, part) in parts.enumerated() {
      guard let item = items.first(where: { clean(AX.string($0, kAXTitleAttribute) ?? "") == part }) else {
        let names = items.compactMap { AX.string($0, kAXTitleAttribute) }.filter { !$0.isEmpty }
        throw ControlError("No “\(part)” there. The choices are: \(names.prefix(40).joined(separator: ", ")).")
      }
      if index == parts.count - 1 {
        if (AX.copy(item, kAXEnabledAttribute) as? Bool) == false {
          throw ControlError("“\(path)” is turned off right now.")
        }
        try proceed()
        let status = AXUIElementPerformAction(item, kAXPressAction as CFString)
        if status != .success, status != .cannotComplete {
          throw ControlError("“\(path)” could not be chosen (\(status.rawValue)).")
        }
        return
      }
      items = AX.elements(AX.copy(item, kAXChildrenAttribute)).flatMap {
        AX.elements(AX.copy($0, kAXChildrenAttribute))
      }
    }
  }

  func scroll(_ direction: String, _ node: Node?, _ snapshot: Snapshot) throws {
    guard let frame = node?.frame ?? snapshot.windowFrame else { throw ControlError("There is nothing to scroll.") }
    let amount: Int32 = direction.lowercased().contains("up") ? 12 : -12
    guard
      let event = CGEvent(
        scrollWheelEvent2Source: source, units: .line, wheelCount: 1, wheel1: amount, wheel2: 0, wheel3: 0)
    else { throw ControlError("macOS refused a scroll event.") }
    event.location = CGPoint(x: frame.midX, y: frame.midY)
    event.setIntegerValueField(.eventSourceUserData, value: Executor.mark)
    event.postToPid(snapshot.pid)
  }

  func point(_ text: String, _ snapshot: Snapshot) throws -> CGPoint {
    let numbers = text.split(whereSeparator: { !"0123456789.".contains($0) }).compactMap { Double($0) }
    guard numbers.count == 2, numbers.allSatisfy({ (0...1000).contains($0) }), let frame = snapshot.windowFrame
    else { throw ControlError("click_at needs a point such as “500,250”.") }
    return CGPoint(
      x: frame.minX + frame.width * numbers[0] / 1000, y: frame.minY + frame.height * numbers[1] / 1000)
  }

  /// The app whose window is in front at a point, whatever this helper draws there itself.
  public static func owner(of point: CGPoint, in windows: [[String: Any]], besides own: pid_t) -> pid_t? {
    for window in windows {
      guard let pid = window[kCGWindowOwnerPID as String] as? pid_t, pid != own,
        (window[kCGWindowAlpha as String] as? Double ?? 1) > 0,
        let bounds = window[kCGWindowBounds as String] as? NSDictionary,
        let frame = CGRect(dictionaryRepresentation: bounds), frame.contains(point)
      else { continue }
      return pid
    }
    return nil
  }

  /// The app a click at a point would reach.
  func hit(_ point: CGPoint) -> pid_t? {
    var found: AXUIElement?
    var pid: pid_t = 0
    guard
      AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(point.x), Float(point.y), &found) == .success,
      let found, AXUIElementGetPid(found, &pid) == .success
    else { return nil }
    return pid
  }

  /// A click lands on whatever is on screen at that point, so the app and window it was meant for have to be there still.
  func aim(_ point: CGPoint, _ snapshot: Snapshot) throws {
    guard inFront(snapshot) else { throw ControlError("Another window came to the front, so nothing was clicked.") }
    let listed =
      CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
      as? [[String: Any]] ?? []
    // The Dock and some tools keep an invisible window over the whole screen that lets clicks through. Only what macOS
    // finds at that point tells those from a window that is really in the way.
    guard Executor.owner(of: point, in: listed, besides: getpid()) == snapshot.pid || hit(point) == snapshot.pid else {
      throw ControlError("Something else covers that control, so nothing was clicked.")
    }
  }

  func click(_ point: CGPoint, _ snapshot: Snapshot) throws {
    try proceed()
    try aim(point, snapshot)
    let before = CGEvent(source: nil)?.location
    for type in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
      guard
        let event = CGEvent(
          mouseEventSource: source, mouseType: type, mouseCursorPosition: point, mouseButton: .left)
      else { throw ControlError("macOS refused a click.") }
      event.setIntegerValueField(.eventSourceUserData, value: Executor.mark)
      event.post(tap: .cghidEventTap)
      usleep(12_000)
    }
    if let before { CGWarpMouseCursorPosition(before) }
  }

  func picture(_ snapshot: Snapshot) async throws -> Data {
    let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
    let windows = content.windows.filter { $0.owningApplication?.processID == snapshot.pid && $0.windowLayer == 0 }
    let best = windows.min { a, b in
      let f = snapshot.windowFrame ?? .zero
      func gap(_ r: CGRect) -> CGFloat { abs(r.minX - f.minX) + abs(r.minY - f.minY) + abs(r.width - f.width) }
      return gap(a.frame) < gap(b.frame)
    }
    guard let best else { throw ControlError("The window could not be captured.") }
    let config = SCStreamConfiguration()
    let scale = min(1, 1400 / max(best.frame.width, 1))
    config.width = Int(best.frame.width * scale)
    config.height = Int(best.frame.height * scale)
    config.showsCursor = false
    let image = try await SCScreenshotManager.captureImage(
      contentFilter: SCContentFilter(desktopIndependentWindow: best), configuration: config)
    guard
      let data = NSBitmapImageRep(cgImage: image).representation(
        using: .jpeg, properties: [.compressionFactor: 0.7])
    else { throw ControlError("The window picture could not be prepared.") }
    return data
  }
}
