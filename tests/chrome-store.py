"""Exercise the store transition logic without a store item or network access."""
from pathlib import Path
import runpy
import tempfile
import unittest

submit = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/chrome-store.py"))["submit"]


class StoreSubmission(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.archive = Path(temp.name) / "shizhen-1.4.0.zip"
        self.archive.write_bytes(b"the exact verified archive")
        self.calls = []

    def run_store(self, *responses):
        responses = iter(responses)

        def call(method, body=None):
            self.calls.append((method, body))
            return next(responses)

        return submit(call, self.archive, "1.4.0", pause=lambda seconds: None)

    def test_uploads_the_same_bytes_and_submits_review(self):
        result = self.run_store({}, {"uploadState": "SUCCEEDED", "crxVersion": "1.4.0"}, {"state": "PENDING_REVIEW"})
        self.assertIn("PENDING_REVIEW", result)
        self.assertEqual(self.calls[1], ("upload", self.archive.read_bytes()))
        self.assertEqual([name for name, body in self.calls], ["fetchStatus", "upload", "publish"])

    def test_waits_for_async_upload_before_submit(self):
        self.run_store({}, {"uploadState": "IN_PROGRESS"}, {"lastAsyncUploadState": "IN_PROGRESS"},
                       {"lastAsyncUploadState": "SUCCEEDED"}, {"state": "PUBLISHED"})
        self.assertEqual([name for name, body in self.calls], ["fetchStatus", "upload", "fetchStatus", "fetchStatus", "publish"])

    def test_interrupted_or_wrong_upload_is_never_submitted(self):
        for response in ({"uploadState": "SUCCEEDED", "crxVersion": "1.4.1"}, {"uploadState": "FAILED"}):
            self.calls.clear()
            with self.assertRaises(ValueError):
                self.run_store({}, response)
            self.assertEqual([name for name, body in self.calls], ["fetchStatus", "upload"])

    def test_repeated_submission_leaves_the_existing_revision_in_place(self):
        revision = {"state": "PENDING_REVIEW", "distributionChannels": [{"crxVersion": "1.4.0"}]}
        result = self.run_store({"submittedItemRevisionStatus": revision})
        self.assertIn("already", result)
        self.assertEqual(self.calls, [("fetchStatus", None)])

    def test_preserves_other_pending_versions(self):
        revision = {"state": "PENDING_REVIEW", "distributionChannels": [{"crxVersion": "1.4.1"}]}
        with self.assertRaises(ValueError):
            self.run_store({"submittedItemRevisionStatus": revision})
        self.assertEqual(self.calls, [("fetchStatus", None)])


if __name__ == "__main__":
    unittest.main()
