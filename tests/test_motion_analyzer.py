import sys
import tempfile
import unittest
from pathlib import Path

import cv2
import numpy as np

ANALYZER_DIR = Path(__file__).resolve().parents[1] / "scripts" / "motion_analyzer"
if str(ANALYZER_DIR) not in sys.path:
    sys.path.insert(0, str(ANALYZER_DIR))

import analyze_chapter as webtoon  # noqa: E402
import analyze_manga as manga  # noqa: E402


def _draw_text_lines(img: np.ndarray, origin: tuple[int, int], lines: list[str], color: tuple[int, int, int]) -> None:
    x, y = origin
    for idx, line in enumerate(lines):
        cv2.putText(
            img,
            line,
            (x, y + idx * 24),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.55,
            color,
            2,
            cv2.LINE_AA,
        )


class MotionAnalyzerTests(unittest.TestCase):
    def test_manga_detects_dark_inverted_bubble(self) -> None:
        img = np.full((500, 500, 3), 235, dtype=np.uint8)
        # Draw enclosed dark bubble with crisp white text inside
        cv2.ellipse(img, (250, 250), (130, 80), 0, 0, 360, (18, 18, 18), thickness=-1)
        _draw_text_lines(img, (165, 240), ["HELLO", "WORLD!"], (245, 245, 245))

        panel = manga.MangaPanel(
            x=0,
            y=0,
            w=500,
            h=500,
            mask=np.full((500, 500), 255, dtype=np.uint8),
            image_rgb=img,
        )
        bubbles = manga.detect_manga_bubbles(panel)
        self.assertEqual(len(bubbles), 1)
        self.assertGreaterEqual(bubbles[0].glyph_count, 5)

    def test_manga_residual_text_increases_hold_and_page_minimum(self) -> None:
        # Borderless floating narration text on textured gray background (no enclosed white bubble)
        img = np.full((600, 600, 3), 205, dtype=np.uint8)
        _draw_text_lines(
            img,
            (60, 140),
            [
                "THE NIGHT WAS QUIET",
                "NOBODY EXPECTED WHAT",
                "WOULD HAPPEN NEXT IN",
                "THE OLD CITADEL HALL",
            ],
            (25, 25, 25),
        )
        panel = manga.MangaPanel(
            x=0,
            y=0,
            w=600,
            h=600,
            mask=np.full((600, 600), 255, dtype=np.uint8),
            image_rgb=img,
        )
        panel.bubbles = manga.detect_manga_bubbles(panel)
        self.assertEqual(len(panel.bubbles), 0)
        bonus = manga.estimate_residual_text_bonus_ms(panel)
        self.assertGreater(bonus, 500)

        page = manga.MangaPage(
            index=1,
            image_rgb=img,
            bg_color=(255, 255, 255),
            is_dark_gutter=False,
            is_spread=False,
            panels=[panel],
        )
        with tempfile.TemporaryDirectory() as tmp:
            tl = manga.build_manga_timeline("Test", [page], Path(tmp), use_inpaint=False)
            self.assertGreaterEqual(tl["panels"][0]["durationMs"], 3200)

    def test_manga_read_ms_scales_with_glyph_count(self) -> None:
        img = np.full((600, 600, 3), 120, dtype=np.uint8)
        short_mask = np.full((60, 100), 255, dtype=np.uint8)
        long_mask = np.full((120, 220), 255, dtype=np.uint8)
        short_b = manga.BubbleBox(x=350, y=40, w=100, h=60, text_density=0.05, mask=short_mask, glyph_count=4)
        long_b = manga.BubbleBox(x=40, y=200, w=220, h=120, text_density=0.14, mask=long_mask, glyph_count=65)
        panel = manga.MangaPanel(
            x=0,
            y=0,
            w=600,
            h=600,
            mask=np.full((600, 600), 255, dtype=np.uint8),
            image_rgb=img,
            bubbles=[short_b, long_b],
        )
        page = manga.MangaPage(
            index=1,
            image_rgb=img,
            bg_color=(255, 255, 255),
            is_dark_gutter=False,
            is_spread=False,
            panels=[panel],
        )
        with tempfile.TemporaryDirectory() as tmp:
            tl = manga.build_manga_timeline("Test", [page], Path(tmp), use_inpaint=False)
            bubble_layers = [l for l in tl["panels"][0]["layers"] if l["role"] == "bubble"]
            self.assertEqual(len(bubble_layers), 2)
            self.assertEqual(bubble_layers[0]["glyphCount"], 4)
            self.assertEqual(bubble_layers[1]["glyphCount"], 65)
            short_read = bubble_layers[1]["enterMs"] - bubble_layers[0]["enterMs"]
            self.assertGreaterEqual(short_read, 1350)
            self.assertLessEqual(short_read, 1600)

    def test_webtoon_detects_dark_bubble_and_residual_text_stops(self) -> None:
        # 1. Dark bubble detection in webtoon
        img_dark = np.full((500, 500, 3), 230, dtype=np.uint8)
        cv2.ellipse(img_dark, (250, 250), (140, 80), 0, 0, 360, (15, 15, 15), thickness=-1)
        _draw_text_lines(img_dark, (165, 240), ["SYSTEM", "ALERT!"], (245, 245, 245))
        p_dark = webtoon.PanelItem(index=1, x=0, y=0, w=500, h=500, image_rgb=img_dark)
        bubbles = webtoon.detect_bubbles(p_dark)
        self.assertEqual(len(bubbles), 1)
        self.assertGreaterEqual(bubbles[0].glyph_count, 5)

        # 2. Tall silent panel with residual floating text generates textStops
        tall_img = np.full((1800, 600, 3), 205, dtype=np.uint8)
        _draw_text_lines(
            tall_img,
            (80, 520),
            ["FIRST NARRATION BLOCK", "WITH MULTIPLE WORDS"],
            (20, 20, 20),
        )
        _draw_text_lines(
            tall_img,
            (80, 1320),
            ["SECOND NARRATION BLOCK", "AT THE LOWER HALF"],
            (20, 20, 20),
        )
        p_tall = webtoon.PanelItem(index=2, x=0, y=0, w=600, h=1800, image_rgb=tall_img)
        bonus, stops = webtoon.detect_residual_text_stops(p_tall, 4500)
        self.assertGreater(bonus, 400)
        self.assertGreaterEqual(len(stops), 2)
        self.assertLess(stops[0]["cy"], stops[1]["cy"])


if __name__ == "__main__":
    unittest.main()
