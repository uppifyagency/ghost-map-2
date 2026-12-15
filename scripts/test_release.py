"""Run after verify, using an isolated copy of the actual public build."""
from pathlib import Path
import json
import shutil
import subprocess
import sys
import tempfile
import unittest


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.extension = self.root / "extension"
        shutil.copytree("extension", self.extension)
        shutil.copyfile("package.json", self.root / "package.json")
        self.tag = "v" + json.loads(Path("package.json").read_bytes())["version"]

    def reject(self, reason, tag=None):
        result = subprocess.run(
            [sys.executable, Path(__file__).with_name("release.py").resolve(), tag or self.tag],
            cwd=self.root, capture_output=True, text=True, check=False,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(reason, result.stderr)
        self.assertFalse(list(self.root.glob("*.zip*")))

    def test_tag(self):
        self.reject("Tag, manifest", self.tag + "-preview")

    def test_address(self):
        with (self.extension / "sw.js").open("a") as worker:
            worker.write("\nowner@example.invalid")
        self.reject("Unexpected address")

    def test_private_path(self):
        with (self.extension / "sw.js").open("a") as worker:
            worker.write("\n/" + "Users/sample/private")
        self.reject("private content")

    def test_backup(self):
        (self.extension / "backup.jsonl").write_text("{}")
        self.reject("Unexpected package entry")

    def test_link(self):
        (self.extension / "link").symlink_to("sw.js")
        self.reject("Symlink")

    def test_icon(self):
        shutil.copyfile(self.extension / "icons/32.png", self.extension / "icons/16.png")
        self.reject("Wrong icon")


if __name__ == "__main__":
    unittest.main()
