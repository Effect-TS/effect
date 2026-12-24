package website.effect.ui;

import androidx.annotation.NonNull;
import com.facebook.react.uimanager.ThemedReactContext;
import com.facebook.react.uimanager.annotations.ReactProp;
import com.facebook.react.views.view.ReactViewGroup;
import com.facebook.react.views.view.ReactViewManager;

public final class EffectUIKeyboardViewManager extends ReactViewManager {
  @NonNull
  @Override
  public String getName() {
    return "EffectUIKeyboardView";
  }

  @NonNull
  @Override
  public ReactViewGroup createViewInstance(@NonNull ThemedReactContext context) {
    return new EffectUIKeyboardView(context);
  }

  @ReactProp(name = "keyboardInset", defaultFloat = Float.NaN)
  public void setKeyboardInset(EffectUIKeyboardView view, float inset) {
    view.keyboardInset = inset;
  }

  @ReactProp(name = "keyboardOffset", defaultFloat = Float.NaN)
  public void setKeyboardOffset(EffectUIKeyboardView view, float offset) {
    view.keyboardOffset = offset;
  }

  @ReactProp(name = "keyboardTopLimit", defaultFloat = Float.NaN)
  public void setKeyboardTopLimit(EffectUIKeyboardView view, float limit) {
    view.keyboardTopLimit = limit;
  }

  // Fabric lays the view out after its props, in the same frame.
  @Override
  protected void onAfterUpdateTransaction(@NonNull ReactViewGroup view) {
    super.onAfterUpdateTransaction(view);
    ((EffectUIKeyboardView) view).place();
  }
}
