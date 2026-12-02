#if os(macOS)
import AppKit
#else
import UIKit
#endif

/// A determinate progress indicator from 0 to 1: a bar (`NSProgressIndicator`
/// or `UIProgressView`), or a ring around a pie that fills clockwise from 12
/// o'clock. Clicks and touches pass through to the element. `tintColor` colours
/// the circle and the iOS bar; AppKit has no tint for `NSProgressIndicator`.
final class EffectUIProgressView: EffectUIPlatformView, EffectUIHostedView {
  #if os(macOS)
  private let bar = NSProgressIndicator()
  #else
  private let bar = UIProgressView(progressViewStyle: .default)
  #endif
  private let ring = CAShapeLayer()
  private let pie = CAShapeLayer()
  private var value: CGFloat = 0
  private var tint: KitColor?
  private var circle = false

  init() {
    super.init(frame: .zero)
    #if os(macOS)
    wantsLayer = true
    bar.style = .bar
    bar.isIndeterminate = false
    bar.minValue = 0
    bar.maxValue = 1
    layer?.addSublayer(ring)
    layer?.addSublayer(pie)
    #else
    bar.autoresizingMask = [.flexibleWidth]
    layer.addSublayer(ring)
    layer.addSublayer(pie)
    isUserInteractionEnabled = false
    #endif
    ring.fillColor = nil
    addSubview(bar)
    apply()
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    nil
  }

  func update(_ changed: [String: Any]) {
    if changed.keys.contains("value") { value = min(max(kitNumber(changed["value"]) ?? 0, 0), 1) }
    if changed.keys.contains("tintColor") { tint = changed["tintColor"] as? KitColor }
    if changed.keys.contains("shape") { circle = changed["shape"] as? String == "circle" }
    apply()
  }

  override var intrinsicContentSize: CGSize {
    #if os(macOS)
    let side: CGFloat = 16
    #else
    let side: CGFloat = 20
    #endif
    return circle ? CGSize(width: side, height: side) : CGSize(width: -1, height: bar.intrinsicContentSize.height)
  }

  private func apply() {
    bar.isHidden = circle
    ring.isHidden = !circle
    pie.isHidden = !circle
    #if os(macOS)
    bar.doubleValue = Double(value)
    setAccessibilityElement(true)
    setAccessibilityRole(.progressIndicator)
    setAccessibilityValue(NSNumber(value: Double(value)))
    #else
    bar.progress = Float(value)
    bar.progressTintColor = tint
    isAccessibilityElement = true
    accessibilityTraits = .updatesFrequently
    accessibilityValue = "\(Int((value * 100).rounded()))%"
    #endif
    drawCircle()
  }

  #if os(macOS)
  override func hitTest(_ point: NSPoint) -> NSView? {
    nil
  }

  override func setFrameSize(_ newSize: NSSize) {
    super.setFrameSize(newSize)
    let height = bar.intrinsicContentSize.height
    bar.frame = NSRect(x: 0, y: ((newSize.height - height) / 2).rounded(), width: newSize.width, height: height)
    drawCircle()
  }

  override func viewDidChangeEffectiveAppearance() {
    super.viewDidChangeEffectiveAppearance()
    drawCircle()
  }
  #else
  override func layoutSubviews() {
    super.layoutSubviews()
    let height = bar.intrinsicContentSize.height
    bar.frame = CGRect(x: 0, y: ((bounds.height - height) / 2).rounded(), width: bounds.width, height: height)
    drawCircle()
  }

  override func tintColorDidChange() {
    super.tintColorDidChange()
    drawCircle()
  }
  #endif

  private func drawCircle() {
    guard circle else { return }
    let side = min(bounds.width, bounds.height)
    let center = CGPoint(x: bounds.midX, y: bounds.midY)
    let line = max(1.5, (side * 0.09 * 2).rounded() / 2)
    #if os(macOS)
    var color = CGColor(gray: 0, alpha: 1)
    effectiveAppearance.performAsCurrentDrawingAppearance {
      color = (tint ?? .controlAccentColor).cgColor
    }
    // Layer y grows upwards on macOS, so 12 o'clock is +90°, and clockwise.
    let start = CGFloat.pi / 2
    let end = start - 2 * .pi * value
    let clockwise = true
    #else
    let color = (tint ?? tintColor).resolvedColor(with: traitCollection).cgColor
    let start = -CGFloat.pi / 2
    let end = start + 2 * .pi * value
    let clockwise = false
    #endif
    ring.frame = bounds
    pie.frame = bounds
    ring.lineWidth = line
    ring.strokeColor = color
    ring.path = CGPath(
      ellipseIn: bounds.insetBy(dx: (bounds.width - side + line) / 2, dy: (bounds.height - side + line) / 2),
      transform: nil
    )
    pie.fillColor = color
    let path = CGMutablePath()
    let radius = side / 2 - line * 2.2
    if value >= 1 {
      path.addEllipse(in: CGRect(x: center.x - radius, y: center.y - radius, width: radius * 2, height: radius * 2))
    } else if value > 0 {
      path.move(to: center)
      path.addArc(center: center, radius: radius, startAngle: start, endAngle: end, clockwise: clockwise)
      path.closeSubpath()
    }
    pie.path = path
  }
}
