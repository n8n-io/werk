import AppKit
import ControlCore

if CommandLine.arguments.contains("--alone") {
  guard Caller.path(getppid()) == Caller.path(getpid()) else {
    Caller.fail("n8n Werk Control only runs from n8n Werk.")
  }
} else {
  guard Caller.isWerk(getppid()) else { Caller.fail("n8n Werk Control only runs from n8n Werk.") }
  Caller.relaunchAlone()
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let session = Session()
session.werk = CommandLine.arguments.last.flatMap { pid_t($0) } ?? 0
let highlight = Highlight()
session.highlight = { frame in DispatchQueue.main.async { highlight.show(frame) } }

var lastEscape: TimeInterval = 0
let watched: NSEvent.EventTypeMask = [.keyDown, .leftMouseDown, .rightMouseDown]
let monitor = NSEvent.addGlobalMonitorForEvents(matching: watched) { event in
  guard event.cgEvent?.getIntegerValueField(.eventSourceUserData) != Executor.mark else { return }
  session.input.touch()
  guard event.type == .keyDown, event.keyCode == 53 else { return }
  if event.timestamp - lastEscape < 1 { session.input.stop() }
  lastEscape = event.timestamp
}

let (lines, feed) = AsyncStream<String>.makeStream()
Thread.detachNewThread {
  while let line = readLine() { feed.yield(line) }
  feed.finish()
}

Task {
  for await line in lines {
    guard let command = try? JSONDecoder().decode(Command.self, from: Data(line.utf8)) else { continue }
    let reply = await session.handle(command)
    guard var data = try? JSONEncoder().encode(reply) else { continue }
    data.append(0x0A)
    FileHandle.standardOutput.write(data)
  }
  exit(0)
}

app.run()
