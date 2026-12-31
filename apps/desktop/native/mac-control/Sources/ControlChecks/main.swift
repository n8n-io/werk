import ControlCore
import CoreGraphics
import Foundation

var failed = 0
func check(_ name: String, _ ok: Bool) {
  if !ok {
    failed += 1
    print("FAIL  " + name)
  }
}

func window(_ bundle: String, _ nodes: [Node] = []) -> Snapshot {
  Snapshot(app: "App", bundle: bundle, window: "Main", nodes: nodes)
}
func asks(_ decision: Decision) -> Bool { if case .ask = decision { return true } else { return false } }
func refuses(_ decision: Decision) -> Bool { if case .refuse = decision { return true } else { return false } }

let send = Node(id: "#1", role: "button", label: "Send now")
let bold = Node(id: "#2", role: "button", label: "Bold")
let secret = Node(id: "#3", role: "textfield", label: "Password", value: "hunter2", secure: true)
let notes = window("com.apple.Notes", [send, bold, secret])

check("a send button asks first", asks(Policy.decide(Step(op: "press", target: "#1"), in: notes)))
check("a harmless button runs", Policy.decide(Step(op: "press", target: "#2"), in: notes) == .allow)
check("any step can be marked risky", asks(Policy.decide(Step(op: "press", target: "#2", commits: true), in: notes)))
check("a password field is refused", refuses(Policy.decide(Step(op: "set_text", target: "#3", text: "x"), in: notes)))
check("typing in a focused password field is refused", refuses(Policy.decide(Step(op: "type", text: "x"), in: notes, focused: secret)))
check("a password never reaches the model", !notes.render().contains("hunter2"))
for bundle in ["com.apple.Terminal", "com.apple.systempreferences", "com.riqwan.rokura", "com.anthropic.claudefordesktop", "com.bitwarden.desktop"] {
  check("\(bundle) is never read or used", refuses(Policy.decide(Step(op: "type", text: "ls"), in: window(bundle))))
}
check("return in Slack asks", asks(Policy.decide(Step(op: "key", text: "Enter"), in: window("com.tinyspeck.slackmacgap"))))
check("system shortcuts are refused", refuses(Policy.decide(Step(op: "key", text: "Shift+Command+Q"), in: notes)))
check("a yes can't allow one either", refuses(Policy.decide(Step(op: "key", text: "Shift+Command+Q", commits: true), in: notes)))
check("an id with words behind it is no id", Step(op: "press", target: "#1 Bold").repaired.target != "#1")

let field = Node(id: "#4", role: "textarea", label: "Comment")
let web = window("org.mozilla.firefox", [bold, field])
check("typing with nothing selected is refused", refuses(Policy.decide(Step(op: "type", text: "SHOULD"), in: web)))
check("typing with a button selected is refused", refuses(Policy.decide(Step(op: "type", text: "SHOULD"), in: web, focused: bold)))
check("a loose letter is refused", refuses(Policy.decide(Step(op: "key", text: "e"), in: web)))
check("typing in a field runs", Policy.decide(Step(op: "type", target: "#4", text: "Hi"), in: web) == .allow)
check("typing in the selected field runs", Policy.decide(Step(op: "type", text: "Hi"), in: web, focused: field) == .allow)
check("a shortcut still runs", Policy.decide(Step(op: "key", text: "cmd+n"), in: web) == .allow)

