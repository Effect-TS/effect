import EffectUINative
import UIKit

/// The app's own view, which the shared app renders with
/// `Native.hostedView("AppBadge")`: a count on a capsule. A tap sends
/// `clear`. `withAppBadge.cjs` copies it into the iOS project.
final class AppBadge: UIView, EffectUIHostedView {
  private let context: EffectUIContext
  private let label = UILabel()

  init(_ context: EffectUIContext) {
    self.context = context
    super.init(frame: .zero)
    label.font = .monospacedDigitSystemFont(ofSize: 13, weight: .semibold)
    label.textColor = .white
    label.textAlignment = .center
    addSubview(label)
    isAccessibilityElement = true
    accessibilityTraits = .button
    addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(tapped)))
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    nil
  }

  func update(_ changed: [String: Any]) {
    if changed.keys.contains("count") {
      let count = (changed["count"] as? NSNumber)?.intValue ?? 0
      label.text = String(count)
      accessibilityLabel = "\(count) tasks, clear"
    }
    if changed.keys.contains("badgeColor") { backgroundColor = changed["badgeColor"] as? UIColor }
  }

  override var intrinsicContentSize: CGSize {
    let text = label.intrinsicContentSize
    return CGSize(width: max(text.width + 16, text.height + 8), height: text.height + 8)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    layer.cornerRadius = bounds.height / 2
    label.frame = bounds
  }

  @objc private func tapped() {
    context.emit("clear")
  }
}
