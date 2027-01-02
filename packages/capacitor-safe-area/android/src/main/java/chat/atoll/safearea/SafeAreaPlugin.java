package chat.atoll.safearea;

import android.content.res.Configuration;
import android.view.View;
import android.webkit.WebView;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Reports Android system-bar and display-cutout insets to the WebView.
 *
 * The reported values are the portion of the WebView actually covered by system
 * bars or cutouts. Legacy inset layouts produce zero overlap, while edge-to-edge
 * layouts (including Android 15+ enforcement and 3-button navigation) produce
 * the real covered area without double padding.
 */
@CapacitorPlugin(name = "SafeArea")
public class SafeAreaPlugin extends Plugin {
    private int top = 0;
    private int right = 0;
    private int bottom = 0;
    private int left = 0;
    private WebView webView = null;
    private View.OnLayoutChangeListener layoutChangeListener = null;

    @Override
    public void load() {
        webView = getBridge().getWebView();
        ViewCompat.setOnApplyWindowInsetsListener(webView, (view, windowInsets) -> {
            updateInsets(view, windowInsets, true);
            return windowInsets;
        });
        layoutChangeListener = (view, left, top, right, bottom, oldLeft, oldTop, oldRight, oldBottom) ->
            refreshInsets(true);
        webView.addOnLayoutChangeListener(layoutChangeListener);
        webView.post(() -> refreshInsets(true));
        ViewCompat.requestApplyInsets(webView);
    }

    @Override
    protected void handleOnConfigurationChanged(Configuration newConfig) {
        super.handleOnConfigurationChanged(newConfig);
        refreshAfterLayout();
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        refreshAfterLayout();
    }

    private void refreshAfterLayout() {
        if (webView != null) webView.post(() -> refreshInsets(true));
    }

    private void refreshInsets(boolean notify) {
        if (webView == null) return;
        WindowInsetsCompat windowInsets = ViewCompat.getRootWindowInsets(webView);
        if (windowInsets == null) return;
        updateInsets(webView, windowInsets, notify);
    }

    private void updateInsets(View view, WindowInsetsCompat windowInsets, boolean notify) {
        Insets system = windowInsets.getInsets(
            WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
        );
        Insets tappable = windowInsets.getInsets(WindowInsetsCompat.Type.tappableElement());

        int[] location = new int[2];
        view.getLocationInWindow(location);
        int viewLeft = location[0];
        int viewTop = location[1];
        int viewRight = viewLeft + view.getWidth();
        int viewBottom = viewTop + view.getHeight();
        View root = view.getRootView();

        int[] overlap = SafeAreaOverlap.compute(
            root.getWidth(),
            root.getHeight(),
            viewLeft,
            viewTop,
            viewRight,
            viewBottom,
            Math.max(system.top, tappable.top),
            Math.max(system.right, tappable.right),
            Math.max(system.bottom, tappable.bottom),
            Math.max(system.left, tappable.left)
        );

        float density = view.getContext().getResources().getDisplayMetrics().density;
        int nextTop = Math.round(overlap[0] / density);
        int nextRight = Math.round(overlap[1] / density);
        int nextBottom = Math.round(overlap[2] / density);
        int nextLeft = Math.round(overlap[3] / density);

        if (nextTop == top && nextRight == right && nextBottom == bottom && nextLeft == left) return;

        top = nextTop;
        right = nextRight;
        bottom = nextBottom;
        left = nextLeft;

        if (notify) {
            notifyListeners("insetsChanged", currentInsets());
        }
    }

    private JSObject currentInsets() {
        JSObject result = new JSObject();
        result.put("active", top > 0 || right > 0 || bottom > 0 || left > 0);
        result.put("top", top);
        result.put("right", right);
        result.put("bottom", bottom);
        result.put("left", left);
        return result;
    }

    @PluginMethod
    public void getInsets(PluginCall call) {
        refreshInsets(false);
        call.resolve(currentInsets());
    }

    @Override
    protected void handleOnDestroy() {
        if (webView != null) {
            ViewCompat.setOnApplyWindowInsetsListener(webView, null);
            if (layoutChangeListener != null) webView.removeOnLayoutChangeListener(layoutChangeListener);
            webView = null;
        }
        layoutChangeListener = null;
        super.handleOnDestroy();
    }
}
