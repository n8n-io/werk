import AppKit

final class Highlight {
  private let window: NSWindow
  private var hiding: DispatchWorkItem?

  init() {
    window = NSWindow(contentRect: .zero, styleMask: .borderless, backing: .buffered, defer: true)
    window.level = .statusBar
    window.isOpaque = false
    window.backgroundColor = .clear
    window.ignoresMouseEvents = true
    window.isReleasedWhenClosed = false
    window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient]
    let view = NSView()
    view.wantsLayer = true
    view.layer?.borderWidth = 2.5
    view.layer?.cornerRadius = 7
    view.layer?.borderColor = NSColor.controlAccentColor.cgColor
    view.layer?.backgroundColor = NSColor.controlAccentColor.withAlphaComponent(0.1).cgColor
    window.contentView = view
  }

  func show(_ frame: CGRect?) {
    hiding?.cancel()
    guard let frame, frame.width > 1, frame.height > 1, let main = NSScreen.screens.first else { return hide() }
    let flipped = CGRect(
      x: frame.minX, y: main.frame.maxY - frame.maxY, width: frame.width, height: frame.height)
    window.setFrame(flipped.insetBy(dx: -4, dy: -4), display: true)
    window.orderFrontRegardless()
    let work = DispatchWorkItem { [weak self] in self?.hide() }
    hiding = work
    DispatchQueue.main.asyncAfter(deadline: .now() + 1.6, execute: work)
  }

  func hide() { window.orderOut(nil) }
}
