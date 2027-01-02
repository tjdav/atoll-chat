package chat.atoll.safearea;

import org.junit.Test;

import static org.junit.Assert.assertArrayEquals;

public class SafeAreaOverlapTest {
    @Test
    public void edgeToEdgeThreeButtonNavigationReportsFullBottomInset() {
        int[] overlap = SafeAreaOverlap.compute(
            1080, 2340,
            0, 0, 1080, 2340,
            84, 0, 132, 0
        );

        assertArrayEquals(new int[] { 84, 0, 132, 0 }, overlap);
    }

    @Test
    public void legacyLayoutAlreadyAboveBarsReportsNoOverlap() {
        int[] overlap = SafeAreaOverlap.compute(
            1080, 2340,
            0, 84, 1080, 2208,
            84, 0, 132, 0
        );

        assertArrayEquals(new int[] { 0, 0, 0, 0 }, overlap);
    }

    @Test
    public void cutoutAndSideBarsReportOnlyTheCoveredEdges() {
        int[] overlap = SafeAreaOverlap.compute(
            1080, 2340,
            0, 0, 1080, 2340,
            60, 40, 0, 24
        );

        assertArrayEquals(new int[] { 60, 40, 0, 24 }, overlap);
    }

    @Test
    public void viewStartingBelowStatusBarOnlyReportsRemainingOverlap() {
        int[] overlap = SafeAreaOverlap.compute(
            1080, 2340,
            0, 50, 1080, 2340,
            84, 0, 132, 0
        );

        assertArrayEquals(new int[] { 34, 0, 132, 0 }, overlap);
    }

    @Test
    public void zeroOrNegativeInsetsNeverReportOverlap() {
        int[] overlap = SafeAreaOverlap.compute(
            1080, 2340,
            0, 0, 1080, 2340,
            0, -4, 0, -10
        );

        assertArrayEquals(new int[] { 0, 0, 0, 0 }, overlap);
    }
}