// A yes is for one step in one conversation, as it looked when it was asked for.
func chat(_ name: String, draft: String = "On my way", new: [String] = [], window title: String = "Chat") -> Snapshot {
  let people = ["Ana", "Ben", "Cleo", "Dev", "Edda", "Finn"].map {
    Node(id: nil, role: "row", label: $0, states: $0 == name ? ["selected"] : [])
  }
  let said = ((1...12).map { "\(name) said thing \($0)" } + new).map { Node(id: nil, role: "text", label: $0) }
  var seen = window("net.whatsapp.WhatsApp", people + said + [
    Node(id: "#8", role: "textarea", label: "Message", value: draft), Node(id: "#9", role: "button", label: "Send"),
  ])
  seen.window = title
  return seen
}
let press = Step(op: "press", target: "#9")
func still(_ now: Snapshot, _ step: Step = press, _ what: String = "Press “Send”") -> Bool {
  Question("Press “Send”", press, in: chat("Ana")).isStill(Question(what, step, in: now))
}
check("a yes counts while nothing changed", still(chat("Ana")))
check("a new message doesn't undo the question", still(chat("Ana", new: ["Where are you?"])))
check("a yes doesn't count in another conversation", !still(chat("Ben")))
check("a yes doesn't count for another text", !still(chat("Ana", draft: "Never mind")))
check("a yes doesn't count in another window", !still(chat("Ana", window: "Chat 2")))
check("a yes doesn't count for another step", !still(chat("Ana"), Step(op: "press", target: "#8")))
check("a yes doesn't count for another risk", !still(chat("Ana"), press, "Press “Send” (this may submit it)"))
func files(_ names: [String]) -> Snapshot {
  window("com.example.files", names.flatMap { [Node(id: nil, role: "text", label: $0), Node(id: "#\($0)", role: "button", label: "Delete")] })
}
func deleting(_ target: String, _ names: [String]) -> Question {
  Question("Press “Delete”", Step(op: "press", target: target), in: files(names))
}
let names = ["a", "b", "c", "d"]
check("a yes stays with its row", deleting("#b", names).isStill(deleting("#b", names)))
check("a yes doesn't move to another row", !deleting("#b", names).isStill(deleting("#c", names)))
check("a yes doesn't follow a list that moved", !deleting("#b", names).isStill(deleting("#c", ["b", "a", "c", "d"])))
var elsewhere = chat("Ana")
elsewhere.pid = 7
check("a yes doesn't count in another app", !still(elsewhere))

let slack = window("com.tinyspeck.slackmacgap", [field])
let long = "Hi all\nThe build is green"
check("typing several lines in a chat app asks", asks(Policy.decide(Step(op: "type", target: "#4", text: long), in: slack)))
if case .ask(let what) = Policy.decide(Step(op: "set_text", target: "#4", text: long, commits: true), in: slack) {
  check("one yes covers filling it in and sending it", what.contains("may send"))
}
check("return in an app nobody knows asks", asks(Policy.decide(Step(op: "key", text: "return"), in: window("com.example.beeper"), focused: field)))
check("return in Notes is a new line", Policy.decide(Step(op: "type", target: "#4", text: long), in: window("com.apple.Notes", [field])) == .allow)

let sheets = window("com.apple.Numbers", ["B2", "t2.B2", "t2.B9", "t3.C4", "t4.C4"].map { Node(id: $0, role: "cell", label: String($0.split(separator: ".").last!)) })
check("a cell is found in its own table", sheets.node("t2.B2")?.id == "t2.B2" && sheets.node("B2")?.id == "B2")
check("a cell only one table has needs no table", sheets.node("B9")?.id == "t2.B9")
check("a cell two tables have is not guessed", sheets.node("C4") == nil)
check("cells are named with what they held", Cell.list([Cell("B2", "500"), Cell("B3", nil)]) == "B2 (“500”), B3 (was empty)")
check("a long list of cells is cut short", Cell.list((1...10).map { Cell("A\($0)", "x") }).hasSuffix("and 2 more"))

let front: [[String: Any]] = [(42, 0), (7, 0), (9, 100)].map { pid, x in
  [
    kCGWindowOwnerPID as String: pid_t(pid), kCGWindowAlpha as String: 1.0,
    kCGWindowBounds as String: CGRect(x: x, y: 0, width: 200, height: 100).dictionaryRepresentation,
  ]
}
check("the window in front owns a click", Executor.owner(of: CGPoint(x: 50, y: 50), in: front, besides: 1) == 42)
check("the helper's own outline doesn't", Executor.owner(of: CGPoint(x: 50, y: 50), in: front, besides: 42) == 7)
check("a point without a window has no owner", Executor.owner(of: CGPoint(x: 900, y: 50), in: front, besides: 1) == nil)

