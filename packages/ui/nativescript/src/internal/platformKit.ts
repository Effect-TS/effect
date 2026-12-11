/**
 * The iOS, Android, WinRT and GTK globals the keyboard, motion and platform
 * modules call, typed for the members they use. They exist only on a device
 * or desktop runtime, so read them after checking the platform.
 */

/** @internal */
export interface CGPointLike {
  readonly x: number
  readonly y: number
}

/** @internal */
export interface CGRectLike {
  readonly origin: CGPointLike
  readonly size: { readonly width: number; readonly height: number }
}

/** @internal */
export interface NSDictionaryLike {
  objectForKey(key: unknown): unknown
}

/** @internal */
export interface NSNotificationLike {
  readonly userInfo: NSDictionaryLike | null
}

/** @internal */
export interface CGAffineTransformLike {
  readonly a: number
  readonly b: number
  readonly c: number
  readonly d: number
  readonly tx: number
  readonly ty: number
}

/** @internal */
export interface AnimatableUIView {
  alpha: number
  transform: CGAffineTransformLike
}

/** @internal */
export interface AppleKitGlobals {
  readonly UIApplication: {
    readonly sharedApplication: {
      readonly keyWindow?: { readonly bounds: CGRectLike } | null
      readonly connectedScenes?: {
        readonly allObjects: {
          readonly count: number
          objectAtIndex(index: number): {
            readonly windows?: {
              readonly count: number
              objectAtIndex(index: number): { readonly bounds: CGRectLike; readonly isKeyWindow?: boolean }
            }
          }
        }
      }
      sendActionToFromForEvent(action: string, to: unknown, from: unknown, event: unknown): boolean
    }
  }
  readonly UIAccessibilityIsReduceMotionEnabled?: (() => boolean) | undefined
  readonly NSNotificationCenter: {
    readonly defaultCenter: {
      addObserverForNameObjectQueueUsingBlock(
        name: unknown,
        object: unknown,
        queue: unknown,
        block: (notification: NSNotificationLike) => void
      ): unknown
      removeObserver(observer: unknown): void
    }
  }
  readonly NSOperationQueue: { readonly mainQueue: unknown }
  readonly UIScreen: { readonly mainScreen: { readonly bounds: CGRectLike } }
  readonly UIKeyboardWillChangeFrameNotification: unknown
  readonly UIKeyboardWillHideNotification: unknown
  readonly UIKeyboardFrameEndUserInfoKey: unknown
  readonly UIKeyboardAnimationDurationUserInfoKey: unknown
  readonly UIView: {
    animateWithDurationDelayUsingSpringWithDampingInitialSpringVelocityOptionsAnimationsCompletion(
      duration: number,
      delay: number,
      damping: number,
      velocity: number,
      options: number,
      animations: () => void,
      completion: ((finished: boolean) => void) | null
    ): void
    animateWithDurationDelayOptionsAnimationsCompletion(
      duration: number,
      delay: number,
      options: number,
      animations: () => void,
      completion: ((finished: boolean) => void) | null
    ): void
  }
  readonly CGAffineTransformIdentity: CGAffineTransformLike
  readonly CGAffineTransformTranslate: (t: CGAffineTransformLike, x: number, y: number) => CGAffineTransformLike
  readonly CGAffineTransformScale: (t: CGAffineTransformLike, x: number, y: number) => CGAffineTransformLike
  readonly CGAffineTransformRotate: (t: CGAffineTransformLike, angle: number) => CGAffineTransformLike
  readonly UISelectionFeedbackGenerator: { new: () => { selectionChanged(): void } }
  readonly UIImpactFeedbackGenerator: {
    alloc(): { initWithStyle(style: number): { impactOccurred(): void } }
  }
  readonly UINotificationFeedbackGenerator: { new: () => { notificationOccurred(type: number): void } }
  readonly UIPasteboard: { readonly generalPasteboard: { string: string | null; readonly hasStrings?: boolean } }
}

/** @internal */
export const appleKit = (): AppleKitGlobals => globalThis as unknown as AppleKitGlobals

/** @internal */
export interface AndroidViewPropertyAnimatorLike {
  setDuration(ms: number): AndroidViewPropertyAnimatorLike
  setStartDelay(ms: number): AndroidViewPropertyAnimatorLike
  setInterpolator(interpolator: unknown): AndroidViewPropertyAnimatorLike
  alpha(value: number): AndroidViewPropertyAnimatorLike
  translationX(value: number): AndroidViewPropertyAnimatorLike
  translationY(value: number): AndroidViewPropertyAnimatorLike
  scaleX(value: number): AndroidViewPropertyAnimatorLike
  scaleY(value: number): AndroidViewPropertyAnimatorLike
  rotation(value: number): AndroidViewPropertyAnimatorLike
  start(): void
}

