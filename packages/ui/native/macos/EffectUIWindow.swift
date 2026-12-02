import AppKit
import ObjectiveC
import SwiftUI

/// Opt-in macOS window configuration helpers for `@effect/ui-native` apps.
///
/// Nothing runs when the `EffectUINative` pod loads; each app opts in by calling
/// `EffectUIWindow.configure(_:backdrop:toolbar:blurOnOutsideClick:)` or using
/// the SwiftUI `.effectUIWindow(...)` modifier, and calling
/// `EffectUIWindow.transparentRoot(_:)` from `customize(_:)`.
public enum EffectUIWindow {
  /// Window backdrop rendered behind uncovered React Native content.
  public enum Backdrop: Equatable, Hashable, Sendable {
    /// Liquid Glass (`NSGlassEffectView`) on macOS 26+, falling back to an
    /// `NSVisualEffectView` with `.hudWindow` and `.behindWindow` before it.
    case glass
    /// An `NSVisualEffectView` with the given material and `.behindWindow` blending.
    case material(NSVisualEffectView.Material)
    /// No backdrop; leaves window opacity and background color untouched.
    case none
  }

  /// Title bar and toolbar style.
  public enum Toolbar: Equatable, Hashable, Sendable {
    /// Adds an empty unified `NSToolbar` and hides the title so the traffic
    /// lights align with a 52pt top row.
    case unifiedInset
    /// Leaves the title bar alone.
    case none
  }

  @MainActor private static var windowStateKey: UInt8 = 0

  /// Configures a macOS window's backdrop, toolbar, and text-field blur monitor.
  ///
  /// When `backdrop` is not `.none`, the window is made non-opaque with a clear
  /// background and the backdrop view is placed behind `window.contentView`'s
  /// subviews. Pair with `EffectUIWindow.transparentRoot(_:)` in `customize(_:)`.
  @MainActor
  public static func configure(
    _ window: NSWindow,
    backdrop: Backdrop = .none,
    toolbar: Toolbar = .none,
    blurOnOutsideClick: Bool = true
  ) {
    let state = windowState(for: window)
    applyBackdrop(backdrop, to: window, state: state)
    configureWindow(
      window,
      clearBackground: backdrop != .none,
      toolbar: toolbar,
      blurOnOutsideClick: blurOnOutsideClick,
      state: state
    )
  }

  /// Clears a React Native root view's background so the window backdrop shows
  /// where the app draws no background. Call from `customize(_:)`.
  @MainActor
  public static func transparentRoot(_ rootView: NSView) {
    if rootView.responds(to: NSSelectorFromString("setBackgroundColor:")) {
      rootView.setValue(NSColor.clear, forKey: "backgroundColor")
    } else {
      rootView.wantsLayer = true
      rootView.layer?.backgroundColor = NSColor.clear.cgColor
    }
  }

  @MainActor
  fileprivate static func configureWindow(
    _ window: NSWindow,
    clearBackground: Bool,
    toolbar: Toolbar,
    blurOnOutsideClick: Bool,
    state: WindowState? = nil
  ) {
    let resolvedState = state ?? windowState(for: window)
    if clearBackground {
      if resolvedState.savedAppearance == nil {
        resolvedState.savedAppearance = (window.isOpaque, window.backgroundColor)
      }
      window.isOpaque = false
      window.backgroundColor = .clear
    } else if let saved = resolvedState.savedAppearance {
      window.isOpaque = saved.isOpaque
      window.backgroundColor = saved.backgroundColor
      resolvedState.savedAppearance = nil
    }
    applyToolbar(toolbar, to: window)
    setBlurOnOutsideClick(blurOnOutsideClick, for: window, state: resolvedState)
  }

