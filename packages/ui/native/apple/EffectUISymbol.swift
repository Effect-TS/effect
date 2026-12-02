#if os(macOS)
import AppKit

/// An SF Symbol at its own size. Clicks pass through to the element.
final class EffectUISymbolView: NSImageView, EffectUIHostedView {
  private var props: [String: Any] = [:]
  // Holds the Android `fallback`, which iOS and macOS don't show.
  private let fallback = EffectUIPlatformView()

  var contentView: EffectUIPlatformView? {
    fallback
  }

  init() {
    super.init(frame: .zero)
    fallback.isHidden = true
    addSubview(fallback)
    imageScaling = .scaleNone
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    nil
  }

  func update(_ changed: [String: Any]) {
    props.merge(changed) { $1 }
    let label = props["accessibilityLabel"] as? String
    let configuration = NSImage.SymbolConfiguration(
      pointSize: kitNumber(props["size"]) ?? NSFont.systemFontSize,
      weight: kitSymbolWeight(props["weight"])
    )
    image = (props["name"] as? String)
      .flatMap { NSImage(systemSymbolName: $0, accessibilityDescription: label) }?
      .withSymbolConfiguration(configuration)
    contentTintColor = props["tintColor"] as? NSColor
  }

  override func hitTest(_ point: NSPoint) -> NSView? {
    nil
  }
}
#else
import UIKit

/// An SF Symbol at its own size. Touches pass through to the element.
final class EffectUISymbolView: UIImageView, EffectUIHostedView {
  private var props: [String: Any] = [:]
  // Holds the Android `fallback`, which iOS and macOS don't show.
  private let fallback = EffectUIPlatformView()

  var contentView: EffectUIPlatformView? {
    fallback
  }

  init() {
    super.init(frame: .zero)
    fallback.isHidden = true
    addSubview(fallback)
    contentMode = .center
    tintColor = .label
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    nil
  }

  func update(_ changed: [String: Any]) {
    props.merge(changed) { $1 }
    let configuration = UIImage.SymbolConfiguration(
      pointSize: kitNumber(props["size"]) ?? UIFont.preferredFont(forTextStyle: .body).pointSize,
      weight: kitSymbolWeight(props["weight"])
    )
    image = (props["name"] as? String).flatMap { UIImage(systemName: $0, withConfiguration: configuration) }
    tintColor = props["tintColor"] as? UIColor ?? .label
    accessibilityLabel = props["accessibilityLabel"] as? String
    isAccessibilityElement = accessibilityLabel != nil
  }
}
#endif
