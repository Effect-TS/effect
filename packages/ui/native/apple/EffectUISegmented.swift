#if os(macOS)
import AppKit
#else
import UIKit
#endif

// A segment is a label, or a dictionary with `label` and `symbol`.
private func segmentParts(_ item: Any) -> (label: String, symbol: String?) {
  if let label = item as? String { return (label, nil) }
  let item = item as? [String: Any]
  return (item?["label"] as? String ?? "", item?["symbol"] as? String)
}

#if os(macOS)
/// An `NSSegmentedControl` that fills the view's width, centred in its
/// height. On macOS 26 it sits on capsule glass, which `tintColor` tints.
final class EffectUISegmentedView: NSView, EffectUIHostedView {
  private let context: EffectUIContext
  private let control = NSSegmentedControl()
  private var container: NSView
  private var momentary = false
  private var selected: Int?

  init(_ context: EffectUIContext) {
    self.context = context
    container = control
    super.init(frame: .zero)
    control.segmentDistribution = .fill
    control.target = self
    control.action = #selector(changed)
    #if compiler(>=6.2)
    if #available(macOS 26.0, *) {
      control.borderShape = .capsule
      let glass = NSGlassEffectView()
      glass.contentView = control
      container = glass
    }
    #endif
    addSubview(container)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    nil
  }

  func update(_ changed: [String: Any]) {
    if changed.keys.contains("momentary") {
      momentary = kitBool(changed["momentary"])
      control.trackingMode = momentary ? .momentary : .selectOne
    }
    if let segments = changed["segments"] as? [Any] {
      control.segmentCount = segments.count
      for (index, item) in segments.enumerated() {
        let (label, symbol) = segmentParts(item)
        let image = symbol.flatMap { NSImage(systemSymbolName: $0, accessibilityDescription: label) }
        control.setImage(image, forSegment: index)
        control.setLabel(image == nil ? label : "", forSegment: index)
        control.setToolTip(image != nil && !label.isEmpty ? label : nil, forSegment: index)
      }
    }
    if changed.keys.contains("size") { control.controlSize = kitControlSize(changed["size"]) }
    if changed.keys.contains("disabled") { control.isEnabled = !kitBool(changed["disabled"]) }
    #if compiler(>=6.2)
    if #available(macOS 26.0, *), changed.keys.contains("tintColor"), let glass = container as? NSGlassEffectView {
      glass.tintColor = changed["tintColor"] as? NSColor
    }
    #endif
    if changed.keys.contains("selected") { selected = (changed["selected"] as? NSNumber)?.intValue }
    showSelected()
    place()
  }

  func command(_ name: String, _ args: [Any]) {
    // Restores the selection after the app rejects a change.
    guard name == "setValue" else { return }
    selected = (args.first as? NSNumber)?.intValue
    showSelected()
  }

  // AppKit raises for an index past the last segment, so a selection whose
  // segment is gone is cleared.
  private func showSelected() {
    if let index = selected, !(0..<control.segmentCount).contains(index) { selected = nil }
    control.selectedSegment = momentary ? -1 : selected ?? -1
  }

  override var intrinsicContentSize: NSSize {
    control.intrinsicContentSize
  }

  override func setFrameSize(_ newSize: NSSize) {
    super.setFrameSize(newSize)
    place()
  }

  private func place() {
    let height = min(control.intrinsicContentSize.height, bounds.height)
    container.frame = NSRect(x: 0, y: ((bounds.height - height) / 2).rounded(), width: bounds.width, height: height)
    // Before macOS 26 the control is the container.
    guard container !== control else { return }
    control.frame = container.bounds
    #if compiler(>=6.2)
    if #available(macOS 26.0, *), let glass = container as? NSGlassEffectView {
      glass.cornerRadius = height / 2
    }
    #endif
  }

  @objc private func changed() {
    let index = control.selectedSegment
    if !momentary { selected = index }
    context.emit(momentary ? "activate" : "change", ["index": index])
  }
}
#else
/// A `UISegmentedControl` that fills the view's width, centred in its height.
final class EffectUISegmentedView: UIView, EffectUIHostedView {
  private let context: EffectUIContext
  private let control = UISegmentedControl()
  private var selected: Int?

  init(_ context: EffectUIContext) {
    self.context = context
    super.init(frame: .zero)
    control.addTarget(self, action: #selector(changed), for: .valueChanged)
    addSubview(control)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    nil
  }

  func update(_ changed: [String: Any]) {
    if changed.keys.contains("momentary") { control.isMomentary = kitBool(changed["momentary"]) }
    if let segments = changed["segments"] as? [Any] {
      control.removeAllSegments()
      for (index, item) in segments.enumerated() {
        let (label, symbol) = segmentParts(item)
        if let image = symbol.flatMap({ UIImage(systemName: $0) }) {
          image.accessibilityLabel = label
          control.insertSegment(with: image, at: index, animated: false)
        } else {
          control.insertSegment(withTitle: label, at: index, animated: false)
        }
      }
    }
    if changed.keys.contains("disabled") { control.isEnabled = !kitBool(changed["disabled"]) }
    if changed.keys.contains("tintColor") { control.backgroundColor = changed["tintColor"] as? UIColor }
    if changed.keys.contains("selected") { selected = (changed["selected"] as? NSNumber)?.intValue }
    showSelected()
    setNeedsLayout()
  }

  func command(_ name: String, _ args: [Any]) {
    // Restores the selection after the app rejects a change.
    guard name == "setValue" else { return }
    selected = (args.first as? NSNumber)?.intValue
    showSelected()
  }

  private func showSelected() {
    if let index = selected, !(0..<control.numberOfSegments).contains(index) { selected = nil }
    control.selectedSegmentIndex = control.isMomentary ? UISegmentedControl.noSegment
      : selected ?? UISegmentedControl.noSegment
  }

  override var intrinsicContentSize: CGSize {
    control.intrinsicContentSize
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let height = min(control.intrinsicContentSize.height, bounds.height)
    control.frame = CGRect(x: 0, y: ((bounds.height - height) / 2).rounded(), width: bounds.width, height: height)
  }

  @objc private func changed() {
    let index = control.selectedSegmentIndex
    if !control.isMomentary { selected = index }
    context.emit(control.isMomentary ? "activate" : "change", ["index": index])
  }
}
#endif
