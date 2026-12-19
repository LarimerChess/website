"""Tests for scripts/build_pages.py: dates, descriptions, fees, Event data, and the sitemap.

    python -m unittest discover tests
"""

import importlib.util
import re
import tempfile
import unittest
from unittest import mock
from pathlib import Path

spec = importlib.util.spec_from_file_location(
    "build_pages", Path(__file__).resolve().parent.parent / "scripts" / "build_pages.py")
bp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bp)

PEAK = {"name": "Peak Community Church", "street": "500 Mathews St", "city": "Fort Collins", "region": "CO", "zip": "80524"}
DESCRIPTION = """Cost: $15 entry, free for players under 18. If the fee is a hardship, pay what you can.
Time control: G/30;+30.

A monthly US Chess rated tournament at classical speed in Old Town Fort Collins.

Round times
• Round 1: 10:00 AM
• Round 2: 12:15 PM

Questions: president@larimerchess.org
larimerchess.org"""
CLASSIC = {"title": "First Saturday Classic", "organizer": bp.CLUB, "tags": ["tournament", "club", "rated"], "price": "15",
           "page": "/events/first-saturday-classic/", "start": "2026-11-07T10:00:00-07:00",
           "end": "2026-11-07T19:00:00-07:00", "allDay": False, "place": PEAK, "city": "Fort Collins",
           "location": "Peak Community Church, 500 Mathews St, Fort Collins, CO 80524, USA", "description": DESCRIPTION}
SITEMAP = """<url><loc>https://larimerchess.org/</loc></url>
<url><loc>https://larimerchess.org/events/</loc><lastmod>2026-10-01</lastmod></url>
<url><loc>https://larimerchess.org/events/old-tournament/</loc><lastmod>2026-09-01</lastmod></url>
<url><loc>https://larimerchess.org/events/first-saturday-classic/</loc><lastmod>2026-10-02</lastmod></url>
<url><loc>https://larimerchess.org/scholastic/</loc><lastmod>2026-10-01</lastmod></url>
<url><loc>https://larimerchess.org/minutes/</loc></url>"""



class Fees(unittest.TestCase):
    PRICES = {"club-night": [
        {"applies": "all", "kind": "night", "adult": 8, "senior": 8, "youth": 0},
        {"applies": "2026-10", "kind": "night", "adult": 7, "senior": 5, "youth": 0},
        {"applies": "2026-10-26", "kind": "night", "adult": 0, "senior": 0, "youth": 0},
        {"applies": "2026-10", "kind": "month", "adult": 15, "senior": 10, "youth": 2.5},
    ]}

    def test_the_most_specific_row_wins(self):
        fee = lambda value, kind="night": (bp.fee(self.PRICES, "club-night", kind, value) or {}).get("adult")
        self.assertEqual([fee("2026-10-26"), fee("2026-10-19"), fee("2026-11-02"), fee("2026-10", "month"),
                          fee("2026-11", "month")], [0, 7, 8, 15, None])

    FEES = {"round": 0.5, "arena": 3, "card": {"percent": 2.5, "fixed": 0.5}}

    def test_wording(self):
        rows = self.PRICES["club-night"]
        text = lambda row, rounds=1: bp.fee_text(row, 0.5 * rounds)
        self.assertEqual([text(rows[0]), text(rows[1]), text(rows[2]), text(rows[3], 4), text(None)],
                         ["$8.50, reduced rate $0.50 under 18", "$7.50 adults, $5.50 seniors (65+), reduced rate $0.50 under 18",
                          "$0.50, reduced rate $0.50 under 18", "$17 adults, $12 seniors (65+), reduced rate $4.50 under 18",
                          "fee to be announced"])

    def test_rating_fee(self):
        night = {"start": "2026-10-12T18:30:00-06:00", "tags": ["casual"]}
        nights = [night, {**night, "start": "2026-10-19T18:30:00-06:00"}, {**night, "start": "2026-11-02T18:30:00-07:00"}]
        fee = lambda *args: bp.rating_fee(self.FEES, *args)
        self.assertEqual([fee(night), fee(night, "2026-10", nights), fee({**CLASSIC, "rounds": "4"}),
                          fee({**CLASSIC, "pairing": "quad"}), fee({**CLASSIC, "pairing": "arena"}), fee(CLASSIC)],
                         [0.5, 1.0, 2.0, 1.5, 3, None])
        row = {"applies": "all", "kind": "entry", "adult": 15, "senior": 15, "youth": 0}
        self.assertEqual(bp.fee_text(row, fee({**CLASSIC, "pairing": "arena"})), "$18, reduced rate $3 under 18")