  @MainActor
  fileprivate static func makeBackdropView(for backdrop: Backdrop) -> NSView? {
    switch backdrop {
    case .none:
      return nil
    case .glass:
      #if compiler(>=6.2)
      if #available(macOS 26.0, *) {
        return NSGlassEffectView()
      }
      #endif
      return makeVisualEffectView(material: .hudWindow)
    case .material(let material):
      return makeVisualEffectView(material: material)
    }
  }

  @MainActor
  private static func makeVisualEffectView(material: NSVisualEffectView.Material) -> NSVisualEffectView {
    let view = NSVisualEffectView()
    view.material = material
    view.blendingMode = .behindWindow
    view.state = .followsWindowActiveState
    return view
  }

  @MainActor
  private static func applyBackdrop(
    _ backdrop: Backdrop,
    to window: NSWindow,
    state: WindowState
  ) {
    switch backdrop {
    case .none:
      state.backdropView?.removeFromSuperview()
      state.backdropView = nil
      state.backdropKind = nil
    case .glass, .material:
      guard let contentView = window.contentView else { return }
      if state.backdropKind == backdrop, let existing = state.backdropView, existing.superview === contentView {
        return
      }
      if case .material(let material) = backdrop,
        let existing = state.backdropView as? NSVisualEffectView,
        existing.superview === contentView
      {
        existing.material = material
        state.backdropKind = backdrop
        return
      }
      state.backdropView?.removeFromSuperview()
      if let view = makeBackdropView(for: backdrop) {
        view.frame = contentView.bounds
        view.autoresizingMask = [.width, .height]
        contentView.addSubview(view, positioned: .below, relativeTo: nil)
        state.backdropView = view
        state.backdropKind = backdrop
      }
    }
  }

  @MainActor
  private static func applyToolbar(_ toolbar: Toolbar, to window: NSWindow) {
    switch toolbar {
    case .none:
      break
    case .unifiedInset:
      if window.toolbar == nil {
        let bar = NSToolbar(identifier: "EffectUIWindowToolbar")
        bar.showsBaselineSeparator = false
        window.toolbar = bar
      }
      window.styleMask.insert(.fullSizeContentView)
      window.toolbarStyle = .unified
      window.titleVisibility = .hidden
      window.titlebarAppearsTransparent = true
    }
  }

  @MainActor
  private static func setBlurOnOutsideClick(
    _ enabled: Bool,
    for window: NSWindow,
    state: WindowState
  ) {
    if !enabled {
      state.removeEventMonitor()
      return
    }
    guard state.eventMonitor == nil else { return }
    state.eventMonitor = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .keyDown]) {
      [weak window] event in
      let consume = MainActor.assumeIsolated {
        guard let window, event.window === window else { return false }
        return Self.endEditing(window, for: event)
      }
      return consume ? nil : event
    }
    state.closeObserver = NotificationCenter.default.addObserver(
      forName: NSWindow.willCloseNotification,
      object: window,
      queue: .main
    ) { [weak state] _ in
      state?.removeEventMonitor()
    }
  }

  // AppKit keeps a text field focused through clicks on views that cannot take
  // focus, including React views. Resigning first responder makes React Native
  // emit `topBlur`, keeping `@effect/ui-native`'s focus tracking in sync.
  @MainActor
  private static func endEditing(_ window: NSWindow, for event: NSEvent) -> Bool {
    guard window.firstResponder is NSText else { return false }
    if event.type == .keyDown {
      let modifiers = event.modifierFlags.intersection([.command, .option, .control, .shift])
      guard event.keyCode == 53, modifiers.isEmpty else { return false }
      if let textView = window.firstResponder as? NSTextView, textView.hasMarkedText() {
        return false
      }
      window.makeFirstResponder(nil)
      return true
    }
    let hitRoot = window.contentView?.superview ?? window.contentView
    var view = hitRoot?.hitTest(event.locationInWindow)
    while let current = view {
      if current is NSText || current is NSTextField { return false }
      if let scrollView = current as? NSScrollView, scrollView.documentView is NSText {
        return false
      }
      view = current.superview
    }
    window.makeFirstResponder(nil)
    return false
  }

  @MainActor
  private static func windowState(for window: NSWindow) -> WindowState {
    if let existing = objc_getAssociatedObject(window, &windowStateKey) as? WindowState {
      return existing
    }
    let state = WindowState()
    objc_setAssociatedObject(window, &windowStateKey, state, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
    return state
  }
}

