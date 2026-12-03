import EffectUINative
import React
import React_RCTAppDelegate
import ReactAppDependencyProvider
import SwiftUI

@main
struct EffectUiApp: App {
  @NSApplicationDelegateAdaptor(AppDelegate.self) var appDelegate

  var body: some Scene {
    Window("EffectUi", id: "main") {
      ReactNativeView(factory: appDelegate.reactNativeFactory)
        .effectUIWindow(backdrop: .glass, toolbar: .unifiedInset)
    }
    .windowStyle(.hiddenTitleBar)
    .defaultSize(width: 1280, height: 720)
  }
}

class AppDelegate: NSObject, NSApplicationDelegate {
  private let reactNativeDelegate: ReactNativeDelegate
  let reactNativeFactory: RCTReactNativeFactory

  override init() {
    let delegate = ReactNativeDelegate()
    let factory = RCTReactNativeFactory(delegate: delegate)
    delegate.dependencyProvider = RCTAppDependencyProvider()

    reactNativeDelegate = delegate
    reactNativeFactory = factory
    super.init()
    // Before React Native starts. The shared app renders it on Controls.
    EffectUI.register("AppBadge", props: ["count", "badgeColor"]) { AppBadge($0) }
  }
}

class ReactNativeDelegate: RCTDefaultReactNativeFactoryDelegate {
  override func sourceURL(for bridge: RCTBridge) -> URL? {
    bundleURL()
  }

  override func bundleURL() -> URL? {
#if DEBUG
    RCTBundleURLProvider.sharedSettings().jsBundleURL(forBundleRoot: "index")
#else
    Bundle.main.url(forResource: "main", withExtension: "jsbundle")
#endif
  }

  override func customize(_ rootView: RCTRootView) {
    EffectUIWindow.transparentRoot(rootView)
  }
}

struct ReactNativeView: NSViewRepresentable {
  let factory: RCTReactNativeFactory

  func makeNSView(context: Context) -> NSView {
    factory.rootViewFactory.view(withModuleName: "EffectUi")
  }

  func updateNSView(_ nsView: NSView, context: Context) {}
}