let halted = Executor(reader: Reader(), stopped: { true })
for step in [Step(op: "key", text: "a"), Step(op: "type", text: "Hi"), Step(op: "open_app", text: "Notes"), Step(op: "menu", text: "File > New")] {
  var refused = false
  do { _ = try await halted.run(step, notes) } catch { refused = "\(error.localizedDescription)".contains("stopped") }
  check("\(step.op) does nothing once stopped", refused)
}
let session = Session()
session.input.stop()
var reply = Command(id: 1, method: "act")
reply.op = "press"
reply.target = "#1"
check("a stopped session doesn't act", await session.handle(reply).ok == false)

let packing = (1...30).map { "- Thing number \($0) to pack" }.joined(separator: "\n")
let page = window("com.apple.TextEdit", [Node(id: "#1", role: "textarea", label: "", value: packing)])
func rewrites(_ text: String) -> Decision { Policy.decide(Step(op: "set_text", target: "#1", text: text), in: page) }
check("adding to a text runs", rewrites(packing + "\n- Sunscreen") == .allow)
check("changing one line of a text runs", rewrites(packing.replacingOccurrences(of: "number 3 ", with: "three ")) == .allow)
check("losing the text asks", asks(rewrites("- Sunscreen")))
check("losing the end of a text asks", asks(rewrites(String(packing.prefix(400)))))
let lines = packing.components(separatedBy: "\n")
check("forgetting the last two lines asks", asks(rewrites(lines.dropLast(2).joined(separator: "\n"))))
check("forgetting them while adding others asks", asks(rewrites((["- Hat", "- Map"] + lines.dropLast(2)).joined(separator: "\n"))))
let paragraph = String(repeating: "A long sentence about the plan. ", count: 30)
let essay = window("com.apple.TextEdit", [Node(id: "#1", role: "textarea", label: "", value: paragraph)])
check("rewriting one long paragraph asks", asks(Policy.decide(Step(op: "set_text", target: "#1", text: "Short."), in: essay)))

let book = String(repeating: "Say \"hi\" to C:\\new. ", count: 700)
let volume = window("com.apple.TextEdit", ["#1", "#2", "#3", "#4"].map { Node(id: $0, role: "textarea", label: "", value: book) } + [bold])
check("a text shown in part is never replaced as a whole", refuses(Policy.decide(Step(op: "set_text", target: "#1", text: book + "x", commits: true), in: volume)))
check("a text shown in part says so", volume.render().contains("[only the first 6000 of \(book.count) characters]"))
check("adding to its end still runs", Policy.decide(Step(op: "type", target: "#1", text: "The end"), in: volume) == .allow)
check("a window full of text fits a plan, with its buttons", volume.render().count < 20_000 && volume.render().contains("Bold"))
check("quotes and backslashes are shown as they are", volume.render().contains(#"Say \"hi\" to C:\\new."#))
check("a long text is read to its end", page.render().contains("number 30"))

var mine = window("com.apple.iWork.Numbers")
mine.window = "Family budget"
mine.document = true
let edit = Step(op: "type", target: "B3", text: "450")
check("a document that was already open is left alone", Policy.guardsDocument(edit, in: mine, wasOpen: true, request: "track my costs"))
check("naming it lets it be changed", !Policy.guardsDocument(edit, in: mine, wasOpen: true, request: "set food to 450 in my family budget"))

let mac = ["Google Chrome", "Terminal", "System Settings", "Zed", "Zen", "Notes", "Photos", "Photo Booth", "Bitwarden", "Mail"]
  .map { InstalledApp(name: $0, bundle: $0) }
for (request, wanted) in [
  ("open terminal", "Terminal"), ("Open Chrome.", "Google Chrome"), ("can you open up settings please?", "System Settings"),
  ("switch to zed", "Zed"), ("launch bit warden", "Bitwarden"), ("open photo", "Photos"),
  ("open mail and write to Priya", nil), ("open a new document", nil),
] as [(String, String?)] {
  check("“\(request)”", Apps.wanted(request, in: mac)?.name == wanted)
}

print(failed == 0 ? "All checks passed" : "\(failed) checks failed")
exit(failed == 0 ? 0 : 1)
