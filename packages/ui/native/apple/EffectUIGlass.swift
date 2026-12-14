#if os(macOS)
import AppKit

/// Liquid Glass (`NSGlassEffectView`) on macOS 26, and an
/// `NSVisualEffectView` before it. React children mount in `contentView`.
final class EffectUIGlassView: NSView, EffectUIHostedView {
  private let effect: NSView
  private let content = EffectUIFlippedView()

  init() {
    #if compiler(>=6.2)
    if #available(macOS 26.0, *) {
      let glass = NSGlassEffectView()
      glass.contentView = content
      effect = glass
    } else {
      effect = Self.visualEffect(content)
    }
    #else
    effect = Self.visualEffect(content)
    #endif
    super.init(frame: .zero)
    content.autoresizingMask = [.width, .height]
    effect.autoresizingMask = [.width, .height]
    addSubview(effect)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    nil
  }

  private static func visualEffect(_ content: NSView) -> NSVisualEffectView {
    let view = NSVisualEffectView()
    view.material = .sidebar
    view.blendingMode = .behindWindow
    view.state = .followsWindowActiveState
    view.wantsLayer = true
    view.layer?.masksToBounds = true
    view.addSubview(content)
    return view
  }

  var contentView: EffectUIPlatformView? {
    content
  }

  func update(_ changed: [String: Any]) {
    let radius = changed.keys.contains("cornerRadius") ? kitNumber(changed["cornerRadius"]) ?? 0 : nil
    #if compiler(>=6.2)
    if #available(macOS 26.0, *), let glass = effect as? NSGlassEffectView {
      if let radius { glass.cornerRadius = radius }
      if changed.keys.contains("tintColor") { glass.tintColor = changed["tintColor"] as? NSColor }
      return
    }
    #endif
    guard let view = effect as? NSVisualEffectView else { return }
    if let radius { view.layer?.cornerRadius = radius }
    if changed.keys.contains("material") {
      view.material = Self.material(changed["material"] as? String)
    }
  }

  private static func material(_ name: String?) -> NSVisualEffectView.Material {
    switch name {
    case "titlebar": return .titlebar
    case "headerView": return .headerView
    case "menu": return .menu
    case "popover": return .popover
    case "sheet": return .sheet
    case "windowBackground": return .windowBackground
    case "hudWindow": return .hudWindow
    case "fullScreenUI": return .fullScreenUI
    case "toolTip": return .toolTip
    case "contentBackground": return .contentBackground
    case "underWindowBackground": return .underWindowBackground
    case "underPageBackground": return .underPageBackground
    case "selection": return .selection
    default: return .sidebar
    }
  }
}

/// A view React lays out from its top-left corner.
final class EffectUIFlippedView: NSView {
  override var isFlipped: Bool {
    true
  }
}
#else
import UIKit

/// Liquid Glass (`UIGlassEffect`) on iOS 26, and a `UIBlurEffect` before
/// it. React children mount in the effect view's `contentView`.
final class EffectUIGlassView: UIView, EffectUIHostedView {
  private let effect = UIVisualEffectView(effect: nil)
  private var tint: UIColor?
  private var material: UIBlurEffect.Style = .systemMaterial

  init() {
    super.init(frame: .zero)
    effect.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    effect.clipsToBounds = true
    effect.layer.cornerCurve = .continuous
    addSubview(effect)
    applyEffect()
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    nil
  }

  var contentView: EffectUIPlatformView? {
    effect.contentView
  }

  func update(_ changed: [String: Any]) {
    if changed.keys.contains("cornerRadius") {
      effect.layer.cornerRadius = kitNumber(changed["cornerRadius"]) ?? 0
    }
    guard changed.keys.contains("tintColor") || changed.keys.contains("material") else { return }
    if changed.keys.contains("tintColor") { tint = changed["tintColor"] as? UIColor }
    if changed.keys.contains("material") { material = Self.material(changed["material"] as? String) }
    applyEffect()
  }

  private func applyEffect() {
    #if compiler(>=6.2)
    if #available(iOS 26.0, *) {
      let glass = UIGlassEffect()
      glass.tintColor = tint
      effect.effect = glass
      return
    }
    #endif
    effect.effect = UIBlurEffect(style: material)
  }

  private static func material(_ name: String?) -> UIBlurEffect.Style {
    switch name {
    case "ultraThin": return .systemUltraThinMaterial
    case "thin": return .systemThinMaterial
    case "thick": return .systemThickMaterial
    case "chrome": return .systemChromeMaterial
    default: return .systemMaterial
    }
  }
}
#endif