class Dates(unittest.TestCase):
    def test_time_ranges_follow_the_style_guide(self):
        self.assertEqual(bp.when_text(CLASSIC), "Saturday, November 7, 2026, 10:00 AM – 7:00 PM")
        morning = {**CLASSIC, "end": "2026-11-07T11:30:00-07:00"}
        self.assertEqual(bp.when_text(morning), "Saturday, November 7, 2026, 10:00 – 11:30 AM")
        self.assertEqual(bp.when_text({**CLASSIC, "allDay": True}), "Saturday, November 7, 2026")

    def test_us_chess_days(self):
        self.assertEqual(bp.days_text("2026-10-17", "2026-10-17"), "Saturday, October 17, 2026")
        self.assertEqual(bp.days_text("2026-10-17", "2026-10-17", weekday=False), "October 17, 2026")
        self.assertEqual(bp.days_text("2026-10-10", "2026-10-17"), "October 10–17, 2026")
        self.assertEqual(bp.days_text("2026-09-26", "2026-10-03"), "September 26 – October 3, 2026")
        self.assertEqual(bp.days_text("2026-12-30", "2027-01-02"), "December 30, 2026 – January 2, 2027")
        self.assertEqual(bp.days_html("2026-10-10", "2026-10-17"),
                         '<time datetime="2026-10-10">October 10</time>–&#8288;<time datetime="2026-10-17">17, 2026</time>')
        self.assertEqual(bp.days_html("2026-09-26", "2026-10-03"),
                         '<time datetime="2026-09-26">September 26</time> – <time datetime="2026-10-03">October 3, 2026</time>')
        self.assertEqual(bp.days_html("2026-10-10", "2026-10-10", weekday=False), '<time datetime="2026-10-10">October 10, 2026</time>')


class MonthlyTotals(unittest.TestCase):
    def test_total_stays_fixed_for_four_or_five_nights_without_changing_rating_or_youth(self):
        event = "monday-club-night-at-peak"
        prices = {"fees": {"round": 0.5}, "monthly_totals": {event: {"from": "2026-11", "adult": 17.5, "senior": 12.5}},
                  event: [{"applies": "2026-10", "kind": "month", "adult": 15, "senior": 10, "youth": 0},
                          {"applies": "all", "kind": "month", "adult": 16, "senior": 11, "youth": 0},
                          {"applies": "all", "kind": "night", "adult": 8, "senior": 6, "youth": 0}]}
        events = [{"page": f"/events/{event}/", "start": day + "T18:30:00-07:00"}
                  for day in ["2026-11-02", "2026-11-09", "2026-11-16", "2026-11-23", "2026-11-30",
                              "2026-12-07", "2026-12-14", "2026-12-21", "2026-12-28"]]
        for dated in [events, events[1:]]:
            result = bp.monthly_prices(prices, dated)
            for month in ["2026-11", "2026-12"]:
                count = sum(e["start"].startswith(month) for e in dated)
                row = bp.fee(result, event, "month", month)
                self.assertEqual([row[c] + 0.5 * count for c in ["adult", "senior", "youth"]], [17.5, 12.5, 0.5 * count])
            self.assertEqual(bp.fee(result, event, "month", "2026-10")["adult"], 15)
            self.assertEqual(bp.fee(result, event, "night", "2026-11-02")["adult"], 8)
            self.assertEqual(result["fees"]["round"], 0.5)
            self.assertEqual(bp.monthly_prices(result, dated), result)


class HomeTimeControl(unittest.TestCase):
    def test_follows_the_next_event_and_keeps_other_home_content(self):
        template = '<p>Club night: <span data-event-time-control="/events/first-saturday-classic/">Old control</span></p><p>Saturday Slow: G/70;d10</p>'
        changed = {**CLASSIC, "description": "Time control: G/60;+30 (60 minutes, 30-second increment). Regular rated."}
        later = {**CLASSIC, "start": "2026-12-05T10:00:00-07:00"}
        out = bp.home_time_controls(template, [later, changed])
        self.assertIn('>G/60;+30 (60 minutes, 30-second increment). Regular rated.</span>', out)
        self.assertIn('<p>Saturday Slow: G/70;d10</p>', out)
        self.assertNotIn("Old control", out)

    def test_missing_event_or_control_fails_instead_of_keeping_stale_text(self):
        template = '<span data-event-time-control="/events/first-saturday-classic/">Old control</span>'
        for events in ([], [{**CLASSIC, "description": "Welcome."}]):
            with self.subTest(events=events), self.assertRaises(ValueError):
                bp.home_time_controls(template, events)

    def test_event_text_is_escaped_for_html(self):
        template = '<span data-event-time-control="/events/first-saturday-classic/">Old</span>'
        out = bp.home_time_controls(template, [{**CLASSIC, "description": "Time control: G/60;+30 <regular & rated>"}])
        self.assertIn("G/60;+30 &lt;regular &amp; rated&gt;", out)


