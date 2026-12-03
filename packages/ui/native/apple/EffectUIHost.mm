#import <objc/runtime.h>

#import <React/RCTAssert.h>
#import <React/RCTComponentViewFactory.h>
#import <React/RCTConvert.h>
#import <React/RCTViewComponentView.h>
#import <react/renderer/components/view/ConcreteViewShadowNode.h>
#import <react/renderer/componentregistry/ComponentDescriptorProvider.h>
#import <react/renderer/core/ConcreteComponentDescriptor.h>
#import <react/utils/FollyConvert.h>

#import <string_view>
#import <unordered_set>

#if __has_include(<EffectUINative/EffectUINative-Swift.h>)
#import <EffectUINative/EffectUINative-Swift.h>
#else
#import "EffectUINative-Swift.h"
#endif

using namespace facebook::react;

#if TARGET_OS_OSX
typedef NSView PlatformView;
typedef RCTUIView<RCTComponentViewProtocol> ChildView;
#else
typedef UIView PlatformView;
typedef UIView<RCTComponentViewProtocol> ChildView;
#endif

extern const char EffectUIHostName[] = "EffectUIHost";

namespace {

// Each registered name has its own descriptor flavor so JS can use it
// directly as a Fabric view name.
struct HostFlavor {
  std::string name;
  std::unordered_set<std::string> props;
};

class HostProps final : public ViewProps {
 public:
  HostProps() = default;
  HostProps(const PropsParserContext &context, const HostProps &source, const RawProps &rawProps)
      : ViewProps(context, source, rawProps), hosted(source.hosted)
  {
  }

  // The flavor's props by name. JS sends null for a removed prop.
  folly::dynamic hosted = folly::dynamic::object();
};

class HostEventEmitter final : public ViewEventEmitter {
 public:
  using ViewEventEmitter::ViewEventEmitter;

  void onHostedEvent(const std::string &name, folly::dynamic payload) const
  {
    folly::dynamic event = folly::dynamic::object("name", name)("payload", std::move(payload));
    dispatchEvent("hostedEvent", std::move(event));
  }
};

// The view's intrinsic content size, measured on main. An axis without one
// is negative, as AppKit's and UIKit's noIntrinsicMetric.
struct HostState {
  Float width{-1};
  Float height{-1};
};

using HostBase = ConcreteViewShadowNode<EffectUIHostName, HostProps, HostEventEmitter, HostState>;

class HostShadowNode final : public HostBase {
 public:
  HostShadowNode(const ShadowNodeFragment &fragment, const ShadowNodeFamily::Shared &family, ShadowNodeTraits traits)
      : HostBase(fragment, family, traits)
  {
    applyIntrinsicSize();
  }

  HostShadowNode(const ShadowNode &source, const ShadowNodeFragment &fragment) : HostBase(source, fragment)
  {
    applyIntrinsicSize();
  }

 private:
  // Read the size from state because Yoga cannot measure native views off main.
  // Set auto dimensions through style: a Yoga measure function disallows children.
  void applyIntrinsicSize()
  {
    if (!getState()) {
      return;
    }
    using facebook::yoga::Dimension;
    const auto &intrinsic = getStateData();
    const auto &declared = getConcreteProps().yogaStyle;
    auto length = [&](Dimension axis, Float size) {
      auto value = declared.dimension(axis);
      return size >= 0 && (value.isAuto() || value.isUndefined()) ? facebook::yoga::StyleSizeLength::points(size)
                                                                   : value;
    };
    auto width = length(Dimension::Width, intrinsic.width);
    auto height = length(Dimension::Height, intrinsic.height);
    const auto &current = yogaNode_.style();
    if (current.dimension(Dimension::Width) == width && current.dimension(Dimension::Height) == height) {
      return;
    }
    auto style = current;
    style.setDimension(Dimension::Width, width);
    style.setDimension(Dimension::Height, height);
    yogaNode_.setStyle(style);
    yogaNode_.setDirty(true);
  }
};

// The flavor's props in `rawProps`. React Native 0.88 walks them in place;
// react-native-macos 0.83 has only the folly::dynamic conversion.
template <typename Raw>
folly::dynamic hostedPatch(const Raw &rawProps, const HostFlavor &flavor)
{
  folly::dynamic patch = folly::dynamic::object();
  if (flavor.props.empty()) {
    return patch;
  }
  if constexpr (requires { rawProps.forEachItem([](std::string_view, const RawValue &) {}); }) {
    rawProps.forEachItem([&](std::string_view name, const RawValue &value) {
      std::string key{name};
      if (flavor.props.count(key) != 0) {
        patch[key] = static_cast<folly::dynamic>(value);
      }
    });
  } else if (!rawProps.isEmpty()) {
    const auto properties = rawProps.toDynamic();
    for (const auto &[name, value] : properties.items()) {
      if (flavor.props.count(name.getString()) != 0) {
        patch[name] = value;
      }
    }
  }
  return patch;
}

class HostDescriptor final : public ConcreteComponentDescriptor<HostShadowNode> {
 public:
  using ConcreteComponentDescriptor::ConcreteComponentDescriptor;