/** @internal */
export interface AndroidViewLike {
  setAlpha(value: number): void
  setTranslationX(value: number): void
  setTranslationY(value: number): void
  setScaleX(value: number): void
  setScaleY(value: number): void
  setRotation(value: number): void
  getResources(): { getDisplayMetrics(): { readonly density: number } | null } | null
  getWindowToken(): unknown
  getViewTreeObserver?(): {
    addOnGlobalLayoutListener(listener: unknown): void
    removeOnGlobalLayoutListener(listener: unknown): void
  } | null
  animate(): AndroidViewPropertyAnimatorLike
}

/** @internal */
export interface AndroidActivityLike {
  getCurrentFocus?(): AndroidViewLike | null
  getWindow?(): { getDecorView?(): AndroidViewLike | null } | null
}

/** @internal */
export interface AndroidVibratorLike {
  hasVibrator(): boolean
  vibrate(effect: unknown): void
}

/** @internal */
export interface AndroidClipboardManagerLike {
  setPrimaryClip(clip: unknown): void
  getPrimaryClip(): {
    getItemCount?(): number
    getItemAt(index: number): { getText(): { toString(): string } | null } | null
  } | null
}

/** @internal */
export interface AndroidInputMethodManagerLike {
  hideSoftInputFromWindow(token: unknown, flags: number): boolean
}

/** @internal */
export interface WindowInsetsCompatLike {
  isVisible(type: number): boolean
  getInsets(type: number): { readonly bottom: number }
}

type Interpolator = new(...args: Array<number>) => unknown

/** @internal */
export interface AndroidKitGlobals {
  readonly android: {
    readonly content: {
      readonly Context: {
        readonly VIBRATOR_SERVICE: string
        readonly CLIPBOARD_SERVICE: string
        readonly INPUT_METHOD_SERVICE: string
      }
      readonly ClipData: { newPlainText(label: string, text: string): unknown }
    }
    readonly os: {
      readonly VibrationEffect: { createOneShot(ms: number, amplitude: number): unknown }
    }
    readonly view: {
      readonly ViewTreeObserver?: {
        readonly OnGlobalLayoutListener: new(implementation: { onGlobalLayout(): void }) => unknown
      }
      readonly animation: {
        readonly OvershootInterpolator: Interpolator
        readonly LinearInterpolator: Interpolator
        readonly AccelerateInterpolator: Interpolator
        readonly AccelerateDecelerateInterpolator: Interpolator
        readonly DecelerateInterpolator: Interpolator
      }
    }
  }
  readonly androidx?: {
    readonly core: {
      readonly view: {
        readonly OnApplyWindowInsetsListener: new(implementation: {
          onApplyWindowInsets(view: AndroidViewLike, insets: WindowInsetsCompatLike): WindowInsetsCompatLike
        }) => unknown
        readonly WindowInsetsCompat: {
          readonly Type: {
            ime(): number
            navigationBars?(): number
          }
        }
        readonly ViewCompat: {
          getRootWindowInsets?(view: AndroidViewLike): WindowInsetsCompatLike | null
          onApplyWindowInsets(view: AndroidViewLike, insets: WindowInsetsCompatLike): WindowInsetsCompatLike
          setOnApplyWindowInsetsListener(view: AndroidViewLike, listener: unknown): void
        }
      }
    }
  } | undefined
}

/** @internal */
export const androidKit = (): AndroidKitGlobals => globalThis as unknown as AndroidKitGlobals

/** @internal */
export interface DesktopGlobals {
  readonly isWindows?: boolean | undefined
  readonly isLinux?: boolean | undefined
  readonly Windows?: {
    readonly ApplicationModel?: {
      readonly DataTransfer?: {
        readonly DataPackage?: new() => { SetText(text: string): void }
        readonly Clipboard?: { SetContent(content: unknown): void }
      }
    }
  } | undefined
  readonly gdk_display_get_default?: (() => unknown) | undefined
  readonly gdk_display_get_clipboard?: ((display: unknown) => unknown) | undefined
  readonly gdk_clipboard_set_text?: ((clipboard: unknown, text: string) => void) | undefined
}

/** @internal */
export const desktop = (): DesktopGlobals => globalThis as unknown as DesktopGlobals