private final class WindowState: @unchecked Sendable {
  weak var backdropView: NSView?
  var backdropKind: EffectUIWindow.Backdrop?
  var savedAppearance: (isOpaque: Bool, backgroundColor: NSColor?)?
  var eventMonitor: Any?
  var closeObserver: NSObjectProtocol?

  func removeEventMonitor() {
    if let monitor = eventMonitor {
      NSEvent.removeMonitor(monitor)
      eventMonitor = nil
    }
    if let observer = closeObserver {
      NotificationCenter.default.removeObserver(observer)
      closeObserver = nil
    }
  }

  deinit {
    removeEventMonitor()
  }
}

public extension View {
  /// Configures the hosting macOS window with an optional backdrop, unified
  /// inset toolbar, and text-field blur on outside click or Escape.
  func effectUIWindow(
    backdrop: EffectUIWindow.Backdrop = .none,
    toolbar: EffectUIWindow.Toolbar = .none,
    blurOnOutsideClick: Bool = true
  ) -> some View {
    modifier(
      EffectUIWindowModifier(
        backdrop: backdrop,
        toolbar: toolbar,
        blurOnOutsideClick: blurOnOutsideClick
      )
    )
  }
}

private struct EffectUIWindowModifier: ViewModifier {
  let backdrop: EffectUIWindow.Backdrop
  let toolbar: EffectUIWindow.Toolbar
  let blurOnOutsideClick: Bool

  func body(content: Content) -> some View {
    content
      .ignoresSafeArea(edges: toolbar == .unifiedInset ? .all : [])
      .background {
        ZStack {
          if backdrop != .none {
            EffectUIBackdropView(backdrop: backdrop)
              .id(backdrop == .glass)
              .ignoresSafeArea()
          }
          EffectUIWindowConfigurator(
            hasBackdrop: backdrop != .none,
            toolbar: toolbar,
            blurOnOutsideClick: blurOnOutsideClick
          )
        }
      }
  }
}

private struct EffectUIBackdropView: NSViewRepresentable {
  let backdrop: EffectUIWindow.Backdrop

  func makeNSView(context: Context) -> NSView {
    EffectUIWindow.makeBackdropView(for: backdrop) ?? NSView()
  }

  func updateNSView(_ nsView: NSView, context: Context) {
    if case .material(let material) = backdrop,
      let effectView = nsView as? NSVisualEffectView
    {
      effectView.material = material
    }
  }
}

private struct EffectUIWindowConfigurator: NSViewRepresentable {
  let hasBackdrop: Bool
  let toolbar: EffectUIWindow.Toolbar
  let blurOnOutsideClick: Bool

  func makeNSView(context: Context) -> EffectUIWindowObserverView {
    let view = EffectUIWindowObserverView()
    view.apply = apply
    return view
  }

  func updateNSView(_ nsView: EffectUIWindowObserverView, context: Context) {
    nsView.apply = apply
    if let window = nsView.window {
      apply(window)
    }
  }

  @MainActor
  private func apply(_ window: NSWindow) {
    EffectUIWindow.configureWindow(
      window,
      clearBackground: hasBackdrop,
      toolbar: toolbar,
      blurOnOutsideClick: blurOnOutsideClick
    )
  }
}

private final class EffectUIWindowObserverView: NSView {
  var apply: (@MainActor (NSWindow) -> Void)?

  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    if let window {
      apply?(window)
    }
  }

  override func hitTest(_ point: NSPoint) -> NSView? {
    nil
  }
}