  ComponentHandle getComponentHandle() const override
  {
    return reinterpret_cast<ComponentHandle>(getComponentName());
  }

  ComponentName getComponentName() const override
  {
    return flavor().name.c_str();
  }

  Props::Shared cloneProps(const PropsParserContext &context, const Props::Shared &props, RawProps rawProps)
      const override
  {
    auto patch = hostedPatch(rawProps, flavor());
    auto cloned = ConcreteComponentDescriptor::cloneProps(context, props, std::move(rawProps));
    // A non-empty patch means `cloned` is new, not the shared default.
    if (!patch.empty()) {
      const_cast<HostProps &>(static_cast<const HostProps &>(*cloned)).hosted.update(patch);
    }
    return cloned;
  }

 private:
  const HostFlavor &flavor() const
  {
    return *std::static_pointer_cast<const HostFlavor>(flavor_);
  }
};

id hostedValue(NSString *name, const folly::dynamic &value)
{
  id json = convertFollyDynamicToId(value);
  // The names the JS host processes as colours.
  if (value.isNull() || !([name isEqualToString:@"color"] || [name hasSuffix:@"Color"])) {
    return json;
  }
  return [RCTConvert UIColor:json] ?: (id)kCFNull;
}

void insertSubview(PlatformView *parent, PlatformView *child, NSInteger index)
{
#if TARGET_OS_OSX
  NSArray<NSView *> *subviews = parent.subviews;
  if ((NSUInteger)index < subviews.count) {
    [parent addSubview:child positioned:NSWindowBelow relativeTo:subviews[index]];
  } else {
    [parent addSubview:child];
  }
#else
  [parent insertSubview:child atIndex:index];
#endif
}

} // namespace

// Holds the element's children above a hosted view without a contentView.
// Hits on it fall through to the hosted view.
@interface EffectUIHostChildren : PlatformView
@end

@implementation EffectUIHostChildren
#if TARGET_OS_OSX
- (BOOL)isFlipped
{
  return YES;
}

- (NSView *)hitTest:(NSPoint)point
{
  NSView *view = [super hitTest:point];
  return view == self ? nil : view;
}
#else
- (UIView *)hitTest:(CGPoint)point withEvent:(UIEvent *)event
{
  UIView *view = [super hitTest:point withEvent:event];
  return view == self ? nil : view;
}
#endif
@end

@interface EffectUIHostFlavor : NSObject {
 @public
  std::shared_ptr<const HostFlavor> flavor;
}
@end

@implementation EffectUIHostFlavor
@end

// One Fabric component view for every registered name. Each name gets a
// subclass at runtime whose descriptor provider carries the name's flavor.
@interface EffectUIHostComponentView : RCTViewComponentView <EffectUIHostInstaller>
@end

static char EffectUIHostFlavorKey;

@implementation EffectUIHostComponentView {
  EffectUIHostSlot *_slot;
  // Bypass RCTViewComponentView's child handling, which assumes it owns
  // every subview.
  PlatformView *_children;
  HostShadowNode::ConcreteState::Shared _state;
  CGSize _reported;
  BOOL _needsMeasure;
}

// Register the kit's own views, such as `Glass`, before React Native starts.
+ (void)load
{
  [EffectUIKit registerViews];
}

