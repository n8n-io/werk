import ControlCore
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

var mine = window("com.apple.iWork.Numbers")
mine.window = "Family budget"
mine.document = true
let edit = Step(op: "type", target: "B3", text: "450")
check("a document that was already open is left alone", Policy.guardsDocument(edit, in: mine, already: ["0 Family budget"], request: "track my costs"))
check("naming it lets it be changed", !Policy.guardsDocument(edit, in: mine, already: ["0 Family budget"], request: "set food to 450 in my family budget"))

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
