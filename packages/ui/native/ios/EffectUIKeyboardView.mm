#import <React/RCTComponentViewFactory.h>
#import <React/RCTConversions.h>
#import <React/RCTFabricModalHostViewController.h>
#import <React/RCTMountingTransactionObserving.h>
#import <React/RCTViewComponentView.h>
#import <react/renderer/components/view/ConcreteViewShadowNode.h>
#import <react/renderer/core/ConcreteComponentDescriptor.h>
#import <react/renderer/core/propsConversions.h>

#import <optional>

using namespace facebook::react;

extern const char EffectUIKeyboardViewName[] = "EffectUIKeyboardView";

namespace {
// In points, as `KeyboardAvoidingView` has them.
class KeyboardViewProps final : public ViewProps {
 public:
  KeyboardViewProps() = default;
  KeyboardViewProps(const PropsParserContext &context, const KeyboardViewProps &source, const RawProps &rawProps)
      : ViewProps(context, source, rawProps),
        keyboardInset(convertRawProp(context, rawProps, "keyboardInset", source.keyboardInset, {})),
        keyboardOffset(convertRawProp(context, rawProps, "keyboardOffset", source.keyboardOffset, {})),
        keyboardTopLimit(convertRawProp(context, rawProps, "keyboardTopLimit", source.keyboardTopLimit, {}))
  {
  }

  std::optional<Float> keyboardInset;
  std::optional<Float> keyboardOffset;
  std::optional<Float> keyboardTopLimit;
};
} // namespace

using KeyboardNode = ConcreteViewShadowNode<EffectUIKeyboardViewName, KeyboardViewProps, ViewEventEmitter>;
using KeyboardDescriptor = ConcreteComponentDescriptor<KeyboardNode>;

// Moves itself up to stay above the keyboard, with the keyboard's own duration
// and curve, from the moment the keyboard starts to move.
// `KeyboardAvoidingView` commits the same move to Fabric in one step, as
// `keyboardInset` points of its layout, and may do so at any time during the
// slide. So this takes that inset out of Fabric's layout and places itself
// where the keyboard ends up. The commit then leaves the view's place as it
// was, and with it the running animation.
@interface EffectUIKeyboardView : RCTViewComponentView <RCTMountingTransactionObserving>
@end

// The keyboard's frame on the screen once it settles, empty while it's hidden.
static CGRect keyboardFrame;
// How many times the keyboard has started or finished moving.
static NSUInteger keyboardMoves;
// The views in a window.
static NSHashTable<EffectUIKeyboardView *> *keyboardViews;

@implementation EffectUIKeyboardView {
  BOOL _laidOut;
}

- (instancetype)initWithFrame:(CGRect)frame
{
  if (self = [super initWithFrame:frame]) {
    _props = KeyboardNode::defaultSharedProps();
  }
  return self;
}

// Follows the keyboard from launch, as a view can mount with it already open.
+ (void)load
{
  [RCTComponentViewFactory.currentComponentViewFactory registerComponentViewClass:self];
  keyboardViews = [NSHashTable weakObjectsHashTable];
  // The events `Keyboard` takes, so both end with the same frame.
  for (NSNotificationName name in @[
         UIKeyboardWillShowNotification,
         UIKeyboardWillChangeFrameNotification,
         UIKeyboardWillHideNotification
       ]) {
    [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(keyboardWillMove:) name:name object:nil];
  }
  for (NSNotificationName name in @[
         UIKeyboardDidShowNotification,
         UIKeyboardDidChangeFrameNotification,
         UIKeyboardDidHideNotification
       ]) {
    [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(keyboardDidMove:) name:name object:nil];
  }
}

+ (ComponentDescriptorProvider)componentDescriptorProvider
{
  return concreteComponentDescriptorProvider<KeyboardDescriptor>();
}

// UIKit sends these inside the keyboard's own animation, whose timing the
// views' animation inherits.
+ (void)keyboardWillMove:(NSNotification *)notification
{
  keyboardMoves++;
  [self follow:notification];
}

// Sent outside of that animation. When a slide is interrupted these come just
// before the next slide's, with its frame, so they wait for that one to start.
+ (void)keyboardDidMove:(NSNotification *)notification
{
  NSUInteger move = ++keyboardMoves;
  dispatch_async(dispatch_get_main_queue(), ^{
    if (move == keyboardMoves) [self follow:notification];
  });
}