+ (void)installName:(NSString *)name props:(NSArray<NSString *> *)props
{
  NSString *className = [@"EffectUIHost_" stringByAppendingString:name];
  Class viewClass = objc_allocateClassPair(self, className.UTF8String, 0);
  if (viewClass == nil) {
    return;
  }
  objc_registerClassPair(viewClass);
  auto flavor = std::make_shared<HostFlavor>();
  flavor->name = name.UTF8String;
  for (NSString *prop in props) {
    flavor->props.insert(prop.UTF8String);
  }
  EffectUIHostFlavor *box = [EffectUIHostFlavor new];
  box->flavor = flavor;
  objc_setAssociatedObject(viewClass, &EffectUIHostFlavorKey, box, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
  [RCTComponentViewFactory.currentComponentViewFactory registerComponentViewClass:viewClass];
}

+ (ComponentDescriptorProvider)componentDescriptorProvider
{
  EffectUIHostFlavor *box = objc_getAssociatedObject(self, &EffectUIHostFlavorKey);
  RCTAssert(box != nil, @"EffectUIHostComponentView is registered only through EffectUI.register");
  const char *name = box->flavor->name.c_str();
  return ComponentDescriptorProvider{
      reinterpret_cast<ComponentHandle>(name),
      name,
      box->flavor,
      &concreteComponentDescriptorConstructor<HostDescriptor>};
}

// A view keeps its hosted view's state, which a new element mustn't inherit.
+ (BOOL)shouldBeRecycled
{
  return NO;
}

- (instancetype)initWithFrame:(CGRect)frame
{
  if (self = [super initWithFrame:frame]) {
    _props = HostShadowNode::defaultSharedProps();
    _reported = CGSizeMake(-1, -1);
    _needsMeasure = YES;
    EffectUIHostFlavor *box = objc_getAssociatedObject(self.class, &EffectUIHostFlavorKey);
    __weak EffectUIHostComponentView *weakSelf = self;
    _slot = [[EffectUIHostSlot alloc] initWithName:@(box->flavor->name.c_str())
        emit:^(NSString *event, NSDictionary<NSString *, id> *payload) {
          [weakSelf emit:event payload:payload];
        }
        invalidateSize:^{
          [weakSelf measure];
        }];
    [self addSubview:_slot.view];
    _children = _slot.contentView;
    if (_children == nil) {
      _children = [[EffectUIHostChildren alloc] initWithFrame:self.bounds];
      [self addSubview:_children];
    }
  }
  return self;
}

- (void)updateProps:(const Props::Shared &)props oldProps:(const Props::Shared &)oldProps
{
  auto previous = _props;
  [super updateProps:props oldProps:oldProps];
  const auto &before = static_cast<const HostProps &>(*previous).hosted;
  NSMutableDictionary<NSString *, id> *changed = [NSMutableDictionary new];
  for (const auto &[key, value] : static_cast<const HostProps &>(*props).hosted.items()) {
    const auto *old = before.get_ptr(key);
    if (old != nullptr ? *old == value : value.isNull()) {
      continue;
    }
    NSString *name = @(key.getString().c_str());
    changed[name] = hostedValue(name, value);
  }
  if (changed.count > 0) {
    [_slot update:changed];
    _needsMeasure = YES;
  }
}

- (void)updateState:(const State::Shared &)state oldState:(const State::Shared &)oldState
{
  [super updateState:state oldState:oldState];
  _state = std::static_pointer_cast<const HostShadowNode::ConcreteState>(state);
}

- (void)updateLayoutMetrics:(const LayoutMetrics &)layoutMetrics
           oldLayoutMetrics:(const LayoutMetrics &)oldLayoutMetrics
{
  [super updateLayoutMetrics:layoutMetrics oldLayoutMetrics:oldLayoutMetrics];
  _slot.view.frame = self.bounds;
  if (_children.superview == self) {
    _children.frame = self.bounds;
  }
}

- (void)finalizeUpdates:(RNComponentViewUpdateMask)updateMask
{
  [super finalizeUpdates:updateMask];
  if (_needsMeasure) {
    [self measure];
  }
}

- (void)measure
{
  if (_state == nullptr) {
    _needsMeasure = YES;
    return;
  }
  _needsMeasure = NO;
  CGSize size = _slot.view.intrinsicContentSize;
  if (CGSizeEqualToSize(size, _reported)) {
    return;
  }
  _reported = size;
  _state->updateState(HostState{static_cast<Float>(size.width), static_cast<Float>(size.height)});
}

- (void)handleCommand:(const NSString *)commandName args:(const NSArray *)args
{
  [_slot command:(NSString *)commandName args:(NSArray *)args];
  [super handleCommand:commandName args:args];
}

- (void)emit:(NSString *)name payload:(NSDictionary<NSString *, id> *)payload
{
  if (_eventEmitter == nullptr) {
    return;
  }
  std::static_pointer_cast<const HostEventEmitter>(_eventEmitter)
      ->onHostedEvent(name.UTF8String, convertIdToFollyDynamic(payload));
}

- (void)mountChildComponentView:(ChildView *)childComponentView index:(NSInteger)index
{
  RCTAssert(childComponentView.superview == nil, @"EffectUIHost: mounting a mounted view");
  insertSubview(_children, childComponentView, index);
}

- (void)unmountChildComponentView:(ChildView *)childComponentView index:(NSInteger)index
{
  RCTAssert(childComponentView.superview == _children, @"EffectUIHost: unmounting a view mounted elsewhere");
  [childComponentView removeFromSuperview];
}

@end
