# `@effect/ui-nativescript-desktop`

NativeScript desktop hosts for `effect/ui`: `MacosHost` (AppKit), `WindowsHost` (WinUI 3 / XAML Islands / Composition) and `LinuxHost` (GTK 4) render `Html.component` trees in native desktop windows with no WebView, without depending on `@nativescript/core`.

## Requirements

- Peer dependencies: `effect`, `@effect/ui-nativescript` (for `Platform` services), and the optional runtime package for your desktop OS:

| Host          | Draws with                                                                                                                                           | Runtime package                                                                  |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `MacosHost`   | AppKit views (`NSView`, `NSTextField`), and an `NSWindow` sheet per open modal dialog                                                                | `@nativescript/macos-node-api`, in Node.js                                       |
| `WindowsHost` | WinUI 3 or XAML Islands controls (`TextBox`, `Button`, `TextBlock`, `Border`) on a `Canvas`, or WinRT Composition visuals when XAML cannot be hosted | `@nativescript/windows`, or `@nativescript/windows-napi` in Node.js, Bun or Deno |
| `LinuxHost`   | GTK 4 widgets (`GtkEntry`, `GtkButton`, `GtkLabel`, `GtkBox`) on a `GtkFixed`, styled by a generated stylesheet                                      | `@nativescript/linux`, or `@nativescript/linux-napi` in Node.js, Bun or Deno     |

## Modules

- `MacosHost`, `WindowsHost`, `LinuxHost`: `run`, which opens a window and mounts a component; `makeHost`, the `Renderer.Host`; and `mount`, `mountEffect` and `layer` for a host you made.
- `MacosPlatform`, `WindowsPlatform`, `LinuxPlatform`: implementations of `@effect/ui-nativescript/Platform`'s `Haptics`, `DeviceInfo`, `AppLifecycle` and `Clipboard` services on each OS.

## An app

```ts
import { MacosHost, MacosPlatform } from "@effect/ui-nativescript-desktop"
import { Counter } from "./Counter.ts"

await MacosHost.run(Counter, {}, { title: "Counter", layer: MacosPlatform.layer })
```

## Styling and limits

The desktop hosts resolve a fixed set of styling, laid out by their own flex and grid engine. Stylesheets and arbitrary CSS are not supported:

- **Utility classes:** flex and grid layout (`flex`, `flex-row`, `flex-col`, `grid`, `grid-cols-*`, `items-center`, `items-start`, `items-end`, `justify-between`, `justify-center`, `justify-end`, `flex-1`), spacing (`p-*`, `px-*`, `py-*`, `pb-*`, `mt-*`, `mb-*`, `gap-*`), sizes (`w-*`, `w-full`, `h-*`), borders and radius (`border`, `border-2`, `rounded-lg`, `rounded-xl`, `rounded-2xl`, `rounded-full`), text sizes and weights (`text-xs`, `text-sm`, `text-base`, `text-lg`, `text-xl`, `text-2xl`, `font-medium`, `font-semibold`, `font-bold`), alignment (`text-left`, `text-center`), `line-through`, and colors from the built-in light/dark palette (`bg-background`, `bg-card`, `bg-primary`, `bg-secondary`, `text-foreground`, `text-muted-foreground`, `text-primary`, `text-primary-foreground`, `text-secondary-foreground`, `border-border`).
- **Inline `style`:** `display`, `flex-direction`, `align-items`, `justify-content`, `flex`, `flex-grow`, `gap`, `padding` and its sides, `margin-top`, `margin-bottom`, `width`, `height`, `background`, `background-color`, `color`, `border`, `border-color`, `border-width`, `border-radius`, `font-size`, `font-weight`, `text-align` and `text-decoration`. Lengths in `px`, `rem` or unitless; colors in hex, `rgb()`, `rgba()`, `black`, `white` or `transparent`.
- **WinUI 3 and Composition windows show no dialogs.** Composition draws backgrounds and borders only.
- **On Windows and Linux**, `Haptics` does nothing, `AppLifecycle.state` is always `"active"`, and `Clipboard.read` returns the last text the layer copied.
