package chat.atoll.safearea;

/**
 * Intersects the WebView bounds with the system bar and cutout regions of the
 * root window. This reports the part of the WebView that is actually covered,
 * regardless of whether Android chose legacy insets or edge-to-edge layout.
 */
final class SafeAreaOverlap {
    private SafeAreaOverlap() {}

    /**
     * Returns the covered pixels in top, right, bottom, left order.
     */
    static int[] compute(
            int rootWidth,
            int rootHeight,
            int viewLeft,
            int viewTop,
            int viewRight,
            int viewBottom,
            int insetTop,
            int insetRight,
            int insetBottom,
            int insetLeft) {
        int safeTop = Math.max(0, insetTop);
        int safeRight = Math.max(0, insetRight);
        int safeBottom = Math.max(0, insetBottom);
        int safeLeft = Math.max(0, insetLeft);

        int top = intersection(0, safeTop, viewTop, viewBottom);
        int right = intersection(rootWidth - safeRight, rootWidth, viewLeft, viewRight);
        int bottom = intersection(rootHeight - safeBottom, rootHeight, viewTop, viewBottom);
        int left = intersection(0, safeLeft, viewLeft, viewRight);
        return new int[] { top, right, bottom, left };
    }

    private static int intersection(int rangeStart, int rangeEnd, int viewStart, int viewEnd) {
        return Math.max(0, Math.min(rangeEnd, viewEnd) - Math.max(rangeStart, viewStart));
    }
}
