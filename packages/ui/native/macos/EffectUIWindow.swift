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
    state.owner = nil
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
  fileprivate static func configureFromModifier(
    _ window: NSWindow,
    owner: ObjectIdentifier,
    clearBackground: Bool,
    toolbar: Toolbar,
    blurOnOutsideClick: Bool
  ) {
    let state = windowState(for: window)
    state.owner = owner
    configureWindow(
      window,
      clearBackground: clearBackground,
      toolbar: toolbar,
      blurOnOutsideClick: blurOnOutsideClick,
      state: state
    )
  }

  @MainActor
  fileprivate static func releaseFromModifier(_ window: NSWindow, owner: ObjectIdentifier) {
    guard let state = existingWindowState(for: window), state.owner == owner else { return }
    state.owner = nil
    restoreAppearance(on: window, state: state)
    restoreToolbar(on: window, state: state)
    state.removeEventMonitor()
  }

  @MainActor
  private static func configureWindow(
    _ window: NSWindow,
    clearBackground: Bool,
    toolbar: Toolbar,
    blurOnOutsideClick: Bool,
    state: WindowState
  ) {
    if clearBackground {
      if state.savedAppearance == nil {
        state.savedAppearance = (window.isOpaque, window.backgroundColor)
      }
      window.isOpaque = false
      window.backgroundColor = .clear
    } else {
      restoreAppearance(on: window, state: state)
    }
    applyToolbar(toolbar, to: window, state: state)
    setBlurOnOutsideClick(blurOnOutsideClick, for: window, state: state)
  }

  @MainActor
  private static func restoreAppearance(on window: NSWindow, state: WindowState) {
    guard let saved = state.savedAppearance else { return }
    window.isOpaque = saved.isOpaque
    window.backgroundColor = saved.backgroundColor
    state.savedAppearance = nil
  }

  @MainActor
  private static func restoreToolbar(on window: NSWindow, state: WindowState) {
    guard let saved = state.savedToolbar else { return }
    if let installed = saved.installedToolbar, window.toolbar === installed {
      window.toolbar = nil
    }
    if !saved.hadFullSizeContentView {
      window.styleMask.remove(.fullSizeContentView)
    }
    window.toolbarStyle = saved.toolbarStyle
    window.titleVisibility = saved.titleVisibility
    window.titlebarAppearsTransparent = saved.titlebarAppearsTransparent
    state.savedToolbar = nil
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
  private static func applyToolbar(_ toolbar: Toolbar, to window: NSWindow, state: WindowState) {
    switch toolbar {
    case .none:
      restoreToolbar(on: window, state: state)
    case .unifiedInset:
      let hadFullSizeContentView = window.styleMask.contains(.fullSizeContentView)
      let previousToolbarStyle = window.toolbarStyle
      let previousTitleVisibility = window.titleVisibility
      let previousTitlebarAppearsTransparent = window.titlebarAppearsTransparent
      var installedToolbar: NSToolbar?
      if window.toolbar == nil {
        let bar = NSToolbar(identifier: "EffectUIWindowToolbar")
        bar.showsBaselineSeparator = false
        window.toolbar = bar
        installedToolbar = bar
      }
      if state.savedToolbar == nil {
        state.savedToolbar = WindowState.SavedToolbar(
          installedToolbar: installedToolbar,
          hadFullSizeContentView: hadFullSizeContentView,
          toolbarStyle: previousToolbarStyle,
          titleVisibility: previousTitleVisibility,
          titlebarAppearsTransparent: previousTitlebarAppearsTransparent
        )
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
      return window.makeFirstResponder(nil)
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
  private static func existingWindowState(for window: NSWindow) -> WindowState? {
    objc_getAssociatedObject(window, &windowStateKey) as? WindowState
  }

  @MainActor
  private static func windowState(for window: NSWindow) -> WindowState {
    if let existing = existingWindowState(for: window) {
      return existing
    }
    let state = WindowState()
    objc_setAssociatedObject(window, &windowStateKey, state, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
    return state
  }
}

private final class WindowState: @unchecked Sendable {
  struct SavedToolbar {
    weak var installedToolbar: NSToolbar?
    let hadFullSizeContentView: Bool
    let toolbarStyle: NSWindow.ToolbarStyle
    let titleVisibility: NSWindow.TitleVisibility
    let titlebarAppearsTransparent: Bool
  }

  var owner: ObjectIdentifier?
  weak var backdropView: NSView?
  var backdropKind: EffectUIWindow.Backdrop?
  var savedAppearance: (isOpaque: Bool, backgroundColor: NSColor?)?
  var savedToolbar: SavedToolbar?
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
  ///
  /// Window effects installed by this modifier are restored when the view
  /// detaches from its window.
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
    view.configure = makeConfigure()
    return view
  }

  func updateNSView(_ nsView: EffectUIWindowObserverView, context: Context) {
    nsView.configure = makeConfigure()
    nsView.applyIfAttached()
  }

  static func dismantleNSView(_ nsView: EffectUIWindowObserverView, coordinator: ()) {
    nsView.detach()
  }

  private func makeConfigure() -> (@MainActor (NSWindow, ObjectIdentifier) -> Void) {
    let clearBackground = hasBackdrop
    let toolbar = toolbar
    let blurOnOutsideClick = blurOnOutsideClick
    return { window, owner in
      EffectUIWindow.configureFromModifier(
        window,
        owner: owner,
        clearBackground: clearBackground,
        toolbar: toolbar,
        blurOnOutsideClick: blurOnOutsideClick
      )
    }
  }
}

private final class EffectUIWindowObserverView: NSView {
  var configure: (@MainActor (NSWindow, ObjectIdentifier) -> Void)?
  private weak var attachedWindow: NSWindow?

  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    if attachedWindow !== window {
      detach()
      attachedWindow = window
    }
    applyIfAttached()
  }

  func applyIfAttached() {
    if let window = attachedWindow {
      configure?(window, ObjectIdentifier(self))
    }
  }

  func detach() {
    if let window = attachedWindow {
      attachedWindow = nil
      EffectUIWindow.releaseFromModifier(window, owner: ObjectIdentifier(self))
    }
  }

  override func hitTest(_ point: NSPoint) -> NSView? {
    nil
  }
}