+ (void)follow:(NSNotification *)notification
{
  NSDictionary *info = notification.userInfo;
  BOOL hides = [notification.name isEqualToString:UIKeyboardWillHideNotification] ||
      [notification.name isEqualToString:UIKeyboardDidHideNotification];
  CGRect frame = hides ? CGRectZero : [info[UIKeyboardFrameEndUserInfoKey] CGRectValue];
  if (CGRectEqualToRect(frame, keyboardFrame)) return;
  keyboardFrame = frame;
  void (^place)(void) = ^{
    for (EffectUIKeyboardView *view in keyboardViews) [view place];
  };
  NSTimeInterval duration = [info[UIKeyboardAnimationDurationUserInfoKey] doubleValue];
  // There's no slide to follow when the keyboard changes height in one step,
  // such as for a number pad, or fades in place with this setting. An animation
  // of 0 seconds would still inherit the timing of the one around it.
  if (duration <= 0 || UIAccessibilityPrefersCrossFadeTransitions()) {
    [UIView performWithoutAnimation:place];
    // A slide that's still running would be added to the new place, and push
    // the view off the screen when the keyboard is hidden before it appears.
    if (hides) {
      for (EffectUIKeyboardView *view in keyboardViews) [view.layer removeAllAnimations];
    }
    return;
  }
  // The keyboard's curve isn't a public one, but UIKit takes it as an option.
  UIViewAnimationOptions curve = [info[UIKeyboardAnimationCurveUserInfoKey] unsignedIntegerValue] << 16;
  [UIView animateWithDuration:duration
                        delay:0
                      options:curve | UIViewAnimationOptionAllowUserInteraction |
                          UIViewAnimationOptionBeginFromCurrentState
                   animations:place
                   completion:nil];
}

- (void)didMoveToWindow
{
  [super didMoveToWindow];
  if (self.window) {
    [keyboardViews addObject:self];
    [self place];
  } else {
    [keyboardViews removeObject:self];
  }
}

- (void)updateProps:(const Props::Shared &)props oldProps:(const Props::Shared &)oldProps
{
  const auto &before = static_cast<const KeyboardViewProps &>(*_props);
  const auto &after = static_cast<const KeyboardViewProps &>(*props);
  if (before.keyboardInset != after.keyboardInset || before.keyboardOffset != after.keyboardOffset ||
      before.keyboardTopLimit != after.keyboardTopLimit) {
    _laidOut = YES;
  }
  [super updateProps:props oldProps:oldProps];
}

// Fabric moves the view back to its layout when that changes.
- (void)updateLayoutMetrics:(const LayoutMetrics &)layoutMetrics
           oldLayoutMetrics:(const LayoutMetrics &)oldLayoutMetrics
{
  [super updateLayoutMetrics:layoutMetrics oldLayoutMetrics:oldLayoutMetrics];
  _laidOut = YES;
}

// Once the views around this one are in place too. A transaction that leaves
// this view alone doesn't move it, so it stays put in a scroll view.
- (void)mountingTransactionDidMount:(const MountingTransaction &)transaction
               withSurfaceTelemetry:(const SurfaceTelemetry &)telemetry
{
  if (!_laidOut) return;
  _laidOut = NO;
  [self place];
}

- (void)place
{
  if (!self.window) return;
  const auto &props = static_cast<const KeyboardViewProps &>(*_props);
  // Fabric places views by center and bounds, which hold under a transform.
  CGPoint center = self.center;
  CGFloat y = CGRectGetMidY(RCTCGRectFromRect(_layoutMetrics.frame));
  if (props.keyboardInset) {
    y += *props.keyboardInset;
    y -= [self liftFrom:y - center.y];
  }
  if (center.y == y) return;
  center.y = y;
  self.center = center;
}

// How far to move up from `by` points below where the view is. Measured as
// `KeyboardAvoidingView` does, so both settle in the same place: in the
// window, or in the `Modal` around the view.
- (CGFloat)liftFrom:(CGFloat)by
{
  UIWindow *window = self.window;
  CGRect keyboard = [window convertRect:keyboardFrame fromCoordinateSpace:window.screen.coordinateSpace];
  // A dismissed keyboard can report a frame below the screen.
  if (keyboard.size.height <= 0 || keyboard.origin.y >= window.screen.bounds.size.height) return 0;
  UIView *surface = self.superview;
  while (surface && ![surface.nextResponder isKindOfClass:RCTFabricModalHostViewController.class]) {
    surface = surface.superview;
  }
  const auto &props = static_cast<const KeyboardViewProps &>(*_props);
  CGRect frame = CGRectOffset([self convertRect:self.bounds toView:surface], 0, by);
  CGFloat lift = CGRectGetMaxY(frame) + props.keyboardOffset.value_or(0) - keyboard.origin.y;
  if (props.keyboardTopLimit) lift = MIN(lift, frame.origin.y - *props.keyboardTopLimit);
  return MAX(0, lift);
}

@end
