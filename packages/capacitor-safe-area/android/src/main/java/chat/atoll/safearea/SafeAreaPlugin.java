package chat.atoll.safearea;

import android.os.Build;
import android.util.TypedValue;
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
 * Android 15+ enforces edge-to-edge for apps targeting SDK 35, while older
 * Android WebViews can return 0px for env(safe-area-inset-bottom). This plugin
 * exposes the real overlap only when edge-to-edge is active so older Android
 * versions are not padded twice.
 */
@CapacitorPlugin(name = "SafeArea")
public class SafeAreaPlugin extends Plugin {
    private int top = 0;
    private int right = 0;
    private int bottom = 0;
    private int left = 0;
    private boolean edgeToEdgeActive = false;
    private WebView webView = null;

    @Override
    public void load() {
        edgeToEdgeActive = isEdgeToEdgeActive();
        if (!edgeToEdgeActive) return;

        webView = getBridge().getWebView();
        ViewCompat.setOnApplyWindowInsetsListener(webView, (view, windowInsets) -> {
            Insets insets = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
            );
            updateInsets(insets, true);
            return windowInsets;
        });
        ViewCompat.requestApplyInsets(webView);
    }

    private boolean isEdgeToEdgeActive() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) return false;

        String margins = getBridge().getConfig().adjustMarginsForEdgeToEdge();
        if (!"disable".equals(margins)) return false;

        TypedValue value = new TypedValue();
        boolean foundOptOut = getContext().getTheme().resolveAttribute(
            android.R.attr.windowOptOutEdgeToEdgeEnforcement,
            value,
            true
        );
        boolean optOutValue = value.data != 0;
        return !(foundOptOut && optOutValue);
    }

    private void updateInsets(Insets insets, boolean notify) {
        float density = getContext().getResources().getDisplayMetrics().density;
        int nextTop = Math.round(insets.top / density);
        int nextRight = Math.round(insets.right / density);
        int nextBottom = Math.round(insets.bottom / density);
        int nextLeft = Math.round(insets.left / density);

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
        result.put("active", edgeToEdgeActive);
        result.put("top", top);
        result.put("right", right);
        result.put("bottom", bottom);
        result.put("left", left);
        return result;
    }

    @PluginMethod
    public void getInsets(PluginCall call) {
        if (edgeToEdgeActive && webView != null) {
            WindowInsetsCompat windowInsets = ViewCompat.getRootWindowInsets(webView);
            if (windowInsets != null) {
                Insets insets = windowInsets.getInsets(
                    WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
                );
                updateInsets(insets, false);
            }
        }
        call.resolve(currentInsets());
    }

    @Override
    protected void handleOnDestroy() {
        if (webView != null) {
            ViewCompat.setOnApplyWindowInsetsListener(webView, null);
            webView = null;
        }
        super.handleOnDestroy();
    }
}