class Description(unittest.TestCase):
    def test_labels_lists_and_links(self):
        out = bp.description_html(DESCRIPTION)
        self.assertIn("<p><strong>Cost:</strong> $15 entry", out)
        self.assertIn("<p>Round times</p>\n      <ul><li>Round 1: 10:00 AM</li><li>Round 2: 12:15 PM</li></ul>", out)
        self.assertIn('<a href="mailto:president@larimerchess.org">president@larimerchess.org</a>', out)
        self.assertNotIn("<br>larimerchess.org", out)

    def test_outside_links_open_in_a_new_tab_and_hide_the_fragment(self):
        out = bp.linked("Join at https://new.uschess.org/join-us-chess#:~:text=Individual")
        self.assertIn('href="https://new.uschess.org/join-us-chess#:~:text=Individual" target="_blank"', out)
        self.assertIn(">new.uschess.org/join-us-chess<span", out)

    def test_summary_and_cost(self):
        self.assertEqual(bp.summary(CLASSIC), "A monthly US Chess rated tournament at classical speed in Old Town Fort Collins.")
        self.assertEqual(bp.cost(CLASSIC), "$15 entry, free for players under 18.")


class SwissPairingNotice(unittest.TestCase):
    PRICES = {"fees": {"round": 0.5, "arena": 3}}

    def test_swiss_tournaments_and_club_nights_disclose_pairing_in_details_and_registration(self):
        for tags in (CLASSIC["tags"], ["club", "rated", "weekly"]):
            with self.subTest(tags=tags):
                page = bp.series_page([{**CLASSIC, "tags": tags, "pairing": "swiss"}], self.PRICES)
                for section in ("details", "register"):
                    body = page.split(f'<section id="{section}">')[1].split("</section>")[0]
                    self.assertIn("single-section events normally use accelerated pairings within rating groups", body)
                    self.assertIn("Events with multiple sections normally use standard Swiss pairings", body)
                    self.assertIn("upper group gets one extra point for pairing only", body)

    def test_other_formats_do_not_disclose_swiss_pairing(self):
        for pairing in ("", "quad", "arena"):
            with self.subTest(pairing=pairing):
                page = bp.series_page([{**CLASSIC, "pairing": pairing}], self.PRICES)
                self.assertNotIn("accelerated pairings", page)


class Invitational(unittest.TestCase):
    def test_legacy_capacity_does_not_limit_registration_choices(self):
        page = bp.register_html([{**CLASSIC, "capacity": 50},
                                 {**CLASSIC, "start": "2026-12-05T10:00:00-07:00", "capacity": 40}], {"fees": Fees.FEES})
        self.assertNotIn("data-capacity", page)
        one = bp.register_html([{**CLASSIC, "capacity": 50}], {"fees": Fees.FEES})
        self.assertNotIn("data-capacity", one)

    def test_registration_is_closed_but_entries_show(self):
        page = bp.register_html([{**CLASSIC, "tags": [*CLASSIC["tags"], "invitational"]}], {"fees": Fees.FEES})
        self.assertIn('data-invitational="yes"', page)
        self.assertIn('<p class="register-invitational">', page)
        self.assertIn('id="entries"', page)
        self.assertNotIn("data-invitational", bp.register_html([CLASSIC], {"fees": Fees.FEES}))


