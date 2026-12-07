import sys
import unittest
from pathlib import Path
from unittest.mock import Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from notify_calendar_cancellations import cancellations, deliver, instant, recipients


EVENT = {"title": "Monday Club Night at Peak", "calendar": "club",
         "page": "/events/monday-club-night-at-peak/", "tags": ["rated"],
         "start": "2026-12-21T18:30:00-07:00"}
NOW = instant("2026-12-07T17:00:00-07:00")
FEED = {"events": [{"id": "occurrence", "status": "active",
                    "title": EVENT["title"], "start": EVENT["start"]}]}


class CancellationMailTests(unittest.TestCase):
    def test_only_future_calendar_cancellations_missing_from_registration(self):
        lookup = Mock(return_value={"status": "cancelled"})
        self.assertEqual(list(cancellations([EVENT], [], FEED, lookup, NOW)), [("occurrence", EVENT)])
        lookup.assert_called_once_with("occurrence")
        lookup.reset_mock()
        replacement = dict(EVENT, start="2026-12-21T19:30:00-07:00")
        self.assertEqual(list(cancellations([EVENT], [replacement], FEED, lookup, NOW)), [])
        self.assertEqual(list(cancellations([EVENT], [], FEED, lookup, instant(EVENT["start"]))), [])
        lookup.assert_not_called()
        lookup.return_value = {"status": "confirmed"}
        self.assertEqual(list(cancellations([EVENT], [], FEED, lookup, NOW)), [])

    def test_recipient_selection_uses_active_entries_and_monthly_byes(self):
        def entry(date, email, status="registered", **byes):
            return {"Event": "monday-club-night-at-peak", "Date": date,
                    "Email": email, "Status": status, **byes}

        entries = [
            entry("2026-12-21", "Single@example.com"),
            entry("2026-12", "single@example.com"),
            entry("2026-12", "monthly@example.com"),
            entry("2026-12", "half@example.com", Byes="2026-12-07, 2026-12-21"),
            entry("2026-12", "zero@example.com", **{"Zero-point byes": "2026-12-21"}),
            entry("2026-12-21", "withdrawn@example.com", "withdrawn"),
            entry("2026-12-21", "moved@example.com", "moved to month"),
            entry("2026-12-14", "other@example.com"),
        ]
        self.assertEqual(recipients(EVENT, entries), ["monthly@example.com", "single@example.com"])
        self.assertEqual(recipients(dict(EVENT, tags=["rated", "tournament"]), entries),
                         ["single@example.com"])

    def test_receipt_prevents_repeat_delivery(self):
        stored = {}
        db = Mock()
        db.get.side_effect = stored.get
        db.put.side_effect = stored.__setitem__
        send = Mock()
        self.assertTrue(deliver(db, send, "occurrence", EVENT, "one@example.com"))
        self.assertFalse(deliver(db, send, "occurrence", EVENT, "one@example.com"))
        send.assert_called_once()

    def test_uncertain_send_is_held_for_review(self):
        stored = {}
        db = Mock()
        db.get.side_effect = stored.get
        db.put.side_effect = stored.__setitem__
        send = Mock(side_effect=TimeoutError)
        with self.assertRaises(TimeoutError):
            deliver(db, send, "occurrence", EVENT, "one@example.com")
        with self.assertRaisesRegex(RuntimeError, "Review"):
            deliver(db, send, "occurrence", EVENT, "one@example.com")
        send.assert_called_once()
