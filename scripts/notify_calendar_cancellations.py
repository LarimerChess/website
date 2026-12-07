"""Email active registrants about confirmed cancellations before publishing the new schedule."""

import argparse
import base64
import hashlib
import json
import os
import re
import subprocess
from datetime import datetime
from email.message import EmailMessage
from pathlib import Path

from googleapiclient.discovery import build
from googleapiclient.errors import HttpError

from firebase_db import connect
from google_auth import credentials
from publish_facebook_feed import instant, lookup
from update_calendar import TZ, access_token

ROOT = Path(__file__).resolve().parents[1]
REGISTRATION_SHEET = "1PaaLHA6tRPU--IjDxQds9Okuv3qOhUN3kuGXAfItgZQ"
PRESIDENT = "president@larimerchess.org"
INACTIVE = {"withdrawn", "moved to month", "moved to night"}


def committed(name):
    return json.loads(subprocess.check_output(["git", "show", f"HEAD:{name}"], cwd=ROOT))


def cancellations(previous, current, previous_feed, calendar_lookup, now):
    def slot(event):
        return event["title"], event["start"]

    previous_rated = {slot(event): event for event in previous
                      if event["calendar"] == "club" and event["page"] and "rated" in event["tags"]}
    still_listed = {(event["page"], event["start"][:10]) for event in current if event["page"]}
    for row in previous_feed["events"]:
        if row["status"] != "active" or instant(row["start"]) <= now:
            continue
        event = previous_rated.get(slot(row))
        if event and (event["page"], event["start"][:10]) not in still_listed:
            if calendar_lookup(row["id"]).get("status") == "cancelled":
                yield row["id"], event


def recipients(event, entries):
    day = event["start"][:10]
    slug = event["page"].strip("/").split("/")[-1]
    addresses = set()
    for entry in entries:
        if entry["Event"] != slug or entry["Status"] in INACTIVE:
            continue
        if entry["Date"] != day:
            if "tournament" in event["tags"] or entry["Date"] != day[:7]:
                continue
            byes = {value.strip() for field in ("Byes", "Zero-point byes")
                    for value in entry.get(field, "").split(",")}
            if day in byes:
                continue
        address = entry["Email"].strip().lower()
        if re.fullmatch(r"[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+", address):
            addresses.add(address)
    return sorted(addresses)


def registrations(db):
    if db.get("registrationData/active") is True:
        table = db.get("registrationData/tables/entries")
        headings = json.loads(table["headings"])
        rows = [[row.get(f"c{column}", "") for column in range(1, len(headings) + 1)]
                for row in table.get("rows", {}).values()]
    else:
        os.environ["LCCC_GOOGLE_TOKEN"] = os.environ["LCCC_GOOGLE_SHEETS_TOKEN"]
        sheets = build("sheets", "v4", credentials=credentials("sheets"), cache_discovery=False)
        values = sheets.spreadsheets().values().get(
            spreadsheetId=REGISTRATION_SHEET, range="Entries", valueRenderOption="FORMATTED_VALUE"
        ).execute()["values"]
        headings, *rows = values
    if not {"Event", "Date", "Status", "Email", "Byes", "Zero-point byes"} <= set(headings):
        raise ValueError("Registration columns are missing.")
    return [dict(zip(headings, row + [""] * len(headings))) for row in rows]


def notification(event, address):
    date = instant(event["start"]).astimezone(TZ)
    day = f"{date:%A, %B} {date.day}, {date.year}"
    message = EmailMessage()
    message["From"] = PRESIDENT
    message["To"] = address
    message["Subject"] = f"Canceled: {event['title']} on {day}"
    message.set_content(
        f"{event['title']} on {day} has been canceled. There will be no play for this event that day.\n\n"
        f"See https://larimerchess.org{event['page']} for the schedule. "
        "If you have questions about your registration, please reply to this email.\n\n"
        "Larimer County Chess Club\n"
    )
    return base64.urlsafe_b64encode(message.as_bytes()).decode("ascii")


def deliver(db, send, occurrence, event, address):
    digest = hashlib.sha256(f"{occurrence}\0{address}".encode()).hexdigest()
    path = f"calendarCancellationMail/{digest}"
    state = db.get(path)
    if state == "sent":
        return False
    if state is not None:
        raise RuntimeError(f"Review the cancellation send receipt {digest} before retrying.")
    # The calendar workflow is serialized. Keep the claim if Gmail's outcome is uncertain.
    db.put(path, "sending")
    try:
        send(notification(event, address))
    except HttpError as error:
        if error.resp.status in (400, 401, 403, 404, 429):
            db.put(path, None)
        raise RuntimeError(f"Gmail cancellation send failed (HTTP {error.resp.status}).") from None
    db.put(path, "sent")
    return True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--send", action="store_true", help="send and save receipts")
    args = parser.parse_args()
    previous = committed("events.json")
    previous_feed = committed("facebook-events.json")
    current = json.loads((ROOT / "events.json").read_bytes())
    token = access_token(os.environ["LCCC_GOOGLE_TOKEN"])
    canceled = list(cancellations(previous, current, previous_feed,
                                  lambda event_id: lookup(event_id, token), datetime.now(TZ)))
    print(f"Confirmed {len(canceled)} canceled registration date(s).", flush=True)
    if not canceled:
        return
    db = connect()
    entries = registrations(db)
    notices = [(occurrence, event, address) for occurrence, event in canceled
               for address in recipients(event, entries)]
    print(f"Matched {len(notices)} cancellation notice(s).", flush=True)
    if args.send and notices:
        # google_auth uses the Calendar environment variable for its default credential profiles.
        os.environ["LCCC_GOOGLE_TOKEN"] = os.environ["LCCC_GMAIL_TOKEN"]
        gmail = build("gmail", "v1", credentials=credentials("gmail-send"), cache_discovery=False)

        def send(raw):
            gmail.users().messages().send(userId="me", body={"raw": raw}).execute()

        count = sum(deliver(db, send, occurrence, event, address) for occurrence, event, address in notices)
        print(f"Gmail accepted {count} new cancellation notice(s).")


if __name__ == "__main__":
    try:
        main()
    except RuntimeError as error:
        raise SystemExit(str(error)) from None
    except Exception:
        raise SystemExit("Cancellation mail failed. Inspect the private registration and send receipts before retrying.") from None
