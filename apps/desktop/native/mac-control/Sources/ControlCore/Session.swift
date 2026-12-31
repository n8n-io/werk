import AppKit
import ApplicationServices

/// One line from n8n Werk: what to do, with only the fields that need it.
public struct Command: Decodable {
  public var id: Int
  public var method: String
  public var text: String?
  public var op: String?
  public var target: String?
  public var risky: Bool?
  public var confirmed: Bool?
  /// The question the yes answers.
  public var question: String?

  public init(id: Int, method: String) {
    self.id = id
    self.method = method
  }
}

public struct Reply: Encodable {
  public var id: Int
  public var ok = true
  public var note = ""
  public var changed = false
  public var needsYes: String?
  public var question: String?
  public var stopped = false
  public var trusted: Bool?
  public var text: String?
  public var names: [String]?

  public init(id: Int) { self.id = id }
}

public final class UserInput {
  private let lock = NSLock()
  private var last: TimeInterval = 0
  private var halted = false

  public init() {}
  public func touch() { lock.withLock { last = ProcessInfo.processInfo.systemUptime } }
  public var active: Bool { lock.withLock { ProcessInfo.processInfo.systemUptime - last < 0.8 } }
  public func stop() { lock.withLock { halted = true } }
  public func resume() { lock.withLock { halted = false } }
  public var stopped: Bool { lock.withLock { halted } }
}

/// The eyes and hands n8n Werk uses in other apps. It decides nothing about what to do, only what is never allowed.
public final class Session {
  public let input = UserInput()
  public var highlight: (CGRect?) -> Void = { _ in }
  /// n8n Werk's own process: a development build doesn't carry its bundle identifier.
  public var werk: pid_t = 0
  private let reader = Reader()
  private lazy var executor = Executor(reader: reader, stopped: { [input] in input.stopped })
  private var question: Question?
  private var snapshot: Snapshot?
  private var asked = ""
  private var ours: Set<AXUIElement> = []
  /// Windows that were open before the request. Not kept by title: macOS renames new documents and some have none.
  private var already: Set<AXUIElement> = []
  /// Every window that was open before some work began and that voice didn't make, also the one in front: that is the one
  /// they mean, but what it holds is still theirs.
  private var theirs: Set<AXUIElement> = []

  public init() {}

  public func handle(_ command: Command) async -> Reply {
    var reply = Reply(id: command.id)
    do {
      switch command.method {
      case "status": break
      case "trust":
        AXIsProcessTrustedWithOptions(
          [kAXTrustedCheckOptionPrompt.takeUnretainedValue(): true] as CFDictionary)
      case "open":
        // Every request starts here, and stopping the one before is over by then.
        input.resume()
        reply.text = try await openIfAsked(command.text ?? "")
      case "start": try await start(command.text ?? "", &reply)
      case "look":
        try halt()
        let seen = try current()
        snapshot = seen
        reply.text = seen.render()
      case "act": try await act(command, &reply)
      case "finish": finish()
      default: throw ControlError("There is no method \(command.method).")
      }
    } catch {
      reply.ok = false
      reply.note = error.localizedDescription
      reply.stopped = input.stopped
    }
    reply.trusted = AXIsProcessTrusted()
    return reply
  }

  private func halt() throws {
    if input.stopped { throw ControlError("The person stopped it.") }
  }

  /// Opens the app when the whole request is "open X", and says its name; nil when there is more to it.
  private func openIfAsked(_ request: String) async throws -> String? {
    guard let app = Apps.wanted(request) else { return nil }
    _ = try await executor.open(app)
    return app.name
  }

  /// The app the person was in: starting voice brings n8n Werk to the front, over it.
  private func behindWerk() -> InstalledApp? {
    guard NSWorkspace.shared.frontmostApplication?.processIdentifier == werk else { return nil }
    let listed =
      CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
      as? [[String: Any]] ?? []
    for window in listed where window[kCGWindowLayer as String] as? Int == 0 {
      guard let pid = window[kCGWindowOwnerPID as String] as? pid_t, pid != werk,
        let app = NSRunningApplication(processIdentifier: pid), app.activationPolicy == .regular,
        let name = app.localizedName, let bundle = app.bundleIdentifier
      else { continue }
      return Policy.blockedReason(bundle) == nil 
        ? InstalledApp(name: name, bundle: bundle, url: app.bundleURL) : nil
    }
    return nil
  }

  private func start(_ request: String, _ reply: inout Reply) async throws {
    guard AXIsProcessTrusted() else {
      throw ControlError("Accessibility is turned off for n8n Werk Control.")
    }
    asked = request
    if let app = behindWerk() { _ = try await executor.open(app) }
    let running = NSWorkspace.shared.runningApplications.filter {
      $0.activationPolicy == .regular && Policy.blockedReason($0.bundleIdentifier ?? "") == nil
    }
    already = Set(
      running.flatMap { Reader.windows($0.processIdentifier) })
    theirs.formUnion(already.subtracting(ours))
    if let front = (try? current())?.windowElement { already.remove(front) }
    already.subtract(ours)
    reply.names = Apps.all.map {
      Policy.blockedReason($0.bundle) == nil ? $0.name : $0.name + " (open only)"
    }
  }

