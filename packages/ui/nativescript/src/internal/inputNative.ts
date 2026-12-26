/**
 * Native text-input behavior for MasonKit `<input>` / `<textarea>` on iOS:
 * keyboard traits from HTML attributes (`type`, `inputmode`, `autocapitalize`,
 * `autocorrect`, `spellcheck`, `enterkeyhint`, `autocomplete`) and UIKit
 * edit/Return notifications that MasonKit does not forward to JS for every
 * input type (secure text entry in particular).
 */
import type { View as NSView } from "@nativescript/core"
import { apple, isApple, type UITextInputLike, type UITouchLike, type UIViewLike } from "./platform.ts"

export interface NativeInputHooks {
  /** The text changed natively. */
  readonly onEdit: () => void
  /** Return was pressed in a single-line field. */
  readonly onReturn: () => void
}

// UIKit enum values (the typings declare them as ambient const enums).
const KeyboardType = {
  Default: 0,
  URL: 3,
  NumberPad: 4,
  PhonePad: 5,
  EmailAddress: 7,
  DecimalPad: 8,
  WebSearch: 10
} as const
const ReturnKeyType = { Default: 0, Go: 1, Next: 4, Search: 6, Send: 7, Done: 9 } as const
const Autocapitalization = { None: 0, Words: 1, Sentences: 2, AllCharacters: 3 } as const
const Autocorrection = { Default: 0, No: 1, Yes: 2 } as const
const SpellChecking = { Default: 0, No: 1, Yes: 2 } as const
const ControlEvents = { EditingChanged: 1 << 17, EditingDidEndOnExit: 1 << 19, AllEvents: 0xffffffff } as const

type AnyRecord = Record<string, unknown>

function attr(view: NSView, name: string): string | undefined {
  const value = (view as unknown as AnyRecord)[name]
  return typeof value === "string" ? value.trim().toLowerCase() : undefined
}

/** The UITextField / UITextView MasonKit hosts for an input, if created yet. */
function findTextControl(view: NSView): UITextInputLike | undefined {
  const { UITextField, UITextView } = apple()
  const host = (view as unknown as { ios?: { uiView?: UIViewLike } }).ios
  const root = host?.uiView ?? (host as unknown as UIViewLike | undefined)
  if (!root) return undefined
  const queue: Array<UIViewLike> = [root]
  for (let i = 0; i < queue.length && i < 64; i++) {
    const v = queue[i]!
    if (v instanceof UITextField || v instanceof UITextView) return v
    const subs = v.subviews
    for (let j = 0; j < subs.count; j++) queue.push(subs.objectAtIndex(j))
  }
  return undefined
}

function keyboardTypeFor(type: string, inputmode: string | undefined): number {
  switch (inputmode ?? "") {
    case "numeric":
      return KeyboardType.NumberPad
    case "decimal":
      return KeyboardType.DecimalPad
    case "tel":
      return KeyboardType.PhonePad
    case "email":
      return KeyboardType.EmailAddress
    case "url":
      return KeyboardType.URL
    case "search":
      return KeyboardType.WebSearch
    case "text":
      return KeyboardType.Default
  }
  switch (type) {
    case "email":
      return KeyboardType.EmailAddress
    case "url":
      return KeyboardType.URL
    case "tel":
      return KeyboardType.PhonePad
    case "number":
      return KeyboardType.DecimalPad
    case "search":
      return KeyboardType.WebSearch
    default:
      return KeyboardType.Default
  }
}

function returnKeyFor(hint: string | undefined, type: string): number {
  switch (hint ?? (type === "search" ? "search" : "")) {
    case "go":
      return ReturnKeyType.Go
    case "done":
      return ReturnKeyType.Done
    case "next":
      return ReturnKeyType.Next
    case "search":
      return ReturnKeyType.Search
    case "send":
      return ReturnKeyType.Send
    default:
      return ReturnKeyType.Default
  }
}

