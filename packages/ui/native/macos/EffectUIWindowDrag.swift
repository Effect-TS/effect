import AppKit

/// Moves the window when pressed where none of the element's children are,
/// as a title bar does. A double click follows the user's title bar setting.
final class EffectUIWindowDragView: NSView, EffectUIHostedView {
  func update(_ changed: [String: Any]) {}

  override var mouseDownCanMoveWindow: Bool {
    true
  }

  // A title bar drags an inactive window too.
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool {
    true
  }

  override func mouseDown(with event: NSEvent) {
    guard let window else { return }
    if event.clickCount == 2 {
      Self.titleBarDoubleClick(window)
    } else {
      window.performDrag(with: event)
    }
  }

  // "Double-click a window's title bar to" in System Settings. AppKit has no
  // public action for "Fill", so it zooms, as an unset value does.
  static func titleBarDoubleClick(_ window: NSWindow) {
    let defaults = UserDefaults.standard
    switch defaults.string(forKey: "AppleActionOnDoubleClick") {
    case "Minimize":
      window.performMiniaturize(nil)
    case "None":
      break
    case nil where defaults.bool(forKey: "AppleMiniaturizeOnDoubleClick"):
      window.performMiniaturize(nil)
    default:
      window.performZoom(nil)
    }
  }
}
