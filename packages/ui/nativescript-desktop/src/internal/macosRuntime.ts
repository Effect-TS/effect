/**
 * The AppKit, Foundation and runtime globals `@nativescript/macos-node-api`
 * installs, typed for the members the macOS host and platform layers call.
 * They exist only after the runtime loads, so read them through `appKit()`.
 */

/** @internal */
export interface CGSizeLike {
  readonly width: number
  readonly height: number
}

/** @internal */
export interface CGRectLike {
  readonly origin: { readonly x: number; readonly y: number }
  readonly size: CGSizeLike
}

/** @internal */
export interface NSArrayLike<T> {
  readonly count: number
  objectAtIndex(index: number): T
}

/** @internal */
export interface NSObjectLike {
  isEqual?(other: unknown): boolean
}

/** @internal */
export interface CALayerLike {
  backgroundColor: unknown
  borderWidth: number
  borderColor: unknown
  cornerRadius: number
  masksToBounds: boolean
  opacity: number
}

/** @internal */
export interface NSColorLike {
  readonly CGColor: unknown
}

/** @internal */
export interface NSEventLike {
  readonly type: number
  readonly keyCode: number
  readonly modifierFlags: number
}

/** @internal */
export interface NSViewLike extends NSObjectLike {
  frame: CGRectLike
  readonly bounds: CGRectLike
  wantsLayer: boolean
  readonly layer: CALayerLike | null
  readonly superview: NSViewLike | null
  readonly subviews: NSArrayLike<NSViewLike>
  readonly window: NSWindowLike | null
  nextKeyView: NSViewLike | null
  addSubview(view: NSViewLike): void
  removeFromSuperview(): void
  scrollRectToVisible(rect: CGRectLike): boolean
  keyDown(event: NSEventLike): void
  addCursorRectCursor(rect: CGRectLike, cursor: unknown): void
  bitmapImageRepForCachingDisplayInRect(rect: CGRectLike): NSBitmapImageRepLike | null
  cacheDisplayInRectToBitmapImageRep(rect: CGRectLike, rep: NSBitmapImageRepLike): void
}

/** @internal */
export interface NSBitmapImageRepLike {
  representationUsingTypeProperties(type: number, properties: unknown): {
    writeToFileAtomically(path: string, atomically: boolean): boolean
  } | null
}

/** @internal */
export interface NSTextFieldLike extends NSViewLike {
  editable: boolean
  selectable: boolean
  bordered: boolean
  bezeled: boolean
  drawsBackground: boolean
  focusRingType: number
  delegate: unknown
  stringValue: string
  font: unknown
  textColor: unknown
  placeholderString: string | null
  usesSingleLineMode: boolean
  lineBreakMode: number
  attributedStringValue: unknown
}

/** @internal */
export interface NSScrollViewLike extends NSViewLike {
  hasVerticalScroller: boolean
  autohidesScrollers: boolean
  drawsBackground: boolean
  backgroundColor: NSColorLike
  autoresizingMask: number
  documentView: NSViewLike | null
}

/** @internal */
export interface NSWindowLike extends NSObjectLike {
  title: string
  backgroundColor: NSColorLike
  contentView: NSViewLike | null
  delegate: unknown
  minSize: CGSizeLike
  appearance: unknown
  readonly effectiveAppearance: { readonly name: string } | null
  titlebarAppearsTransparent: boolean
  autorecalculatesKeyViewLoop: boolean
  initialFirstResponder: NSViewLike | null
  readonly firstResponder:
    | (NSObjectLike & {
      readonly delegate?: unknown
      readonly superview?: NSViewLike | null
    })
    | null
  makeFirstResponder(responder: NSViewLike | null): boolean
  beginSheetCompletionHandler(sheet: NSWindowLike, handler: unknown): void
  endSheet(sheet: NSWindowLike): void
  makeKeyAndOrderFront(sender: unknown): void
  orderOut(sender: unknown): void
  center(): void
  displayIfNeeded(): void
}

