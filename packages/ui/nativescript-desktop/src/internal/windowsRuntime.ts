/**
 * The WinRT and XAML projections `@nativescript/windows` installs as globals
 * and `@nativescript/windows-napi` exports, typed for the members the Windows
 * host and platform layers use.
 */

/** @internal */
export interface WinColor {
  readonly A: number
  readonly R: number
  readonly G: number
  readonly B: number
}

/** @internal */
export interface Thickness {
  readonly Left: number
  readonly Top: number
  readonly Right: number
  readonly Bottom: number
}

/** @internal */
export interface CornerRadius {
  readonly TopLeft: number
  readonly TopRight: number
  readonly BottomRight: number
  readonly BottomLeft: number
}

/** @internal */
export interface XamlElementLike {
  Width: number
  Height: number
}

/** @internal */
export interface XamlControlLike extends XamlElementLike {
  FontSize: number
  Foreground: unknown
  Background: unknown
  BorderBrush: unknown
  BorderThickness: Thickness
  CornerRadius: CornerRadius
}

/** @internal */
export interface XamlTextBoxLike extends XamlControlLike {
  Text: string
  PlaceholderText: string
  TextChanged: unknown
}

/** @internal */
export interface XamlButtonLike extends XamlControlLike {
  Content: unknown
  Click: unknown
}

/** @internal */
export interface XamlTextBlockLike extends XamlElementLike {
  Text: string
  FontSize: number
  Foreground: unknown
  TextWrapping: number
  Margin: Thickness
}

/** @internal */
export interface XamlBorderLike extends XamlElementLike {
  Background: unknown
  BorderBrush: unknown
  BorderThickness: Thickness
  CornerRadius: CornerRadius
  Child: unknown
}

/** @internal */
export interface XamlCanvasLike extends XamlElementLike {
  Background: unknown
  readonly Children: { Clear(): void; Append(element: unknown): void }
}

/** @internal */
export interface XamlScrollViewerLike {
  Content: unknown
}

/** @internal */
export interface XamlNamespace {
  readonly __typeName__?: string | undefined
  readonly Controls: {
    readonly Canvas: (new() => XamlCanvasLike) & {
      SetLeft(element: unknown, value: number): void
      SetTop(element: unknown, value: number): void
    }
    readonly TextBox: new() => XamlTextBoxLike
    readonly Button: new() => XamlButtonLike
    readonly TextBlock: new() => XamlTextBlockLike
    readonly Border: new() => XamlBorderLike
    readonly ScrollViewer: new() => XamlScrollViewerLike
  }
  readonly Media: { readonly SolidColorBrush: new() => { Color: WinColor } }
  readonly Window?: (new() => { Title: string; Content: unknown; Activate(): void }) | undefined
}

/** A `@nativescript/windows-napi` window hosting XAML Islands. @internal */
export interface XamlWindowLike {
  content: unknown
  on?(event: "closed", listener: () => void): void
  place(size: { readonly width: number; readonly height: number }): void
  show(): void
  close?(): void
}

/** @internal */
export type XamlWindowConstructor = new(options: {
  readonly style: string
  readonly title: string
  readonly theme: string
}) => XamlWindowLike

/** @internal */
export interface SpriteVisualLike {
  Size: { readonly X: number; readonly Y: number }
  Offset: { readonly X: number; readonly Y: number; readonly Z: number }
  Brush: unknown
  readonly Children: { RemoveAll(): void; InsertAtTop(visual: SpriteVisualLike): void }
}

/** @internal */
export interface WindowsGlobals {
  readonly UI?: {
    readonly Xaml?: XamlNamespace | undefined
    readonly Composition?: {
      readonly Compositor: new() => {
        CreateSpriteVisual(): SpriteVisualLike
        CreateColorBrush(color: WinColor): unknown
      }
    } | undefined
    readonly ViewManagement?: {
      readonly UISettings?: new() => { GetColorValue(type: unknown): WinColor | null }
      readonly UIColorType?: { readonly Background: unknown }
    } | undefined
  } | undefined
  readonly System?: {
    readonly Profile?: {
      readonly AnalyticsInfo?: { readonly VersionInfo?: { readonly DeviceFamilyVersion?: string } }
      readonly SystemManufacturers?: {
        readonly SystemSupportInfo?: { readonly LocalDeviceInfo?: { readonly SystemProductName?: string } }
      }
    } | undefined
  } | undefined
  readonly ApplicationModel?: {
    readonly DataTransfer?: {
      readonly DataPackage?: new() => { SetText(text: string): void }
      readonly Clipboard?: { SetContent(content: unknown): void }
    }
  } | undefined
}

/** A window event `pollWindowEvents` reports. @internal */
export type WindowEvent =
  | { readonly type: "pointerdown"; readonly x: number; readonly y: number }
  | { readonly type: "resize"; readonly width: number; readonly height: number }
  | { readonly type: "close" }

/** The Win32 helpers `@nativescript/windows-napi` exports. @internal */
export interface WindowsNative {
  createWindow(title: string, width: number, height: number): unknown
  getWindowSize?(hwnd: unknown): { readonly width?: number } | null
  attachCompositorToWindow(compositor: unknown, hwnd: unknown): { Root: unknown }
  setWindowTitle(hwnd: unknown, title: string): void
  pumpMessages?(): void
  pollWindowEvents?(hwnd: unknown): ReadonlyArray<WindowEvent>
}

/** @internal */
export interface WindowsNapiModule {
  readonly Windows?: WindowsGlobals | undefined
  readonly XamlWindow?: XamlWindowConstructor | undefined
  readonly native?: WindowsNative | undefined
  readonly default?: WindowsNapiModule | undefined
}

/** @internal */
export interface WindowsRuntimeGlobals {
  readonly Windows?: WindowsGlobals | undefined
  readonly Microsoft?: { readonly UI?: { readonly Xaml?: XamlNamespace | undefined } | undefined } | undefined
  readonly NSWinRT?: { asDelegate(typeName: string, fn: () => void): unknown } | undefined
}

/** @internal */
export const windowsRuntime = (): WindowsRuntimeGlobals => globalThis as unknown as WindowsRuntimeGlobals

/** @internal */
export const winRoot = (): WindowsGlobals | undefined => windowsRuntime().Windows