function contentTypeFor(autocomplete: string | undefined, type: string): string | null {
  const ui = apple()
  const token = (autocomplete ?? "").split(/\s+/).pop() ?? ""
  switch (token) {
    case "email":
      return ui.UITextContentTypeEmailAddress
    case "username":
      return ui.UITextContentTypeUsername
    case "current-password":
      return ui.UITextContentTypePassword
    case "new-password":
      return ui.UITextContentTypeNewPassword
    case "one-time-code":
      return ui.UITextContentTypeOneTimeCode
    case "tel":
      return ui.UITextContentTypeTelephoneNumber
    case "url":
      return ui.UITextContentTypeURL
    case "name":
      return ui.UITextContentTypeName
    case "off":
      return null
  }
  switch (type) {
    case "email":
      return ui.UITextContentTypeEmailAddress
    case "password":
      return ui.UITextContentTypePassword
    case "tel":
      return ui.UITextContentTypeTelephoneNumber
    case "url":
      return ui.UITextContentTypeURL
    default:
      return null
  }
}

/** Types whose value is an identifier, not prose: never capitalised or corrected. */
const VERBATIM_TYPES: ReadonlySet<string> = new Set(["email", "password", "url", "tel", "number", "search"])

function autocapitalizationFor(value: string | undefined, type: string): number {
  switch (value) {
    case "off":
    case "none":
      return Autocapitalization.None
    case "on":
    case "sentences":
      return Autocapitalization.Sentences
    case "words":
      return Autocapitalization.Words
    case "characters":
      return Autocapitalization.AllCharacters
  }
  return VERBATIM_TYPES.has(type) ? Autocapitalization.None : Autocapitalization.Sentences
}

function applyTraits(view: NSView, control: UITextInputLike, tag: string): void {
  const type = tag === "textarea" ? "textarea" : attr(view, "type") ?? "text"
  const verbatim = VERBATIM_TYPES.has(type)
  control.keyboardType = keyboardTypeFor(type, attr(view, "inputmode"))
  control.autocapitalizationType = autocapitalizationFor(attr(view, "autocapitalize"), type)
  const autocorrect = attr(view, "autocorrect")
  control.autocorrectionType = autocorrect === "on" ?
    Autocorrection.Yes
    : autocorrect === "off" || verbatim ?
    Autocorrection.No
    : Autocorrection.Default
  const spellcheck = attr(view, "spellcheck")
  control.spellCheckingType = spellcheck === "true" ?
    SpellChecking.Yes
    : spellcheck === "false" || verbatim ?
    SpellChecking.No
    : SpellChecking.Default
  control.returnKeyType = returnKeyFor(attr(view, "enterkeyhint"), type)
  const contentType = contentTypeFor(attr(view, "autocomplete"), type)
  control.textContentType = contentType
}

interface InputTarget {
  hooks?: NativeInputHooks | undefined
  editingChanged(): void
  returnPressed(): void
}

let TargetClass: (new() => InputTarget) | undefined

function targetClass(): new() => InputTarget {
  const { NSObject, interop } = apple()
  TargetClass ??= NSObject.extend<InputTarget>(
    {
      editingChanged() {
        this.hooks?.onEdit()
      },
      returnPressed() {
        this.hooks?.onReturn()
      }
    },
    {
      name: "NSEffectUIInputTarget",
      exposedMethods: {
        editingChanged: { returns: interop.types.void, params: [] },
        returnPressed: { returns: interop.types.void, params: [] }
      }
    }
  )
  return TargetClass
}

interface Attached {
  readonly control: UITextInputLike
  readonly target: InputTarget
}

const attached = new WeakMap<NSView, Attached>()
const hooksByView = new WeakMap<NSView, NativeInputHooks>()

/**
 * Applies keyboard traits and (re)attaches edit/Return notifications to the
 * native control currently backing `view`. MasonKit can replace that control
 * when `type` changes, so call again after every type/trait attribute change.
 */
