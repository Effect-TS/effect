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
export interface CGRectLike {
  readonly origin: { readonly x: number; readonly y: number }
  readonly size: { readonly width: number; readonly height: number }
}

/** @internal */
export interface UIEdgeInsetsLike {
  readonly top: number
  readonly right: number
  readonly bottom: number
  readonly left: number
}

/** @internal */
export interface UIColorLike {
  readonly CGColor: unknown
}

/** @internal */
export interface CALayerLike {
  readonly sublayers: NSArrayLike<CALayerLike> | null
  addSublayer(layer: CALayerLike): void
  removeFromSuperlayer(): void
}

/** @internal */
export interface CAShapeLayerLike extends CALayerLike {
  frame: CGRectLike
  contentsScale: number
  path: unknown
  fillColor: unknown
  fillRule: string
  strokeColor: unknown
  lineWidth: number
  lineCap: string
  lineJoin: string
  miterLimit: number
  lineDashPattern: unknown
  lineDashPhase: number
  opacity: number
}

/** @internal */
export interface UIBezierPathLike {
  readonly CGPath: unknown
  moveToPoint(point: unknown): void
  addLineToPoint(point: unknown): void
  addCurveToPointControlPoint1ControlPoint2(point: unknown, control1: unknown, control2: unknown): void
  addQuadCurveToPointControlPoint(point: unknown, control: unknown): void
  closePath(): void
}

/** @internal */
export interface UIResponderLike {
  readonly nextResponder: UIResponderLike | null
}

/** @internal */
export interface UIViewLike extends UIResponderLike {
  readonly subviews: NSArrayLike<UIViewLike>
  readonly superview: UIViewLike | null
  readonly window: UIWindowLike | null
  readonly layer: CALayerLike
  readonly bounds: CGRectLike
  readonly traitCollection: { readonly displayScale: number } | null
  frame: CGRectLike
  hidden: boolean
  backgroundColor: UIColorLike | null
  autoresizingMask: number
  autoresizesSubviews: boolean
  userInteractionEnabled: boolean
  clipsToBounds: boolean
  addSubview(view: UIViewLike): void
  removeFromSuperview(): void
  setNeedsLayout(): void
  addGestureRecognizer(recognizer: unknown): void
  removeGestureRecognizer(recognizer: unknown): void
}

/** @internal */
export interface UIWindowLike extends UIViewLike {
  readonly safeAreaInsets: UIEdgeInsetsLike
}

/** @internal */
export interface UIImageViewLike extends UIViewLike {
  image: unknown
  contentMode: number
}

/** @internal */
export interface UISheetPresentationControllerLike {
  detents: unknown
  prefersGrabberVisible: boolean
  prefersScrollingExpandsWhenScrolledToEdge: boolean
  preferredCornerRadius: number
  largestUndimmedDetentIdentifier: string | null
}

/** @internal */
export interface UIViewControllerLike extends UIResponderLike {
  readonly view: UIViewLike
  readonly parentViewController: UIViewControllerLike | null
  readonly sheetPresentationController: UISheetPresentationControllerLike | null
  modalPresentationStyle: number
  modalInPresentation: boolean
  addChildViewController(child: UIViewControllerLike): void
  didMoveToParentViewController(parent: UIViewControllerLike): void
  willMoveToParentViewController(parent: UIViewControllerLike | null): void
  removeFromParentViewController(): void
}

/** @internal */
export interface KeyValueObservableLike {
  addObserverForKeyPathOptionsContext(observer: unknown, keyPath: string, options: number, context: unknown): void
  removeObserverForKeyPath(observer: unknown, keyPath: string): void
}

/** @internal */
export interface AVPlayerItemLike extends KeyValueObservableLike {
  readonly status: number
}

/** @internal */
export interface AVPlayerLike extends KeyValueObservableLike {
  readonly timeControlStatus: number
  muted: boolean
  actionAtItemEnd: number
  play(): void
  pause(): void
  seekToTime(time: unknown): void
  replaceCurrentItemWithPlayerItem(item: AVPlayerItemLike | null): void
}