/** @internal */
export interface NSApplicationLike {
  delegate: unknown
  mainMenu: unknown
  readonly keyWindow: NSWindowLike | null
  readonly isActive: boolean
  readonly effectiveAppearance: { readonly name: string } | null
  setActivationPolicy(policy: number): boolean
  activateIgnoringOtherApps(flag: boolean): void
  finishLaunching(): void
  stop(sender: unknown): void
  terminate(sender: unknown): void
  nextEventMatchingMaskUntilDateInModeDequeue(
    mask: bigint,
    until: unknown,
    mode: string,
    dequeue: boolean
  ): NSEventLike | null
  sendEvent(event: NSEventLike): void
  updateWindows(): void
}

/** @internal */
export interface NSMenuLike {
  addItem(item: NSMenuItemLike): void
}

/** @internal */
export interface NSMenuItemLike {
  submenu: NSMenuLike | null
  target: unknown
}

/** A class the runtime lets JavaScript subclass. @internal */
export type Subclassable<T> = new() => T

/** @internal */
export interface AppKitGlobals {
  readonly NSView: Subclassable<NSViewLike>
  readonly NSObject: Subclassable<NSObjectLike>
  readonly NativeClass: (cls: unknown) => void
  readonly interop: { readonly types: { readonly void: unknown; readonly id: unknown } }
  readonly objc: { import(framework: string): void }
  readonly NSTextFieldDelegate: unknown
  readonly NSWindowDelegate: unknown
  readonly NSApplicationDelegate: unknown
  readonly NSColor: {
    colorWithSRGBRedGreenBlueAlpha(r: number, g: number, b: number, a: number): NSColorLike
    readonly controlAccentColor: NSColorLike
  }
  readonly NSFont: { systemFontOfSizeWeight(size: number, weight: number): unknown }
  readonly NSMutableParagraphStyle: { new: () => { alignment: number } }
  readonly NSAttributedString: {
    alloc(): {
      initWithStringAttributes(text: string, attributes: Record<string, unknown>): {
        boundingRectWithSizeOptionsContext(size: CGSizeLike, options: number, context: unknown): CGRectLike
      }
    }
  }
  readonly NSTextField: {
    alloc(): { initWithFrame(frame: CGRectLike): NSTextFieldLike }
    labelWithString(text: string): NSTextFieldLike
  }
  readonly NSCursor: { readonly pointingHandCursor: unknown }
  readonly NSWindow: {
    alloc(): {
      initWithContentRectStyleMaskBackingDefer(
        rect: CGRectLike,
        styleMask: number,
        backing: number,
        defer: boolean
      ): NSWindowLike
    }
  }
  readonly NSScrollView: { alloc(): { initWithFrame(frame: CGRectLike): NSScrollViewLike } }
  readonly NSApplication: { readonly sharedApplication: NSApplicationLike }
  readonly NSApp: NSApplicationLike | undefined
  readonly NSMenu: { new: () => NSMenuLike }
  readonly NSMenuItem: {
    new: () => NSMenuItemLike
    alloc(): { initWithTitleActionKeyEquivalent(title: string, action: string, key: string): NSMenuItemLike }
  }
  readonly NSAppearance: { appearanceNamed(name: string): unknown }
  readonly NSHapticFeedbackManager: {
    readonly defaultPerformer: { performFeedbackPatternPerformanceTime(pattern: number, time: number): void } | null
  } | undefined
  readonly NSProcessInfo: { readonly processInfo: { readonly operatingSystemVersionString: string } } | undefined
  readonly NSPasteboard: {
    readonly generalPasteboard: {
      clearContents(): number
      setStringForType(text: string, type: string): boolean
      stringForType(type: string): string | null
    } | null
  } | undefined
}

/** @internal */
export const appKit = (): AppKitGlobals => globalThis as unknown as AppKitGlobals

/** Calls an Objective-C class's `new`. @internal */
export const objcNew = <T>(cls: unknown): T => (cls as { new: () => T }).new()

/**
 * Whether two wrappers hold the same Objective-C object: the runtime can hand
 * out a new wrapper for an object it returned before.
 *
 * @internal
 */
export const isSameObject = (a: unknown, b: unknown): boolean => {
  if (a == null || b == null) return false
  if (a === b) return true
  try {
    return Boolean((a as NSObjectLike).isEqual?.(b))
  } catch {
    return false
  }
}

/** @internal */
export const rect = (x: number, y: number, width: number, height: number): CGRectLike => ({
  origin: { x, y },
  size: { width, height }
})