export function syncNativeInput(view: NSView, tag: string): void {
  if (!isApple()) return
  const { UITextField } = apple()
  let control: UITextInputLike | undefined
  try {
    control = findTextControl(view)
  } catch {
    return
  }
  if (!control) return
  try {
    applyTraits(view, control, tag)
  } catch {
    // Traits are best-effort; a control may reject one.
  }

  const hooks = hooksByView.get(view)
  const current = attached.get(view)
  if (current?.control === control) {
    if (hooks) current.target.hooks = hooks
    return
  }
  if (current && current.control instanceof UITextField) {
    current.control.removeTargetActionForControlEvents(current.target, null, ControlEvents.AllEvents)
  }
  if (!hooks || !(control instanceof UITextField)) {
    attached.delete(view)
    return
  }
  const target = new (targetClass())()
  target.hooks = hooks
  control.addTargetActionForControlEvents(target, "editingChanged", ControlEvents.EditingChanged)
  control.addTargetActionForControlEvents(target, "returnPressed", ControlEvents.EditingDidEndOnExit)
  attached.set(view, { control, target })
}

/** Registers edit/Return callbacks for `view`; they attach on the next sync. */
export function setNativeInputHooks(view: NSView, tag: string, hooks: NativeInputHooks): void {
  hooksByView.set(view, hooks)
  syncNativeInput(view, tag)
}

/** Dismisses the software keyboard for whichever field has focus. */
export function dismissKeyboard(): void {
  if (!isApple()) return
  try {
    const app = apple().UIApplication.sharedApplication
    app.sendActionToFromForEvent("resignFirstResponder", null, null, null)
  } catch {
    // No app outside a running runtime.
  }
}

function isTextInputView(view: UIViewLike | null | undefined): boolean {
  const { UITextField, UITextView } = apple()
  let v: UIViewLike | null | undefined = view
  for (let depth = 0; v && depth < 12; depth++) {
    if (v instanceof UITextField || v instanceof UITextView) return true
    v = v.superview
  }
  return false
}

interface DismissTarget {
  tapped(): void
  gestureRecognizerShouldReceiveTouch(recognizer: unknown, touch: UITouchLike): boolean
  gestureRecognizerShouldRecognizeSimultaneouslyWithGestureRecognizer(): boolean
}

let DismissClass: (new() => DismissTarget) | undefined

function dismissClass(): new() => DismissTarget {
  const { NSObject, UIGestureRecognizerDelegate, interop } = apple()
  DismissClass ??= NSObject.extend<DismissTarget>(
    {
      tapped() {
        dismissKeyboard()
      },
      gestureRecognizerShouldReceiveTouch(_recognizer, touch) {
        return !isTextInputView(touch.view)
      },
      gestureRecognizerShouldRecognizeSimultaneouslyWithGestureRecognizer() {
        return true
      }
    },
    {
      name: "NSEffectUIDismissKeyboardTarget",
      protocols: [UIGestureRecognizerDelegate],
      exposedMethods: {
        tapped: { returns: interop.types.void, params: [] }
      }
    }
  )
  return DismissClass
}

const dismissInstalled = new WeakMap<NSView, { readonly target: DismissTarget; readonly recognizer: unknown }>()

/**
 * Dismisses the software keyboard when the user taps anywhere in `view` that
 * is not a text field, as tapping outside a focused field does in a browser.
 * The recognizer never cancels touches and recognizes alongside MasonKit's,
 * so taps still reach the element underneath. Returns an uninstaller.
 */
export function installTapToDismissKeyboard(view: NSView): () => void {
  if (!isApple()) return () => {}
  const native = (view as unknown as { nativeViewProtected?: UIViewLike }).nativeViewProtected
  if (!native) return () => {}
  const prev = dismissInstalled.get(view)
  if (prev !== undefined) {
    native.removeGestureRecognizer(prev.recognizer)
    dismissInstalled.delete(view)
  }
  const target = new (dismissClass())()
  const recognizer = apple().UITapGestureRecognizer.alloc().initWithTargetAction(target, "tapped")
  recognizer.cancelsTouchesInView = false
  recognizer.delegate = target
  // Retain both target and recognizer strongly: UIKit holds weak refs to target
  // and delegate, so letting `target` be GC'd causes EXC_BAD_ACCESS on tap.
  dismissInstalled.set(view, { target, recognizer })
  native.addGestureRecognizer(recognizer)
  return () => {
    if (dismissInstalled.get(view)?.recognizer === recognizer) {
      dismissInstalled.delete(view)
    }
    recognizer.delegate = null
    native.removeGestureRecognizer(recognizer)
  }
}