/** @internal */
export interface AVPlayerViewControllerLike extends UIViewControllerLike {
  readonly contentOverlayView: UIViewLike | null
  player: AVPlayerLike | null
  videoGravity: string
  showsPlaybackControls: boolean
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
    extend<T extends object>(members: T, options?: ObjCExtendOptions): new() => T
  }
  readonly UIView: InstanceOf<UIViewLike> & {
    extend<T extends object>(members: T): new() => UIViewLike & T
    readonly prototype: { layoutSubviews(): void }
  }
  readonly UIWindow: InstanceOf<UIWindowLike>
  readonly UIViewController: InstanceOf<UIViewControllerLike>
  readonly UIImageView: {
    alloc(): { initWithImage(image: unknown): UIImageViewLike }
  }
  readonly UIColor: {
    readonly clearColor: UIColorLike
    colorWithRedGreenBlueAlpha(red: number, green: number, blue: number, alpha: number): UIColorLike
  }
  readonly UIBezierPath: {
    bezierPath(): UIBezierPathLike
  }
  readonly UIDevice: {
    readonly currentDevice: { readonly systemVersion: string }
  }
  readonly UISheetPresentationControllerDetent: {
    mediumDetent(): unknown
    largeDetent(): unknown
  }
  readonly UISheetPresentationControllerDetentIdentifierMedium: string
  readonly CGPointMake: (x: number, y: number) => unknown
  readonly CGRectEqualToRect: (a: CGRectLike, b: CGRectLike) => boolean
  readonly CATransaction: {
    begin(): void
    setDisableActions(disable: boolean): void
    commit(): void
  }
  readonly CAShapeLayer: {
    layer(): CAShapeLayerLike
  }
  readonly kCALineCapButt: string
  readonly kCALineCapRound: string
  readonly kCALineCapSquare: string
  readonly kCALineJoinMiter: string
  readonly kCALineJoinRound: string
  readonly kCALineJoinBevel: string
  readonly kCAFillRuleEvenOdd: string
  readonly kCAFillRuleNonZero: string
  readonly NSMutableArray: {
    array(): { addObject(object: unknown): void }
  }
  readonly NSURL: {
    URLWithString(url: string): unknown
    fileURLWithPath(path: string): unknown
  }
  readonly NSNotificationCenter: {
    readonly defaultCenter: {
      addObserverForNameObjectQueueUsingBlock(
        name: string,
        object: unknown,
        queue: unknown,
        block: (notification: unknown) => void
      ): unknown
      removeObserver(observer: unknown): void
    }
  }
  readonly NSOperationQueue: {
    readonly mainQueue: {
      addOperationWithBlock?(block: () => void): void
    }
  }
  readonly AVPlayer: {
    readonly new: () => AVPlayerLike
  }
  readonly AVPlayerItem: {
    playerItemWithURL(url: unknown): AVPlayerItemLike
  }
  readonly AVPlayerViewController: {
    readonly new: () => AVPlayerViewControllerLike
  }
  readonly AVURLAsset: {
    isPlayableExtendedMIMEType(type: string): boolean
  }
  readonly AVLayerVideoGravityResizeAspect: string
  readonly AVPlayerItemDidPlayToEndTimeNotification: string
  readonly kCMTimeZero: unknown
  readonly UITextField: InstanceOf<UITextFieldLike>
  readonly UITextView: InstanceOf<UITextInputLike>
  readonly UIApplication: {
    readonly sharedApplication: {
      readonly keyWindow: UIWindowLike | null
      readonly connectedScenes?: {
        readonly allObjects: NSArrayLike<{
          readonly activationState?: number
          readonly windows?: NSArrayLike<UIWindowLike & { readonly isKeyWindow?: boolean }>
        }>
      }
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
export interface AndroidRectLike {
  width(): number
  height(): number
}

/** @internal */
export interface AndroidDrawableLike {
  getBounds(): AndroidRectLike
  setBounds(left: number, top: number, right: number, bottom: number): void
  invalidateSelf(): void
}

/** @internal */
export interface AndroidPaintLike {
  setAntiAlias(on: boolean): void
  setColor(color: number): void
  setStyle(style: unknown): void
  setStrokeWidth(width: number): void
  setStrokeMiter(miter: number): void
  setStrokeCap(cap: unknown): void
  setStrokeJoin(join: unknown): void
  setPathEffect(effect: unknown): void
}

/** @internal */
export interface AndroidPathLike {
  moveTo(x: number, y: number): void
  lineTo(x: number, y: number): void
  cubicTo(x1: number, y1: number, x2: number, y2: number, x: number, y: number): void
  quadTo(x1: number, y1: number, x: number, y: number): void
  close(): void
  setFillType(type: unknown): void
}

/** @internal */
export interface AndroidCanvasLike {
  save(): number
  clipRect(left: number, top: number, right: number, bottom: number): boolean
  scale(sx: number, sy: number): void
  saveLayerAlpha(left: number, top: number, right: number, bottom: number, alpha: number): number
  drawPath(path: AndroidPathLike, paint: AndroidPaintLike): void
  restoreToCount(count: number): void
}

/** @internal */
export interface AndroidWindowInsetsLike {
  getInsets(
    types: number
  ): { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number }
  getSystemWindowInsetLeft(): number
  getSystemWindowInsetTop(): number
  getSystemWindowInsetRight(): number
  getSystemWindowInsetBottom(): number
}

/** @internal */
export interface AndroidViewLike {
  getWidth(): number
  getHeight(): number
  getContext(): unknown
  getResources(): unknown
  getRootView(): AndroidViewLike
  getRootWindowInsets(): AndroidWindowInsetsLike | null
  getOverlay(): { add(drawable: AndroidDrawableLike): void; remove(drawable: AndroidDrawableLike): void }
  addOnLayoutChangeListener(listener: unknown): void
  removeOnLayoutChangeListener(listener: unknown): void
  setPadding(left: number, top: number, right: number, bottom: number): void
  setBackground(drawable: AndroidDrawableLike | null): void
}

/** @internal */
export interface AndroidViewGroupLike extends AndroidViewLike {
  addView(view: AndroidViewLike, params: unknown): void
  removeView(view: AndroidViewLike): void
}

/** @internal */
export interface AndroidActivityLike {
  findViewById(id: number): AndroidViewGroupLike | null
}

/** @internal */
export interface AndroidWindowLike {
  getDecorView(): AndroidViewLike | null
  setBackgroundDrawable(drawable: AndroidDrawableLike): void
  clearFlags(flags: number): void
  setGravity(gravity: number): void
  setLayout(width: number, height: number): void
  setWindowAnimations(resource: number): void
}

/** @internal */
export interface AndroidDialogLike {
  getWindow(): AndroidWindowLike | null
  setCancelable(cancelable: boolean): void
  setCanceledOnTouchOutside(cancel: boolean): void
}

/** @internal */
export interface AndroidMediaPlayerLike {
  setLooping(looping: boolean): void
  setVolume(left: number, right: number): void
}

/** @internal */
export interface AndroidMediaControllerLike {
  setAnchorView(view: AndroidViewLike): void
  hide(): void
}

/** @internal */
export interface AndroidVideoViewLike extends AndroidViewLike {
  start(): void
  pause(): void
  stopPlayback(): void
  setVideoURI(uri: unknown): void
  setMediaController(controller: AndroidMediaControllerLike | null): void
  setOnPreparedListener(listener: unknown): void
  setOnCompletionListener(listener: unknown): void
  setOnErrorListener(listener: unknown): void
}

/** @internal */
export interface AndroidGlobals {
  /** NativeScript's constructor for Java arrays. */
  readonly Array: {
    create(elementType: string, length: number): Array<number>
  }
  readonly java: {
    readonly io: {
      readonly File: new(path: string) => unknown
    }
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
    readonly R: {
      readonly id: { readonly content: number }
      readonly style: { readonly Animation_InputMethod: number }
    }
    readonly os: {
      readonly Build: { readonly VERSION: { readonly SDK_INT: number } }
    }
    readonly net: {
      readonly Uri: {
        parse(url: string): unknown
        fromFile(file: unknown): unknown
      }
    }
    readonly graphics: {
      readonly Color: {
        readonly TRANSPARENT: number
        argb(alpha: number, red: number, green: number, blue: number): number
      }
      readonly Paint: (new() => AndroidPaintLike) & {
        readonly Style: { readonly FILL: unknown; readonly STROKE: unknown }
        readonly Cap: { readonly BUTT: unknown; readonly ROUND: unknown; readonly SQUARE: unknown }
        readonly Join: { readonly MITER: unknown; readonly ROUND: unknown; readonly BEVEL: unknown }
      }
      readonly Path: (new() => AndroidPathLike) & {
        readonly FillType: { readonly EVEN_ODD: unknown; readonly WINDING: unknown }
      }
      readonly DashPathEffect: new(intervals: unknown, phase: number) => unknown
      readonly PixelFormat: { readonly TRANSLUCENT: number }
      readonly drawable: {
        readonly Drawable: {
          extend<T extends object>(members: T): new() => AndroidDrawableLike & T
        }
        readonly ColorDrawable: new(color: number) => AndroidDrawableLike
        readonly BitmapDrawable: new(resources: unknown, bitmap: unknown) => AndroidDrawableLike
      }
    }
    readonly view: {
      readonly Choreographer?: {
        getInstance(): {
          postFrameCallback(callback: unknown): void
          removeFrameCallback(callback: unknown): void
        }
        readonly FrameCallback: new(impl: { doFrame(frameTimeNanos: number): void }) => unknown
      }
      readonly View: {
        readonly OnLayoutChangeListener: new(implementation: {
          onLayoutChange(view: unknown, left: number, top: number, right: number, bottom: number): void
        }) => unknown
      }
      readonly ViewGroup: {
        readonly LayoutParams: { readonly MATCH_PARENT: number; readonly WRAP_CONTENT: number }
      }
      readonly WindowManager: {
        readonly LayoutParams: { readonly FLAG_DIM_BEHIND: number }
      }
      readonly WindowInsets: {
        readonly Type: { systemBars(): number; displayCutout(): number }
      }
      readonly Gravity: { readonly BOTTOM: number }
    }
    readonly widget: {
      readonly FrameLayout: {
        readonly LayoutParams: new(width: number, height: number) => unknown
      }
      readonly VideoView: {
        extend<T extends object>(members: T): new(context: unknown) => AndroidVideoViewLike & T
      }
      readonly MediaController: new(context: unknown) => AndroidMediaControllerLike
    }
    readonly media: {
      readonly MediaPlayer: {
        readonly OnPreparedListener: new(implementation: {
          onPrepared(player: AndroidMediaPlayerLike): void
        }) => unknown
        readonly OnCompletionListener: new(implementation: { onCompletion(): void }) => unknown
        readonly OnErrorListener: new(implementation: { onError(): boolean }) => unknown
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
