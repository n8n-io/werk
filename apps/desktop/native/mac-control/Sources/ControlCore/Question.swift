import ApplicationServices
import Foundation

/// What the person is asked to allow: one step, in one window, as that window looked then. A yes counts only while all
/// of it is still so. Two conversations can both have a “Send” button, and the words alone don't tell them apart.
public struct Question {
  public let id: String
  let what: String
  let step: Step
  let pid: pid_t
  let bundle: String
  let window: String
  let windowElement: AXUIElement?
  /// The control and what is around it. Ids are numbered anew on every look, so they don't count.
  let target: [String]
  /// What is written in the window's fields, which is what a send button would send.
  let written: [String]
  /// What is picked in lists, such as the conversation that is open.
  let picked: [String]
  let lines: Set<String>

  /// Messages arrive and clocks move on while someone thinks about their answer.
  static let alike = 0.85

  public init(_ what: String, _ step: Step, in snapshot: Snapshot) {
    id = UUID().uuidString
    self.what = what
    self.step = Step(op: step.op, text: step.text)
    pid = snapshot.pid
    bundle = snapshot.bundle
    window = snapshot.window
    windowElement = snapshot.windowElement
    let texts = snapshot.nodes.map(Question.text)
    if let at = snapshot.nodes.firstIndex(where: { !step.target.isEmpty && $0.id == step.target }) {
      // Up to three on each side say which row a button is in. Past a field is something else, such as the messages.
      func near(_ places: some Sequence<Int>) -> [String] {
        var found: [String] = []
        for place in places {
          found.append(texts[place])
          if Policy.fields.contains(snapshot.nodes[place].role) { break }
        }
        return found
      }
      target =
        [texts[at]] + near((max(0, at - 3)..<at).reversed()) + ["—"]
        + near((at + 1)..<max(at + 1, min(texts.count, at + 4)))
    } else {
      target = []
    }
    written = snapshot.nodes.filter { Policy.fields.contains($0.role) && !$0.secure }.map { $0.value ?? "" }
    picked = snapshot.nodes.filter { $0.states.contains("selected") }.map(Question.text)
    lines = Set(texts)
  }

  static func text(_ node: Node) -> String {
    node.secure ? node.role : [node.role, node.label, node.value ?? ""].joined(separator: "\n")
  }

  public func isStill(_ now: Question) -> Bool {
    guard what == now.what, step == now.step, pid == now.pid, bundle == now.bundle, window == now.window, target == now.target,
      written == now.written, picked == now.picked
    else { return false }
    switch (windowElement, now.windowElement) {
    case (nil, nil): break
    case (let a?, let b?): if !CFEqual(a, b) { return false }
    default: return false
    }
    let all = lines.union(now.lines).count
    return all == 0 || Double(lines.intersection(now.lines).count) / Double(all) >= Question.alike
  }
}

/// A step turned out to need a yes only once it was under way.
struct NeedsYes: Error { let what: String }
