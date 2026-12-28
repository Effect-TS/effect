// Adapted from Vitest 5.1.2, dist/chunks/index.C7Nn66Gy.js (MIT, see package LICENSE).
// SHA-256 1a2d8609e46aec5834a7b8cb7e90abe8b8455d767305852d885fe3067c421ae3
// To refresh the lists, copy the LIVING_KEYS and OTHER_KEYS declarations
// from the pinned npm chunk, convert tabs to two spaces, drop the trailing
// semicolons and separate the declarations with a blank line. The local
// populateGlobal implementation also restores descriptors on setup failure
// and on Layer release. Keep those changes when comparing with Vitest.
//
// - every key of the window that `globalThis` lacks;
// - the keys of `KEYS` (and, for happy-dom, `HAPPY_DOM_KEYS`) even when
//   `globalThis` has them, as a browser defines them differently;
// - `window`, `self`, `top` and `parent` are `globalThis`.

const LIVING_KEYS = [
  "DOMException",
  "EventTarget",
  "NamedNodeMap",
  "Node",
  "Attr",
  "Element",
  "DocumentFragment",
  "DOMImplementation",
  "Document",
  "XMLDocument",
  "CharacterData",
  "Text",
  "CDATASection",
  "ProcessingInstruction",
  "Comment",
  "DocumentType",
  "NodeList",
  "RadioNodeList",
  "HTMLCollection",
  "HTMLOptionsCollection",
  "DOMStringMap",
  "DOMTokenList",
  "StyleSheetList",
  "HTMLElement",
  "HTMLHeadElement",
  "HTMLTitleElement",
  "HTMLBaseElement",
  "HTMLLinkElement",
  "HTMLMetaElement",
  "HTMLStyleElement",
  "HTMLBodyElement",
  "HTMLHeadingElement",
  "HTMLParagraphElement",
  "HTMLHRElement",
  "HTMLPreElement",
  "HTMLUListElement",
  "HTMLOListElement",
  "HTMLLIElement",
  "HTMLMenuElement",
  "HTMLDListElement",
  "HTMLDivElement",
  "HTMLAnchorElement",
  "HTMLAreaElement",
  "HTMLBRElement",
  "HTMLButtonElement",
  "HTMLCanvasElement",
  "HTMLDataElement",
  "HTMLDataListElement",
  "HTMLDetailsElement",
  "HTMLDialogElement",
  "HTMLDirectoryElement",
  "HTMLFieldSetElement",
  "HTMLFontElement",
  "HTMLFormElement",
  "HTMLHtmlElement",
  "HTMLImageElement",
  "HTMLInputElement",
  "HTMLLabelElement",
  "HTMLLegendElement",
  "HTMLMapElement",
  "HTMLMarqueeElement",
  "HTMLMediaElement",
  "HTMLMeterElement",
  "HTMLModElement",
  "HTMLOptGroupElement",
  "HTMLOptionElement",
  "HTMLOutputElement",
  "HTMLPictureElement",
  "HTMLProgressElement",
  "HTMLQuoteElement",
  "HTMLScriptElement",
  "HTMLSelectElement",
  "HTMLSlotElement",
  "HTMLSourceElement",
  "HTMLSpanElement",
  "HTMLTableCaptionElement",
  "HTMLTableCellElement",
  "HTMLTableColElement",
  "HTMLTableElement",
  "HTMLTimeElement",
  "HTMLTableRowElement",
  "HTMLTableSectionElement",
  "HTMLTemplateElement",
  "HTMLTextAreaElement",
  "HTMLUnknownElement",
  "HTMLFrameElement",
  "HTMLFrameSetElement",
  "HTMLIFrameElement",
  "HTMLEmbedElement",
  "HTMLObjectElement",
  "HTMLParamElement",
  "HTMLVideoElement",
  "HTMLAudioElement",
  "HTMLTrackElement",
  "HTMLFormControlsCollection",
  "SVGElement",
  "SVGGraphicsElement",
  "SVGSVGElement",
  "SVGTitleElement",
  "SVGAnimatedString",
  "SVGNumber",
  "SVGStringList",
  "Event",
  "CloseEvent",
  "CustomEvent",
  "MessageEvent",
  "ErrorEvent",
  "HashChangeEvent",
  "PopStateEvent",
  "StorageEvent",
  "ProgressEvent",
  "PageTransitionEvent",
  "SubmitEvent",
  "UIEvent",
  "FocusEvent",
  "InputEvent",
  "MouseEvent",
  "KeyboardEvent",
  "TouchEvent",
  "CompositionEvent",
  "WheelEvent",
  "BarProp",
  "External",
  "Location",
  "History",
  "Screen",
  "Crypto",
  "Performance",
  "Navigator",
  "PluginArray",
  "MimeTypeArray",
  "Plugin",
  "MimeType",
  "FileReader",
  "FormData",
  "Blob",
  "File",
  "FileList",
  "ValidityState",
  "DOMParser",
  "XMLSerializer",
  "XMLHttpRequestEventTarget",
  "XMLHttpRequestUpload",
  "XMLHttpRequest",
  "WebSocket",
  "NodeFilter",
  "NodeIterator",
  "TreeWalker",
  "AbstractRange",
  "Range",
  "StaticRange",
  "Selection",
  "Storage",
  "CustomElementRegistry",
  "ShadowRoot",
  "MutationObserver",
  "MutationRecord",
  "Uint8Array",
  "Uint16Array",
  "Uint32Array",
  "Uint8ClampedArray",
  "Int8Array",
  "Int16Array",
  "Int32Array",
  "Float32Array",
  "Float64Array",
  "ArrayBuffer",
  "DOMRectReadOnly",
  "DOMRect",
  "Image",
  "Audio",
  "Option",
  "CSS"
]

