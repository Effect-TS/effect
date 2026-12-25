package website.effect.ui;

import android.content.Context;
import android.view.View;
import android.view.ViewTreeObserver;
import androidx.annotation.NonNull;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsAnimationCompat;
import androidx.core.view.WindowInsetsCompat;
import com.facebook.react.uimanager.PixelUtil;
import com.facebook.react.uimanager.RootViewUtil;
import com.facebook.react.views.view.ReactViewGroup;
import java.util.List;

// Moves itself up to stay above the keyboard on the UI thread, as the
// keyboard slides. `KeyboardAvoidingView` commits the same move to Fabric in
// one step, as `keyboardInset` points of its layout, and may do so at any time
// during the slide. So this takes that inset out of Fabric's top, and offsets
// its frame to where the keyboard is now.
public final class EffectUIKeyboardView extends ReactViewGroup
    implements ViewTreeObserver.OnGlobalLayoutListener {
  // In points, as `KeyboardAvoidingView` has them. NaN stands for unset.
  float keyboardInset = Float.NaN;
  float keyboardOffset = Float.NaN;
  float keyboardTopLimit = Float.NaN;

  private int layoutTop;
  // How much of the window's bottom the keyboard covers, in pixels.
  private int covered;
  private WindowInsetsAnimationCompat slide;
  private final int[] location = new int[2];

  public EffectUIKeyboardView(Context context) {
    super(context);
    ViewCompat.setWindowInsetsAnimationCallback(
        this,
        new WindowInsetsAnimationCompat.Callback(
            WindowInsetsAnimationCompat.Callback.DISPATCH_MODE_CONTINUE_ON_SUBTREE) {
          // The window has the slide's final insets from here on, so
          // `covered` keeps the last ones until the first progress.
          @Override
          public void onPrepare(@NonNull WindowInsetsAnimationCompat animation) {
            if (isKeyboard(animation)) slide = animation;
          }

          @NonNull
          @Override
          public WindowInsetsCompat onProgress(
              @NonNull WindowInsetsCompat insets,
              @NonNull List<WindowInsetsAnimationCompat> running) {
            for (WindowInsetsAnimationCompat animation : running) {
              if (!isKeyboard(animation)) continue;
              slide = animation;
              covered = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom;
              place();
              break;
            }
            return insets;
          }

          // A slide that replaced this one has already started.
          @Override
          public void onEnd(@NonNull WindowInsetsAnimationCompat animation) {
            if (animation != slide) return;
            slide = null;
            onGlobalLayout();
          }
        });
  }

  private static boolean isKeyboard(WindowInsetsAnimationCompat animation) {
    return (animation.getTypeMask() & WindowInsetsCompat.Type.ime()) != 0;
  }

  @Override
  protected void onAttachedToWindow() {
    super.onAttachedToWindow();
    getViewTreeObserver().addOnGlobalLayoutListener(this);
    // Before Android 11, AndroidX slides from the last insets this view got.
    ViewCompat.requestApplyInsets(this);
    onGlobalLayout();
  }

  @Override
  protected void onDetachedFromWindow() {
    getViewTreeObserver().removeOnGlobalLayoutListener(this);
    slide = null;
    super.onDetachedFromWindow();
  }

  // Runs when the window's insets change, also without a slide and where a
  // view around this one consumes them.
  @Override
  public void onGlobalLayout() {
    WindowInsetsCompat insets = ViewCompat.getRootWindowInsets(this);
    if (slide != null || insets == null) return;
    // As React Native's keyboard events, where a keyboard that covers less
    // than the system bars, such as a floating one, ends at the bars.
    covered = insets.isVisible(WindowInsetsCompat.Type.ime())
        ? Math.max(
            insets.getInsets(WindowInsetsCompat.Type.ime()).bottom,
            insets.getInsets(WindowInsetsCompat.Type.systemBars()).bottom)
        : 0;
    place();
  }

  @Override
  protected void onLayout(boolean changed, int left, int top, int right, int bottom) {
    super.onLayout(changed, left, top, right, bottom);
    layoutTop = top;
    place();
  }

  void place() {
    View surface = (View) RootViewUtil.getRootView(this);
    if (surface == null) return;
    int y = layoutTop;
    if (!Float.isNaN(keyboardInset)) {
      y += Math.round(PixelUtil.toPixelFromDIP(keyboardInset));
      if (covered > 0) y -= lift(surface, y);
    }
    if (y == getTop()) return;
    offsetTopAndBottom(y - getTop());
    // Android skips `onLayout` for a frame the view already has, and Fabric's
    // next one can be the frame this moved to.
    forceLayout();
  }

  // How far to move up from `top`. Measured as `KeyboardAvoidingView` does, so
  // both settle in the same place: on the surface, with the offset Fabric adds
  // to `getBoundingClientRect`, against the keyboard's top on the screen.
  private int lift(View surface, int top) {
    getLocationInWindow(location);
    int y = location[1] + top - getTop();
    surface.getLocationInWindow(location);
    y += RootViewUtil.getViewportOffset(surface).y - location[1];
    View window = getRootView();
    window.getLocationOnScreen(location);
    float lift = y + getHeight() + pixels(keyboardOffset)
        - (location[1] + window.getHeight() - covered);
    if (!Float.isNaN(keyboardTopLimit)) lift = Math.min(lift, y - pixels(keyboardTopLimit));
    return Math.max(0, Math.round(lift));
  }

  private static float pixels(float points) {
    return Float.isNaN(points) ? 0 : PixelUtil.toPixelFromDIP(points);
  }
}