class Byes(unittest.TestCase):
    PRICES = {"fees": Fees.FEES}

    def test_a_swiss_offers_its_rounds_with_the_times_given(self):
        page = bp.register_html([{**CLASSIC, "rounds": "3", "pairing": "swiss"}], self.PRICES)
        self.assertEqual(re.findall(r'<input id="register-bye-(\d)" name="byes" type="checkbox" value="\1">\s*<label for="register-bye-\1">([^<]+)<', page),
                         [("1", "Round 1, 10:00 AM"), ("2", "Round 2, 12:15 PM"), ("3", "Round 3")])
        self.assertIn('<fieldset class="run-sections" aria-describedby="register-byes-hint">\n'
                      "          <legend>Rounds you'll miss</legend>", page)
        self.assertIn('<p id="register-byes-hint" class="register-hint">The first round you select is a half-point bye. Any others are zero-point byes.', page)
        self.assertIn("Request a last-round half-point bye before the second-to-last round starts.", page)
        self.assertLess(page.index('id="register-phone-hint"'), page.index("<fieldset class=\"run-sections\""))
        self.assertLess(page.index("<fieldset class=\"run-sections\""), page.index('<div class="register-remember" hidden>'))

    def test_a_round_time_shows_without_its_note(self):
        slow = {**CLASSIC, "rounds": "2", "description": DESCRIPTION.replace("12:15 PM", "1:30 PM, after a lunch break")}
        self.assertIn('<label for="register-bye-2">Round 2, 1:30 PM</label>', bp.register_html([slow], self.PRICES))

    def test_no_byes_for_a_quad_an_arena_or_an_event_without_rounds(self):
        for event in [{**CLASSIC, "rounds": "3", "pairing": "quad"}, {**CLASSIC, "rounds": "3", "pairing": "arena"}, CLASSIC]:
            self.assertNotIn('name="byes"', bp.register_html([event], self.PRICES), event.get("pairing"))

    def test_a_club_night_offers_each_months_nights_for_that_month_only(self):
        night = {**CLASSIC, "title": "Monday Club Night", "tags": ["casual", "club", "rated"], "pairing": "swiss",
                 "page": "/events/monday-club-night/"}
        starts = ["2026-10-19T18:30:00-06:00", "2026-10-26T18:30:00-06:00", "2026-11-02T18:30:00-07:00"]
        page = bp.register_html([{**night, "start": start, "end": start} for start in starts], self.PRICES)
        months = re.findall(r'<fieldset class="run-sections" data-month="([\d-]+)" hidden disabled '
                            r'aria-describedby="register-byes-\1-hint">(.*?)</fieldset>', page, re.S)
        self.assertEqual([(month, re.findall(r'value="([\d-]+)">\s*<label for="register-bye-\1">([^<]+)<', body)) for month, body in months],
                         [("2026-10", [("2026-10-19", "Monday, October 19"), ("2026-10-26", "Monday, October 26")]),
                          ("2026-11", [("2026-11-02", "Monday, November 2")])])
        self.assertIn("<legend>Nights you'll miss</legend>", months[0][1])
        self.assertIn('<p id="register-byes-2026-10-hint" class="register-hint">The first night you select is a half-point bye. Any others are zero-point byes.', months[0][1])
        self.assertIn("Request a half-point bye for the last night before the second-to-last night starts.", months[0][1])


class Unrated(unittest.TestCase):
    def test_a_free_class_has_no_register_form(self):
        beginners = {**CLASSIC, "title": "Chess for Beginners at Peak", "tags": ["all-ages", "club", "free"], "price": "0",
                     "page": "/events/chess-for-beginners-at-peak/"}
        page = bp.series_page([beginners], {"fees": Fees.FEES})
        self.assertIn("A free class of the Larimer County Chess Club", page)
        self.assertNotIn('id="register"', page)
        self.assertNotIn("register.js", page)
        self.assertIn('id="register"', bp.series_page([CLASSIC], {"fees": Fees.FEES}))


class EventData(unittest.TestCase):
    def test_tournaments_point_to_their_page(self):
        data = bp.event_data(CLASSIC)
        self.assertEqual(data["url"], "https://larimerchess.org/events/first-saturday-classic/")
        self.assertEqual(data["offers"]["url"], data["url"])
        self.assertEqual(data["location"]["address"]["streetAddress"], "500 Mathews St")
        club_night = bp.event_data({**CLASSIC, "page": "", "price": ""})
        self.assertEqual(club_night["url"], bp.EVENTS_PAGE)
        self.assertNotIn("offers", club_night)

    def test_script_cannot_be_closed_by_the_data(self):
        self.assertNotIn("</script><", bp.data_script([{**CLASSIC, "title": "</script><b>"}]))


