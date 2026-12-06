/**
 * NativeScript desktop host for `effect/ui` on Linux: renders `Html.component`
 * trees onto GTK 4 widgets (`GtkEntry`, `GtkButton`, `GtkLabel`, `GtkBox`)
 * inside a `GtkFixed` and `GtkScrolledWindow`, with no WebView.
 *
 * @stability experimental
 * @since 4.2.0
 */
export * as LinuxHost from "./LinuxHost.ts"

/**
 * `Platform` services (`Haptics`, `DeviceInfo`, `AppLifecycle`, `Clipboard`)
 * for Linux desktop apps running on `@nativescript/linux` or
 * `@nativescript/linux-napi`.
 *
 * @stability experimental
 * @since 4.2.0
 */
export * as LinuxPlatform from "./LinuxPlatform.ts"

/**
 * NativeScript desktop host for `effect/ui` on macOS: renders `Html.component`
 * trees onto AppKit `NSView` and `NSTextField` views with no WebView, using
 * `@nativescript/macos-node-api`.
 *
 * @stability experimental
 * @since 4.2.0
 */
export * as MacosHost from "./MacosHost.ts"

/**
 * `Platform` services (`Haptics`, `DeviceInfo`, `AppLifecycle`, `Clipboard`)
 * for macOS desktop apps running on `@nativescript/macos-node-api`.
 *
 * @stability experimental
 * @since 4.2.0
 */
export * as MacosPlatform from "./MacosPlatform.ts"

/**
 * NativeScript desktop host for `effect/ui` on Windows: renders
 * `Html.component` trees onto WinUI 3 / XAML Islands controls or WinRT
 * Composition visuals, with no WebView.
 *
 * @stability experimental
 * @since 4.2.0
 */
export * as WindowsHost from "./WindowsHost.ts"

/**
 * `Platform` services (`Haptics`, `DeviceInfo`, `AppLifecycle`, `Clipboard`)
 * for Windows desktop apps running on `@nativescript/windows` or
 * `@nativescript/windows-napi`.
 *
 * @stability experimental
 * @since 4.2.0
 */
export * as WindowsPlatform from "./WindowsPlatform.ts"
