#if os(macOS)
import AppKit
#else
import UIKit
#endif
import SwiftUI

#if os(macOS)
/// `NSView` on macOS and `UIView` on iOS.
public typealias EffectUIPlatformView = NSView
#else
/// `NSView` on macOS and `UIView` on iOS.
public typealias EffectUIPlatformView = UIView
#endif

/// A native view that JS renders by name with `Native.hostedView`.
///
/// The view fills its element, padding included. Each axis the element's
/// style leaves `auto` takes the view's `intrinsicContentSize`, which the
/// host reads after every `update(_:)`. Call `EffectUIContext.invalidateSize()`
/// when it changes at any other time.
@MainActor
public protocol EffectUIHostedView: EffectUIPlatformView {
  /// Applies the props that changed, on the main thread.
  ///
  /// The first call has every prop the element sets. A removed prop arrives as
  /// `NSNull`. A prop named `color` or ending in `Color` arrives as an
  /// `NSColor` or `UIColor`, and the others as JSON values (`NSNumber`,
  /// `NSString`, arrays and dictionaries).
  func update(_ changed: [String: Any])

  /// The view the element's React children mount in. Defaults to `nil`,
  /// which draws them above the hosted view.
  ///
  /// It should hold only those children, as the host inserts each at its
  /// index among the subviews. React lays them out from the element's
  /// top-left corner, so the view should fill the hosted view. On macOS it
  /// must be flipped (`isFlipped` returns `true`).
  var contentView: EffectUIPlatformView? { get }

  /// Runs a command JS sends with `Native.Host`'s `command`, on the main
  /// thread. `args` holds JSON values. Does nothing by default.
  func command(_ name: String, _ args: [Any])
}

public extension EffectUIHostedView {
  var contentView: EffectUIPlatformView? {
    nil
  }

  func command(_ name: String, _ args: [Any]) {}
}

/// Emits events and requests size updates for a hosted element.
@MainActor
public final class EffectUIContext {
  private let send: (String, [String: Any]) -> Void
  private let resize: () -> Void

  init(emit: @escaping (String, [String: Any]) -> Void, invalidateSize: @escaping () -> Void) {
    send = emit
    resize = invalidateSize
  }

  /// Fires the handler bound to `name`. Payload values must be JSON-compatible.
  public func emit(_ name: String, _ payload: [String: Any] = [:]) {
    send(name, payload)
  }

  /// Rereads `intrinsicContentSize` and updates layout if the size changed.
  /// Explicit style dimensions still take precedence.
  public func invalidateSize() {
    resize()
  }
}

/// Registers native views that JS renders with `Native.hostedView`.
@MainActor
public enum EffectUI {
  static var views: [String: (EffectUIContext) -> any EffectUIHostedView] = [:]

  /// Registers `make` to create the view for each element named `name`.
  ///
  /// Register each name once, before React Native starts. `props` lists the
  /// props passed to `update(_:)`. View names starting with `RCT` are rejected.
  ///
  /// ```swift
  /// EffectUI.register("AppCheckbox", props: ["checked", "label"]) { ctx in
  ///   CheckboxView(ctx)
  /// }
  /// ```
  public static func register(
    _ name: String,
    props: [String] = [],
    make: @escaping @MainActor (EffectUIContext) -> any EffectUIHostedView
  ) {
    // Fabric strips this prefix from JS view names.
    precondition(!name.hasPrefix("RCT"), "EffectUI.register: \(name) can't start with RCT")
    precondition(views[name] == nil, "EffectUI.register: \(name) is already registered")
    guard let host = NSClassFromString("EffectUIHostComponentView") as? _EffectUIHostInstaller.Type else {
      preconditionFailure("EffectUI.register: the EffectUINative pod has no EffectUIHostComponentView")
    }
    views[name] = make
    host.install(name, props: props)
  }

  /// Registers a SwiftUI view. `content` runs again with all of the
  /// element's current props whenever one changes.
  ///
  /// ```swift
  /// EffectUI.register("AppBadge", props: ["count"]) { props, ctx in
  ///   Text("\(props["count"] as? Int ?? 0)").padding(4)
  /// }
  /// ```
  public static func register<Content: View>(
    _ name: String,
    props: [String] = [],
    content: @escaping @MainActor (_ props: [String: Any], _ context: EffectUIContext) -> Content
  ) {
    register(name, props: props) { context in
      EffectUISwiftUIView(context: context, content: content)
    }
  }
}

final class EffectUISwiftUIView<Content: View>: EffectUIPlatformView, EffectUIHostedView {
  private let content: (_ props: [String: Any], _ context: EffectUIContext) -> Content
  private let context: EffectUIContext
  private var props: [String: Any] = [:]
  #if os(macOS)
  private let hosting: NSHostingView<Content>
  #else
  private let hosting: UIHostingController<Content>
  #endif

  init(
    context: EffectUIContext,
    content: @escaping (_ props: [String: Any], _ context: EffectUIContext) -> Content
  ) {
    self.content = content
    self.context = context
    #if os(macOS)
    hosting = NSHostingView(rootView: content([:], context))
    super.init(frame: .zero)
    hosting.autoresizingMask = [.width, .height]
    addSubview(hosting)
    #else
    hosting = UIHostingController(rootView: content([:], context))
    super.init(frame: .zero)
    if #available(iOS 16.0, *) {
      hosting.sizingOptions = .intrinsicContentSize
    }
    if #available(iOS 16.4, *) {
      hosting.safeAreaRegions = []
    }
    hosting.view.backgroundColor = .clear
    hosting.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    addSubview(hosting.view)
    #endif
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    nil
  }

  func update(_ changed: [String: Any]) {
    for (name, value) in changed {
      props[name] = value is NSNull ? nil : value
    }
    hosting.rootView = content(props, context)
  }

  override var intrinsicContentSize: CGSize {
    #if os(macOS)
    return hosting.intrinsicContentSize
    #else
    if #available(iOS 16.0, *) {
      return hosting.view.intrinsicContentSize
    }
    let unbounded = CGFloat.greatestFiniteMagnitude
    return hosting.sizeThatFits(in: CGSize(width: unbounded, height: unbounded))
    #endif
  }
}

/// Internal bridge for installing Fabric component views.
@objc(EffectUIHostInstaller)
public protocol _EffectUIHostInstaller {
  @objc(installName:props:)
  static func install(_ name: String, props: [String])
}

/// Internal bridge from Fabric to a registered Swift view.
@objc(EffectUIHostSlot)
@MainActor
public final class _EffectUIHostSlot: NSObject {
  private let hosted: any EffectUIHostedView

  // The host's subclass for `name` exists only once `register` added it.
  @objc public init(
    name: String,
    emit: @escaping (String, [String: Any]) -> Void,
    invalidateSize: @escaping () -> Void
  ) {
    hosted = EffectUI.views[name]!(EffectUIContext(emit: emit, invalidateSize: invalidateSize))
    super.init()
  }

  @objc public var view: EffectUIPlatformView {
    hosted
  }

  @objc public var contentView: EffectUIPlatformView? {
    hosted.contentView
  }

  @objc public func update(_ changed: [String: Any]) {
    hosted.update(changed)
  }

  @objc(command:args:) public func command(_ name: String, args: [Any]) {
    hosted.command(name, args)
  }
}
