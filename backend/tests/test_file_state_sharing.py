import unittest
from unittest.mock import Mock, patch

from file_state import retry_sharing


class SnapshotSharing(unittest.TestCase):
    def test_transient_windows_error_is_retried(self):
        operation = Mock(side_effect=[PermissionError(), PermissionError(), b"verified"])
        with patch("file_state.sleep") as pause:
            self.assertEqual(retry_sharing(operation, windows=True), b"verified")
        self.assertEqual(operation.call_count, 3)
        self.assertEqual(pause.call_count, 2)

    def test_permanent_error_is_bounded_and_propagated(self):
        operation = Mock(side_effect=PermissionError())
        with patch("file_state.sleep"), self.assertRaises(PermissionError):
            retry_sharing(operation, windows=True)
        self.assertEqual(operation.call_count, 6)