const OTHER_KEYS = [
  "addEventListener",
  "alert",
  "blur",
  "cancelAnimationFrame",
  "close",
  "confirm",
  "createPopup",
  "dispatchEvent",
  "document",
  "focus",
  "frames",
  "getComputedStyle",
  "history",
  "innerHeight",
  "innerWidth",
  "length",
  "localStorage",
  "location",
  "matchMedia",
  "moveBy",
  "moveTo",
  "name",
  "navigator",
  "open",
  "outerHeight",
  "outerWidth",
  "pageXOffset",
  "pageYOffset",
  "parent",
  "postMessage",
  "print",
  "prompt",
  "removeEventListener",
  "requestAnimationFrame",
  "resizeBy",
  "resizeTo",
  "screen",
  "screenLeft",
  "screenTop",
  "screenX",
  "screenY",
  "scroll",
  "scrollBy",
  "scrollLeft",
  "scrollTo",
  "scrollTop",
  "scrollX",
  "scrollY",
  "self",
  "sessionStorage",
  "stop",
  "top",
  "Window",
  "window"
]

// The keys installed from the window even when `globalThis` has them
const KEYS: ReadonlyArray<string> = [...LIVING_KEYS, ...OTHER_KEYS]

// The keys a happy-dom window adds to `KEYS`: its fetch API, which jsdom does
// not have, and the classes that go with it
export const HAPPY_DOM_KEYS: ReadonlyArray<string> = [
  "Request",
  "Response",
  "MessagePort",
  "fetch",
  "Headers",
  "AbortController",
  "AbortSignal",
  "URL",
  "URLSearchParams",
  "FormData"
]

const skipKeys = ["window", "self", "top", "parent"]

const isClassLikeName = (name: string): boolean => name[0] === name[0].toUpperCase()

// Installs the keys of `win` on `global`, as Vitest's `populateGlobal` does
// with `bindFunctions`: every key of `win` that `global` lacks, and the keys of
// `KEYS` and `additionalKeys` that it has. Each is a getter that reads the
// window (its functions bound to it), and a setter that writes both. `window`,
// `self`, `top` and `parent` become `global`. Restore exactly the descriptors we replaced,
// including any extra globals installed by the environment.
export const populateGlobal = (
  global: any,
  win: any,
  additionalKeys: ReadonlyArray<string> = [],
  extra: ReadonlyArray<string> = []
): () => void => {
  const overriddenKeys = new Set([...additionalKeys, ...KEYS])
  const keys = new Set(
    [...overriddenKeys, ...Object.getOwnPropertyNames(win)].filter((key) =>
      !skipKeys.includes(key) && (!(key in global) || overriddenKeys.has(key))
    )
  )
  const originals = new Map<string, PropertyDescriptor | undefined>()
  for (const key of [...keys, ...skipKeys, ...extra]) originals.set(key, Object.getOwnPropertyDescriptor(global, key))
  const restore = () => {
    for (const [key, descriptor] of originals) {
      if (descriptor === undefined) Reflect.deleteProperty(global, key)
      else Object.defineProperty(global, key, descriptor)
    }
  }
  try {
    const overrides = new Map<string, unknown>()
    for (const key of keys) {
      const bound = typeof win[key] === "function" && !isClassLikeName(key) && win[key].bind(win)
      Object.defineProperty(global, key, {
        get() {
          if (overrides.has(key)) return overrides.get(key)
          if (bound) return bound
          return win[key]
        },
        set(value) {
          overrides.set(key, value)
          // the window's own behaviour may depend on it, as `matchMedia` on
          // happy-dom does on `innerWidth`
          win[key] = value
        },
        configurable: true
      })
    }
    global.window = global
    global.self = global
    global.top = global
    global.parent = global
    // the document's window is the global too
    if (global.document && global.document.defaultView) {
      Object.defineProperty(global.document, "defaultView", {
        get: () => global,
        enumerable: true,
        configurable: true
      })
    }
    return restore
  } catch (cause) {
    restore()
    throw cause
  }
}
