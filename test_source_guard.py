import unittest
from unittest.mock import Mock, patch

import generate_calendar as calendar

TABLE = """<table><tr><th>Date</th><th>Time</th><th>At</th><th>Opponent</th><th>Location</th>
<th>Tournament</th><th>Result</th></tr>
<tr><td>Sep 5 (Sat)</td><td>1:30 p.m.</td><td>Away</td><td>Oregon</td><td>Eugene, Ore.</td>
<td></td><td></td></tr></table>"""


def page(site: str, status: int = 200) -> Mock:
    html = (f'<html><head><title>{site}</title><meta property="og:site_name" content="{site}">'
            f"</head><body><h1>2026 Football Schedule</h1>{TABLE}</body></html>")
    return Mock(status_code=status, text=html, raise_for_status=Mock())


class SourceGuardTests(unittest.TestCase):
    def setUp(self):
        sleep = patch.object(calendar.time, "sleep")
        sleep.start()
        self.addCleanup(sleep.stop)

    def test_retries_past_other_school_page(self):
        replies = [page("Montana State University Athletics"), page("Boise State University Athletics")]
        with patch.object(calendar.requests, "get", side_effect=replies) as get:
            games = calendar.fetch_schedule(2026)
        self.assertEqual([g.opponent for g in games], ["Oregon"])
        self.assertEqual(get.call_count, 2)
        self.assertIsNotNone(get.call_args.kwargs["params"])  # cache-busting retry

    def test_refuses_to_publish_other_school_schedule(self):
        with patch.object(calendar.requests, "get", return_value=page("Montana State University Athletics")):
            with self.assertRaises(calendar.WrongSchoolError):
                calendar.fetch_schedule(2026)

    def test_missing_future_season_still_allowed(self):
        with patch.object(calendar.requests, "get", return_value=page("", status=404)):
            self.assertEqual(calendar.fetch_schedule(2027, allow_missing=True), [])

    def test_unpublished_next_season_showing_other_year_is_skipped(self):
        # Boise State page, but it shows the 2026 schedule for a 2027 request.
        with patch.object(calendar.requests, "get", return_value=page("Boise State University Athletics")):
            self.assertEqual(calendar.fetch_schedule(2027, allow_missing=True), [])
            with self.assertRaises(RuntimeError):
                calendar.fetch_schedule(2027)

    def test_tv_lookup_skips_other_school_page(self):
        game = calendar.Game(2026, "2026-09-05", "13:30", "Away", "Oregon", "", "", "")
        with patch.object(calendar.requests, "get", return_value=page("Montana State University Athletics")):
            self.assertEqual(calendar.fetch_official_tv_networks(2026, [game]), {})


if __name__ == "__main__":
    unittest.main()