class Sitemap(unittest.TestCase):
    def test_lastmod_moves_only_for_changed_pages(self):
        pages = {"events/first-saturday-classic/": "", "events/third-saturday-slow/": ""}
        edits = {"minutes/index.html": "2026-09-24", "scholastic/index.html": "2026-09-30", "index.html": "2026-10-05"}
        with mock.patch.object(bp, "content_changed", lambda path, today: edits[path]):
            out = bp.sitemap(SITEMAP, pages, {"events/": True}, "2026-10-08")
        self.assertEqual(out.count("<url>"), 6)
        self.assertNotIn("old-tournament", out)
        self.assertIn("events/</loc><lastmod>2026-10-08<", out)
        self.assertIn("first-saturday-classic/</loc><lastmod>2026-10-02<", out)
        self.assertIn("third-saturday-slow/</loc><lastmod>2026-10-08<", out)
        self.assertIn("scholastic/</loc><lastmod>2026-10-01<", out)
        self.assertIn("minutes/</loc><lastmod>2026-09-24<", out)
        self.assertIn("larimerchess.org/</loc><lastmod>2026-10-05<", out)

    def test_page_text_changes_count_but_styles_and_whitespace_do_not(self):
        with mock.patch.object(bp, "git_text", lambda spec: '<style>\nold</style><script src="calendar.js?v=1"></script>\n<p>Hi</p>'), \
             mock.patch.object(bp.Path, "read_text", lambda *_, **__: '<style>new</style><script src="calendar.js?v=2"></script> <p>Hi</p>'):
            self.assertIsNone(bp.content_changed("index.html", "2026-10-08"))
        with mock.patch.object(bp, "git_text", lambda spec: "<p>Hi</p>"), \
             mock.patch.object(bp.Path, "read_text", lambda *_, **__: "<p>Hello</p>"):
            self.assertEqual(bp.content_changed("index.html", "2026-10-08"), "2026-10-08")


class Archive(unittest.TestCase):
    def test_a_past_event_keeps_its_details_and_links_its_results(self):
        page = bp.archived_page(CLASSIC, [("results/first-saturday-classic-2026-11-07/", "Saturday, November 7, 2026")])
        self.assertIn(bp.ARCHIVED, page)
        self.assertNotIn(bp.GENERATED, page)
        self.assertIn('<a href="/results/first-saturday-classic-2026-11-07/">Saturday, November 7, 2026</a>', page)
        self.assertIn("A monthly US Chess rated tournament", page)
        self.assertNotIn("register.js", page)
        self.assertEqual(bp.json.loads(bp.LAST_EVENT.search(page).group(1)), CLASSIC)

    def test_a_past_event_rated_over_other_days_shows_us_chess_days(self):
        quad = {**CLASSIC, "start": "2026-10-17T00:00:00-06:00", "end": "2026-10-17T00:00:00-06:00", "allDay": True}
        page = bp.archived_page(quad, [], {"start": "2026-10-10", "end": "2026-10-17"})
        self.assertIn('It was last scheduled for <time datetime="2026-10-10">October 10</time>–&#8288;'
                      '<time datetime="2026-10-17">17, 2026</time>.', page)
        self.assertIn("<h2>Details from October 10–17, 2026</h2>", page)
        self.assertEqual(bp.json.loads(bp.LAST_EVENT.search(page).group(1)), quad)
        # Rated on its own day, it shows the calendar's date and times as before.
        same = bp.archived_page(CLASSIC, [], {"start": "2026-11-07", "end": "2026-11-07"})
        self.assertEqual(same, bp.archived_page(CLASSIC, []))

    def test_results_pages_by_date_and_month_but_not_a_longer_name(self):
        with tempfile.TemporaryDirectory() as root:
            for name in ("quad-2026-10-10", "quad-2-2026-10-17", "night-2026-10", "night-2026-11"):
                (Path(root) / "results" / name).mkdir(parents=True)
                if name != "night-2026-11":
                    (Path(root) / "results" / name / "index.html").write_text("", encoding="utf-8")
            self.assertEqual(bp.results_pages("events/quad/", Path(root)),
                             [("results/quad-2026-10-10/", "Saturday, October 10, 2026")])
            self.assertEqual(bp.results_pages("events/night/", Path(root)), [("results/night-2026-10/", "October 2026")])
            (Path(root) / "rated-dates.json").write_text(
                '{"quad-2/2026-10-17": {"start": "2026-10-10", "end": "2026-10-17"}}', encoding="utf-8")
            self.assertEqual(bp.results_pages("events/quad-2/", Path(root)), [("results/quad-2-2026-10-17/", "October 10–17, 2026")])

    def test_the_sitemap_lists_each_page_once(self):
        with mock.patch.object(bp, "content_changed", lambda path, today: None):
            out = bp.sitemap(SITEMAP + "\n<url><loc>https://larimerchess.org/events/</loc></url>",
                             {"events/first-saturday-classic/": "", "events/old-tournament/": ""}, {}, "2026-10-08")
        self.assertEqual(out.count("/events/</loc>"), 1)
        self.assertEqual(out.count("old-tournament/</loc>"), 1)


if __name__ == "__main__":
    unittest.main()
