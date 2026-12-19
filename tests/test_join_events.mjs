import assert from "node:assert/strict";
import test from "node:test";
import { nextRecommendation } from "../join-events.js";

const now = Date.parse("2026-12-19T18:00:00Z");
const upcoming = { start: "2026-12-20T12:00:00-07:00", url: "https://example.org/" };
const events = [
  { ...upcoming, title: "Chess for Beginners at Peak", page: "/events/chess-for-beginners-at-peak/", tags: ["all-ages", "club", "free"] },
  { ...upcoming, title: "Wednesday Night Chess at Purpose Brewing", tags: ["casual", "all-ages", "free"] },
  { ...upcoming, title: "Monday Club Night at Peak", page: "/events/monday-club-night-at-peak/", tags: ["casual", "all-ages", "club", "rated"] },
  { ...upcoming, title: "Fourth Saturday Classic", page: "/events/fourth-saturday-classic/", tags: ["tournament", "all-ages", "club", "rated"] },
  { ...upcoming, title: "Chessmates Scholastic Tournament (K–12)", tags: ["tournament", "youth", "rated"] },
];

test("Join recommendations match program metadata and pick the nearest upcoming start", () => {
  const expected = {
    beginner: "Chess for Beginners at Peak",
    casual: "Wednesday Night Chess at Purpose Brewing",
    club: "Monday Club Night at Peak",
    tournament: "Fourth Saturday Classic",
    scholastic: "Chessmates Scholastic Tournament (K–12)",
  };
  for (const [kind, title] of Object.entries(expected)) {
    const later = events.map((event) => ({ ...event, start: "2026-12-21T12:00:00-07:00" }));
    const past = events.map((event) => ({ ...event, start: "2026-12-19T10:00:00-07:00" }));
    const next = nextRecommendation([...later, ...past, ...events], kind, now);
    assert.equal(next.event.title, title, kind);
    assert.equal(next.event.start, upcoming.start, kind);
  }
});

test("unsuitable or unsafe events leave the calendar links as the fallback", () => {
  const dated = { title: "Example", start: upcoming.start };
  const unsuitable = [
    { ...dated, tags: ["casual", "rated", "all-ages", "free"], url: "https://example.org/" },
    { ...dated, tags: ["casual", "free", "senior"], url: "https://example.org/" },
    { ...dated, tags: ["casual", "free", "all-ages"], url: "javascript:alert(1)" },
    { ...dated, tags: ["casual", "free", "all-ages"], page: "//example.org/" },
  ];
  assert.equal(nextRecommendation(unsuitable, "casual", now), null);
  assert.equal(nextRecommendation(events, "scholastic", Infinity), null);
});
