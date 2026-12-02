#if os(macOS)
import AppKit

/// An `NSButton` with an SF Symbol, a label, or both. Its bezel is Liquid
/// Glass on macOS 26, which `tintColor` tints, and none when `bezel` is
/// `"plain"`.
final class EffectUIButtonView: NSButton, EffectUIHostedView {
  private let context: EffectUIContext
  private var props: [String: Any] = [:]
  // Holds the Android `fallback`, which iOS and macOS don't show.
  private let fallback = EffectUIPlatformView()

  var contentView: EffectUIPlatformView? {
    fallback
  }

  init(_ context: EffectUIContext) {
    self.context = context
    super.init(frame: .zero)
    fallback.isHidden = true
    addSubview(fallback)
    setButtonType(.momentaryPushIn)
    title = ""
    target = self
    action = #selector(activated)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    nil
  }

  func update(_ changed: [String: Any]) {
    props.merge(changed) { $1 }
    let label = props["label"] as? String
    let description = props["accessibilityLabel"] as? String ?? label
    let tint = props["tintColor"] as? NSColor
    let plain = props["bezel"] as? String == "plain"
    image = (props["symbol"] as? String).flatMap {
      NSImage(systemSymbolName: $0, accessibilityDescription: description)
    }
    title = label ?? ""
    imagePosition = label == nil ? .imageOnly : image == nil ? .noImage : .imageLeading
    controlSize = kitControlSize(props["size"])
    isBordered = !plain
    contentTintColor = plain ? tint ?? .secondaryLabelColor : nil
    bezelColor = plain ? nil : tint
    if !plain {
      bezelStyle = label == nil ? .circular : .push
      #if compiler(>=6.2)
      if #available(macOS 26.0, *) {
        bezelStyle = .glass
        borderShape = label == nil ? .circle : .capsule
      }
      #endif
    }
    setAccessibilityLabel(description)
    toolTip = label == nil ? description : nil
    isEnabled = !kitBool(props["disabled"])
  }

  @objc private func activated() {
    context.emit("activate")
  }
}
#else
import UIKit

/// A `UIButton` with an SF Symbol, a label, or both. Its background is
/// Liquid Glass on iOS 26, tinted by `tintColor`, and none when `bezel` is
/// `"plain"`.
final class EffectUIButtonView: UIButton, EffectUIHostedView {
  private let context: EffectUIContext
  private var props: [String: Any] = [:]
  // Holds the Android `fallback`, which iOS and macOS don't show.
  private let fallback = EffectUIPlatformView()

  var contentView: EffectUIPlatformView? {
    fallback
  }

  init(_ context: EffectUIContext) {
    self.context = context
    super.init(frame: .zero)
    fallback.isHidden = true
    addSubview(fallback)
    addTarget(self, action: #selector(activated), for: .primaryActionTriggered)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    nil
  }

  func update(_ changed: [String: Any]) {
    props.merge(changed) { $1 }
    let label = props["label"] as? String
    let tint = props["tintColor"] as? UIColor
    var configuration: UIButton.Configuration
    if props["bezel"] as? String == "plain" {
      configuration = .plain()
      configuration.baseForegroundColor = tint
    } else {
      configuration = tint == nil ? .gray() : .filled()
      #if compiler(>=6.2)
      if #available(iOS 26.0, *) {
        configuration = tint == nil ? .glass() : .prominentGlass()
      }
      #endif
      tintColor = tint
    }
    configuration.image = (props["symbol"] as? String).flatMap { UIImage(systemName: $0) }
    configuration.title = label
    configuration.imagePadding = 6
    configuration.cornerStyle = .capsule
    switch props["size"] as? String {
    case "small": configuration.buttonSize = .small
    case "large": configuration.buttonSize = .large
    default: configuration.buttonSize = .medium
    }
    self.configuration = configuration
    accessibilityLabel = props["accessibilityLabel"] as? String ?? label
    isEnabled = !kitBool(props["disabled"])
  }

  @objc private func activated() {
    context.emit("activate")
  }
}
#endif
