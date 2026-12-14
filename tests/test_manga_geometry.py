import json
import sys
import tempfile
import unittest
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts" / "motion_analyzer"))
import analyze_manga as manga
import manga_geometry as geometry


def framed():
    page = np.full((600, 600, 3), 255, np.uint8)
    for a, b in [((8, 8), (510, 288)), ((522, 8), (592, 288)), ((8, 307), (592, 592))]:
        cv2.rectangle(page, a, b, (0, 0, 0), 3)
    return page


class MangaGeometryTest(unittest.TestCase):
    def check_partition(self, page, panels):
        count = np.zeros(page.shape[:2], np.uint8)
        for panel in panels:
            x, y, w, h = panel.x, panel.y, panel.w, panel.h
            count[y:y+h, x:x+w] += panel.mask > 0
            np.testing.assert_array_equal(panel.image_rgb, page[y:y+h, x:x+w])
        self.assertEqual(count.max(), 1)
        self.assertTrue(np.all(count[page[:, :, 0] < 185] == 1))

    def test_mini_and_rtl(self):
        page = framed()
        panels = manga.detect_manga_panels(page, False)
        self.assertEqual(len(panels), 3)
        self.assertLess(panels[0].w, 95)
        self.assertGreater(panels[0].x, panels[1].x)
        self.assertGreater(panels[-1].y, panels[0].y)
        self.check_partition(page, panels)

    def test_mixed_black_gutters(self):
        image = np.full((600, 400, 3), 205, np.uint8)
        for y in [200, 400]:
            image[y-9:y+9] = 0
        for y in [90, 300, 510]:
            cv2.circle(image, (200, y), 42, (90, 90, 90), -1)
        panels = manga.detect_manga_panels(image, False)
        self.assertEqual(len(panels), 3)
        self.check_partition(image, panels)

    def test_diagonal_interrupted_frames(self):
        gray = np.full((500, 600), 125, np.uint8)
        cv2.fillConvexPoly(gray, np.array([[350, 0], [375, 0], [225, 499], [200, 499]]), 255)
        for x in [350, 375]:
            cv2.line(gray, (x, 0), (x-150, 499), 0, 4)
        gray[222:250] = 125
        blocked = np.zeros_like(gray, dtype=bool)
        blocked[222:250] = True
        mask = geometry.diagonal(gray, blocked)
        self.assertIsNotNone(mask)
        self.assertTrue(mask[1, 300])
        self.assertFalse(mask[-2, 300])

    def test_balloon_crossing_panel_boundary(self):
        image = framed()
        cv2.ellipse(image, (235, 320), (85, 72), 0, 0, 360, (255, 255, 255), -1)
        cv2.ellipse(image, (235, 320), (85, 72), 0, 0, 360, (0, 0, 0), 3)
        cv2.putText(image, "TEXTO", (180, 315), cv2.FONT_HERSHEY_SIMPLEX, 1, (0, 0, 0), 2)
        panels = manga.detect_manga_panels(image, False)
        self.assertEqual(len(panels), 3)
        self.check_partition(image, panels)
        owners = np.zeros((600, 600), np.uint8)
        for idx, p in enumerate(panels, 1):
            owners[p.y:p.y+p.h, p.x:p.x+p.w][p.mask > 0] = idx
        self.assertEqual(len(np.unique(owners[250:390, 235])), 1)

    def test_unframed_and_blank_pages(self):
        image = np.full((600, 400, 3), 255, np.uint8)
        self.assertEqual(len(manga.detect_manga_panels(image, False)), 1)
        for y in [100, 510]:
            cv2.circle(image, (190, y), 60, (0, 0, 0), 4)
        self.assertEqual(len(manga.detect_manga_panels(image, False)), 1)

    def test_export_and_diagnostic(self):
        image = framed()
        panels = manga.detect_manga_panels(image, False)
        page = manga.MangaPage(1, image, (255, 255, 255), False, False, panels)
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp) / "motion"
            manga.build_manga_timeline("chapter", [page], folder, debug=True)
            data = json.loads((folder / "timeline.json").read_text(encoding="utf-8"))
            entry = data["panels"][0]
            self.assertEqual(entry["panelSectionCount"], 3)
            with Image.open(Path(tmp) / entry["diagnosticSrc"]) as img:
                self.assertEqual(img.size, (600, 600))
            self.assertTrue((folder / "_debug/pg001_debug.jpg").exists())
            for layer in entry["layers"]:
                self.assertTrue((Path(tmp) / layer["src"]).is_file())
                if layer["role"] == "panel":
                    self.assertEqual(len(layer["focusBounds"]), 4)


if __name__ == "__main__":
    unittest.main()
