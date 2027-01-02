/**
 * The iOS and Android globals NativeScript's runtimes install, typed for the
 * members this package calls. They exist only on a device, so read them
 * through `apple()` / `androidRuntime()` after checking the platform.
 */

/** @internal */
export interface NSArrayLike<T> {
  readonly count: number
  objectAtIndex(index: number): T
}

/** @internal */
export interface UIViewLike {
  readonly subviews: NSArrayLike<UIViewLike>
  readonly superview: UIViewLike | null
  addGestureRecognizer(recognizer: unknown): void
  removeGestureRecognizer(recognizer: unknown): void
}

/** @internal */
export interface UITextInputLike extends UIViewLike {
  keyboardType: number
  autocapitalizationType: number
  autocorrectionType: number
  spellCheckingType: number
  returnKeyType: number
  textContentType: string | null
}

/** @internal */
export interface UITextFieldLike extends UITextInputLike {
  addTargetActionForControlEvents(target: unknown, action: string, events: number): void
  removeTargetActionForControlEvents(target: unknown, action: string | null, events: number): void
}

/** @internal */
export interface UITouchLike {
  readonly view: UIViewLike | null
}

/** @internal */
export interface NSLocaleLike {
  readonly localeIdentifier: string
}

/** @internal */
export interface NSTimeZoneLike {
  readonly name: string
}

/** @internal */
export interface NSDateFormatterLike {
  locale: NSLocaleLike
  timeZone: NSTimeZoneLike
  dateFormat: string
  dateStyle: number
  timeStyle: number
  stringFromDate(date: Date): string
}

/** @internal */
export interface NSNumberFormatterLike {
  locale: NSLocaleLike
  numberStyle: number
  currencyCode: string
  roundingMode: number
  usesGroupingSeparator: boolean
  minimumIntegerDigits: number
  usesSignificantDigits: boolean
  maximumSignificantDigits: number
  minimumSignificantDigits: number
  maximumFractionDigits: number
  minimumFractionDigits: number
  stringFromNumber(value: unknown): string | null
}

/** @internal */
export interface ObjCExtendOptions {
  readonly name: string
  readonly protocols?: ReadonlyArray<unknown>
  readonly exposedMethods?: Readonly<
    Record<string, { readonly returns: unknown; readonly params: ReadonlyArray<unknown> }>
  >
}

type InstanceOf<T> = abstract new(...args: never) => T

/** @internal */
export interface AppleGlobals {
  readonly NSObject: {
    extend<T extends object>(members: T, options: ObjCExtendOptions): new() => T
  }
  readonly UITextField: InstanceOf<UITextFieldLike>
  readonly UITextView: InstanceOf<UITextInputLike>
  readonly UIApplication: {
    readonly sharedApplication: {
      sendActionToFromForEvent(action: string, to: unknown, from: unknown, event: unknown): boolean
    }
  }
  readonly UITapGestureRecognizer: {
    alloc(): {
      initWithTargetAction(target: unknown, action: string): { cancelsTouchesInView: boolean; delegate: unknown }
    }
  }
  readonly UIGestureRecognizerDelegate: unknown
  readonly UIAccessibilityIsReduceMotionEnabled: () => boolean
  readonly UITextContentTypeEmailAddress: string
  readonly UITextContentTypeUsername: string
  readonly UITextContentTypePassword: string
  readonly UITextContentTypeNewPassword: string
  readonly UITextContentTypeOneTimeCode: string
  readonly UITextContentTypeTelephoneNumber: string
  readonly UITextContentTypeURL: string
  readonly UITextContentTypeName: string
  readonly NSLocale: {
    readonly currentLocale: NSLocaleLike
    localeWithLocaleIdentifier(identifier: string): NSLocaleLike
  }
  readonly NSTimeZone: {
    readonly localTimeZone: NSTimeZoneLike
    timeZoneWithName(name: string): NSTimeZoneLike | null
    timeZoneForSecondsFromGMT(seconds: number): NSTimeZoneLike
  }
  readonly NSDateFormatter: {
    readonly new: () => NSDateFormatterLike
    dateFormatFromTemplateOptionsLocale(template: string, options: number, locale: NSLocaleLike): string | null
  }
  readonly NSNumberFormatter: {
    readonly new: () => NSNumberFormatterLike
  }
  readonly NSNumber: {
    numberWithDouble(value: number): unknown
  }
  readonly interop: {
    readonly types: { readonly void: unknown }
  }
}

/** @internal */
export const isApple = (): boolean => typeof __APPLE__ !== "undefined" && __APPLE__

/** @internal */
export const isAndroid = (): boolean => typeof __ANDROID__ !== "undefined" && __ANDROID__

/** @internal */
export const apple = (): AppleGlobals => globalThis as unknown as AppleGlobals

/** @internal */
export interface JavaLocaleLike {
  toLanguageTag(): string
}

/** @internal */
export interface IcuTimeZoneLike {
  getID(): string
}

/** @internal */
export interface IcuSimpleDateFormatLike {
  setTimeZone(zone: IcuTimeZoneLike): void
  format(date: unknown): string
  toPattern(): string
}

/** @internal */
export interface IcuNumberFormatLike {
  setCurrency(currency: unknown): void
  setRoundingMode(mode: number): void
  setGroupingUsed(used: boolean): void
  setMinimumIntegerDigits(digits: number): void
  setMaximumFractionDigits(digits: number): void
  setMinimumFractionDigits(digits: number): void
  format(value: number): string
}

/** @internal */
export interface IcuDecimalFormatLike extends IcuNumberFormatLike {
  setSignificantDigitsUsed(used: boolean): void
  setMaximumSignificantDigits(digits: number): void
  setMinimumSignificantDigits(digits: number): void
}

/** @internal */
export interface AndroidGlobals {
  readonly java: {
    readonly util: {
      readonly Locale: {
        getDefault(): JavaLocaleLike
        forLanguageTag(tag: string): JavaLocaleLike
      }
      readonly Date: new(epochMs: number) => unknown
    }
  }
  readonly android: {
    readonly provider?: {
      readonly Settings?: {
        readonly Global?: {
          readonly ANIMATOR_DURATION_SCALE?: string
          getFloat?(resolver: unknown, name: string, def: number): number
        }
      }
    }
    readonly view?: {
      readonly Choreographer?: {
        getInstance(): {
          postFrameCallback(callback: unknown): void
          removeFrameCallback(callback: unknown): void
        }
        readonly FrameCallback: new(impl: { doFrame(frameTimeNanos: number): void }) => unknown
      }
    }
    readonly icu: {
      readonly util: {
        readonly TimeZone: {
          getTimeZone(id: string): IcuTimeZoneLike
          getDefault(): IcuTimeZoneLike
          getCanonicalID(id: string): string | null
        }
        readonly Currency: {
          getInstance(code: string): unknown
        }
      }
      readonly text: {
        readonly DateTimePatternGenerator: {
          getInstance(locale: JavaLocaleLike): { getBestPattern(skeleton: string): string }
        }
        readonly DateFormat: {
          getDateTimeInstance(dateStyle: number, timeStyle: number, locale: JavaLocaleLike): unknown
        }
        readonly SimpleDateFormat: new(pattern: string, locale: JavaLocaleLike) => IcuSimpleDateFormatLike
        readonly NumberFormat: {
          getInstance(locale: JavaLocaleLike, style: number): IcuNumberFormatLike
        }
        readonly DecimalFormat: InstanceOf<IcuDecimalFormatLike>
      }
    }
  }
}

/** @internal */
export const androidRuntime = (): AndroidGlobals => globalThis as unknown as AndroidGlobals
