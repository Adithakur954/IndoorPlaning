import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from train_seg import pause_for_duty, training_duty


class TrainingResourcesTest(unittest.TestCase):
    def test_duty_can_change_without_restarting_and_bad_writes_keep_last_value(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "control.json"
            model = SimpleNamespace(training_duty=0.5, duty_file=str(path))
            for content, expected in [(json.dumps({"duty": 0.65}), 0.65), ("{", 0.65),
                                      (json.dumps({"duty": 0}), 0.65), (json.dumps({"duty": 0.4}), 0.4)]:
                path.write_text(content)
                model.duty_check_at = 0
                self.assertEqual(training_duty(model), expected)

    def test_pause_accounts_for_completed_cuda_work(self):
        with patch("train_seg.torch.cuda.synchronize") as sync, patch("train_seg.time.perf_counter", return_value=12), \
                patch("train_seg.time.sleep") as sleep:
            pause_for_duty(10, 0.5)
            sync.assert_called_once()
            sleep.assert_called_once_with(2)
            sync.reset_mock()
            sleep.reset_mock()
            pause_for_duty(10, 1)
            sync.assert_not_called()
            sleep.assert_not_called()


if __name__ == "__main__":
    unittest.main()
