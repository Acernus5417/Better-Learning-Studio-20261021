import json
from pathlib import Path
import tempfile
import unittest

from lesson_visuals import compile_figures, publish_figures, source_figures


class LessonVisualsTest(unittest.TestCase):
    def test_compiles_embedded_visuals_at_original_locations_and_keeps_source_bytes(self):
        with tempfile.TemporaryDirectory() as folder:
            course = Path(folder)
            work = course / '_工作区'
            work.mkdir()
            (work / 'original.png').write_bytes(b'original image')
            source = {'id': 'SRC-01', 'name': 'Source', 'units': [{'id': 'U00001',
                'assets': ['_工作区/original.png'], 'locator': 'page 1'}]}
            (work / '转写任务.json').write_text(json.dumps({'sources': [source]}), encoding='utf-8')
            figures = source_figures(course, [{'source_refs': [{'source_id': 'SRC-01', 'unit_id': 'U00001'}]}])
            self.assertEqual([f['id'] for f in figures], ['SRC-01/U00001/1'])
            draft = ('Before\n\n```course-svg Diagram\n<svg xmlns="http://www.w3.org/2000/svg"/>\n```\n'
                     '\nBetween\n\n```course-source-figure Source plot\nSRC-01/U00001/1\n```\n'
                     '\nAfter\n\n```course-demo Demo\n<!doctype html><html><p>Demo</p></html>\n```\n'
                     '\n```course-source-figure Missing plot\nSRC-02/U00001/1\n```\n'
                     '\n````markdown\n```course-source-figure\nexample\n```\n````\n')
            rendered, assets = compile_figures(course, draft, figures)
            self.assertEqual(rendered.count('```course-figure\n'), 3)
            self.assertLess(rendered.index('"alt": "Diagram"'), rendered.index('Between'))
            self.assertLess(rendered.index('"alt": "Source plot"'), rendered.index('After'))
            self.assertIn('Missing plot（图解暂不可用）', rendered)
            self.assertIn('````markdown\n```course-source-figure\nexample', rendered)
            self.assertEqual({Path(path).suffix for path in assets}, {'.html', '.svg', '.png'})
            publish_figures(course, assets)
            for path, data in assets.items():
                self.assertEqual((course / path).read_bytes(), data)
            self.assertEqual(compile_figures(course, draft, figures), (rendered, assets))
