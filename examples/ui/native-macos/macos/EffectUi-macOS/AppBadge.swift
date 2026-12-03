import AppKit
import EffectUINative

/// The app's own view, which the shared app renders with
/// `Native.hostedView("AppBadge")`: a count on a capsule. A click sends
/// `clear`.
final class AppBadge: NSView, EffectUIHostedView {
  private let context: EffectUIContext
  private let label = NSTextField(labelWithString: "")

  init(_ context: EffectUIContext) {
    self.context = context
    super.init(frame: .zero)
    wantsLayer = true
    label.font = .monospacedDigitSystemFont(ofSize: NSFont.smallSystemFontSize, weight: .semibold)
    label.textColor = .white
    label.alignment = .center
    addSubview(label)
    setAccessibilityElement(true)
    setAccessibilityRole(.button)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    nil
  }

  func update(_ changed: [String: Any]) {
    if changed.keys.contains("count") {
      let count = (changed["count"] as? NSNumber)?.intValue ?? 0
      label.stringValue = String(count)
      setAccessibilityLabel("\(count) tasks, clear")
    }
    if changed.keys.contains("badgeColor") {
      layer?.backgroundColor = (changed["badgeColor"] as? NSColor)?.cgColor
    }
  }

  override var intrinsicContentSize: NSSize {
    let text = label.intrinsicContentSize
    return NSSize(width: max(text.width + 16, text.height + 8), height: text.height + 8)
  }

  override func layout() {
    super.layout()
    layer?.cornerRadius = bounds.height / 2
    let height = label.intrinsicContentSize.height
    label.frame = NSRect(x: 0, y: ((bounds.height - height) / 2).rounded(), width: bounds.width, height: height)
  }

  override func mouseDown(with event: NSEvent) {
    context.emit("clear")
  }
}