  private func finish() {
    highlight(nil)
    if let last = try? current(), last.document, let window = last.windowElement, !already.contains(window) {
      ours.insert(window)
    }
  }

  private func current() throws -> Snapshot {
    guard let app = NSWorkspace.shared.frontmostApplication else { throw ControlError("No app is in front.") }
    let bundle = app.processIdentifier == werk ? "com.riqwan.rokura" : app.bundleIdentifier ?? ""
    guard let why = Policy.blockedReason(bundle) else { return try reader.read(app) }
    return Snapshot(
      app: app.localizedName ?? "App", bundle: bundle, window: "",
      nodes: [
        Node(id: nil, role: "note", label: "This is \(why). It can be opened, but not read or used here.")
      ])
  }

  /// The plan was made for the window in the snapshot. Guards against changing the wrong document rely on it too.
  private func sameWindow(_ step: Step, _ snapshot: Snapshot) throws {
    if !["open_app", "wait"].contains(step.op), !executor.inFront(snapshot) {
      throw ControlError("Another window came to the front. Look at it first.")
    }
  }

  /// Whether the person said yes to exactly this. Otherwise the reply asks, under the same id for as long as nothing about
  /// it changed. The window is read again for it: they may have opened something else since it was last looked at.
  private func answered(
    _ command: Command, _ step: Step, _ snapshot: Snapshot, _ what: String, _ reply: inout Reply
  ) throws -> Bool {
    let seen = try current()
    try sameWindow(step, seen)
    var here = step
    if let element = snapshot.node(step.target)?.element {
      guard let node = seen.nodes.first(where: { $0.element.map { CFEqual($0, element) } ?? false }) else {
        throw ControlError("That control is no longer there.")
      }
      here.target = node.id ?? ""
    }
    let now = Question(what, here, in: seen)
    let open = question.flatMap { $0.isStill(now) ? $0 : nil }
    if command.confirmed == true, let open, command.question == open.id {
      question = nil
      return true
    }
    question = open ?? now
    highlight(snapshot.node(step.target)?.frame)
    reply.ok = false
    reply.note = "it needs a yes from the user"
    reply.needsYes = what
    reply.question = question?.id
    return false
  }

  static let ops = [
    "go": "open_app", "press": "press", "fill": "set_text", "type": "type", "key": "key",
    "menubar": "menu", "scroll": "scroll", "wait": "wait", "point": "point",
  ]

  private func act(_ command: Command, _ reply: inout Reply) async throws {
    guard let snapshot, let op = Session.ops[command.op ?? ""] else {
      throw ControlError("There is no step \(command.op ?? "").")
    }
    var step = Step(
      op: op, target: command.target ?? "", text: command.text ?? "", commits: command.risky ?? false
    ).repaired
    if step.op == "press", snapshot.node(step.target)?.role == "row" { step.op = "select" }
    try halt()
    while input.active {
      try await Task.sleep(nanoseconds: 120_000_000)
      try halt()
    }
    // After the wait: that is when people switch to something else.
    try sameWindow(step, snapshot)
    if step.op != "open_app", !step.target.isEmpty, snapshot.node(step.target) == nil {
      throw ControlError("There is no control \(step.target) in this window. Look at it again.")
    }
    let wasOpen = snapshot.windowElement.map { already.contains($0) } ?? false
    let isTheirs = snapshot.windowElement.map { theirs.contains($0) } ?? true
    if Policy.guardsDocument(step, in: snapshot, wasOpen: wasOpen, request: asked) {
      throw ControlError(
        "“\(snapshot.window)” was already open and they didn't mention it, so it stays as it is. Make a new document.")
    }
    let focused = ["type", "key"].contains(step.op) ? reader.focused(snapshot.pid) : nil
    var confirmed = false
    switch Policy.decide(step, in: snapshot, focused: focused) {
    case .refuse(let why): throw ControlError(why)
    case .ask(let what):
      guard try answered(command, step, snapshot, what, &reply) else { return }
      confirmed = true
    case .allow: break
    }
    highlight(snapshot.node(step.target)?.frame)
    let outcome: Outcome
    do {
      outcome = try await executor.run(step, snapshot, confirmed: confirmed, theirs: isTheirs)
    } catch let more as NeedsYes {
      guard try answered(command, step, snapshot, more.what, &reply) else { return }
      outcome = try await executor.run(step, snapshot, confirmed: true, theirs: isTheirs)
    }
    switch outcome {
    case .done(let note): reply.note = note
    case .refresh(let note):
      reply.note = note
      reply.changed = true
    case .picture: break
    }
    // A shortcut or button can bring up another window. The steps after it were planned without seeing that one.
    if step.op != "open_app", !executor.inFront(snapshot) {
      reply.note += ", and another window is in front now"
      reply.changed = true
    }
  }
}
