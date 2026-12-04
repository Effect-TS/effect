# Native example for macOS

The Expo example's screens (`../native/src/`), run as a macOS app on [react-native-macos](https://github.com/microsoft/react-native-macos) 0.83.

This example is separate from the Expo app because Expo has no macOS run target and the fork tracks React Native 0.83.

## Running

The commands run from this directory after `pnpm install` at the repository root, with Xcode and CocoaPods installed.

```sh
pnpm pods     # pod install in macos/
pnpm macos    # react-native run-macos: builds the Debug app, starts Metro and launches it
```

In the Nix development shell, put Apple's tools on the path and clear the compiler overrides before building:

```sh
export PATH="/usr/bin:$PATH"
unset CC CXX LD AR NM RANLIB SDKROOT
```

Or open `macos/EffectUi.xcworkspace` in Xcode and run the `EffectUi-macOS` scheme, with `pnpm start` in another terminal.

A Release build bundles the JavaScript itself. Build the scheme in the Release configuration, or check the bundle alone:

```sh
pnpm bundle    # dist/main.jsbundle
```

CocoaPods auto-links the `EffectUINative` pod from `@effect/ui-native` during `pod install`, providing the macOS sticky header view and the `EffectUIWindow` helper. The app uses stock `react-native-macos`.

## Window setup (`EffectUIWindow`)

`macos/EffectUi-macOS/AppDelegate.swift` opts into `EffectUIWindow` from `EffectUINative`:

- `.effectUIWindow(backdrop: .glass, toolbar: .unifiedInset)` on `ReactNativeView` (with `.windowStyle(.hiddenTitleBar)` on the `Window`) installs a Liquid Glass backdrop on macOS 26+ when built with Swift 6.2+ (or `NSVisualEffectView` `.hudWindow` on earlier macOS or with an older Swift compiler), aligns the traffic lights with a 52pt unified toolbar row, and keeps `blurOnOutsideClick` enabled so clicking empty React content or pressing Escape blurs a focused text input.
- `EffectUIWindow.transparentRoot(rootView)` in `ReactNativeDelegate.customize(_:)` clears the React root view's background, and `../native/src/App.ts` omits its opaque screen background on macOS so the backdrop shows through uncovered areas.

## What to check

- The app launches with no red screen and shows the first screen over the window backdrop (Liquid Glass on macOS 26+ when built with Swift 6.2+, or `NSVisualEffectView` `.hudWindow` vibrancy on earlier macOS or with an older Swift compiler).
- Clicking the counter increments it. Typing in the input updates the name, Reset clears it, and clicking empty space or pressing Escape blurs the focused input.
- Add 20 rows and scroll with a trackpad or wheel. The count stays visible at the top, halfway down, and at the bottom. The divider fades in as the rows scroll, and new rows fade in when added.
- Open **Long list** and scroll quickly through its 10,000 mixed-height rows. Each section header pins to the top until the next pushes it away. **Row 5000** and **End** jump to sections 50 and 99.
- The About link pushes the second screen with a slide. Its Back button returns to the first screen with the count kept.
- Resizing the window lays the screen out again.
- Editing `../native/src/App.ts` swaps the component in place and keeps its state.
- A Release build launches from the pre-bundled JavaScript.

## Not expected to work yet

- The `effect-ui://about` deep link: the template's `AppDelegate` doesn't register a URL scheme.
- Hover, key events, right click, focus rings and W3C pointer events. The line under the list that shows the last pointer event stays empty.
