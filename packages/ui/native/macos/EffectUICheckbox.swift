import AppKit

/// The AppKit checkbox behind `Switch` with `appearance: "checkbox"`. A
/// click toggles it at once, as `RCTSwitch` does, and `setValue` puts it
/// back when the app rejects the change.
final class EffectUICheckboxView: NSButton, EffectUIHostedView {
  private let context: EffectUIContext

  init(_ context: EffectUIContext) {
    self.context = context
    super.init(frame: .zero)
    setButtonType(.switch)
    title = ""
    target = self
    action = #selector(toggled)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    nil
  }

  func update(_ changed: [String: Any]) {
    if changed.keys.contains("value") { state = kitBool(changed["value"]) ? .on : .off }
    if changed.keys.contains("disabled") { isEnabled = !kitBool(changed["disabled"]) }
    if changed.keys.contains("accessibilityLabel") {
      setAccessibilityLabel(changed["accessibilityLabel"] as? String)
    }
  }

  func command(_ name: String, _ args: [Any]) {
    if name == "setValue" { state = kitBool(args.first) ? .on : .off }
  }

  @objc private func toggled() {
    context.emit("change", ["value": state == .on])
  }
}
