const beginnerPage = "/events/chess-for-beginners-at-peak/";
const clubPage = "/events/monday-club-night-at-peak/";
const matches = {
  beginner: (event) => event.page === beginnerPage,
  casual: (event, tags) => tags.includes("casual") && !tags.includes("rated")
    && tags.includes("all-ages") && tags.includes("free"),
  club: (event) => event.page === clubPage,
  tournament: (event, tags) => tags.includes("club") && tags.includes("all-ages")
    && tags.includes("tournament") && !tags.includes("invitational"),
  scholastic: (event, tags) => tags.includes("youth") && tags.includes("tournament")
    && !tags.includes("invitational"),
};

function eventLink(event) {
  if (/^\/events\/[a-z0-9-]+\/$/.test(event.page)) return event.page;
  try {
    const url = new URL(event.url);
    if (url.protocol === "https:") return url.href;
  } catch {
    return null;
  }
  return null;
}

export function nextRecommendation(events, kind, now = Date.now()) {
  if (!Object.hasOwn(matches, kind)) return null;
  let next = null;
  for (const event of events) {
    const start = Date.parse(event?.start);
    if (!(start >= now) || (next && start >= next.start)) continue;
    if (typeof event.title !== "string" || !event.title.trim()) continue;
    if (!matches[kind](event, Array.isArray(event.tags) ? event.tags : [])) continue;
    const href = eventLink(event);
    if (href) next = { event, start, href };
  }
  return next;
}

const date = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Denver", weekday: "short", month: "short", day: "numeric", year: "numeric",
});
const time = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Denver", hour: "numeric", minute: "2-digit", timeZoneName: "short",
});

async function showRecommendations(slots) {
  try {
    const response = await fetch("/events.json", { cache: "no-cache" });
    if (!response.ok) return;
    const events = await response.json();
    if (!Array.isArray(events)) return;
    const now = Date.now();
    for (const slot of slots) {
      const next = nextRecommendation(events, slot.dataset.joinEvent, now);
      if (!next) continue;
      const link = document.createElement("a");
      link.href = next.href;
      link.textContent = next.event.title;
      const when = document.createElement("time");
      when.dateTime = next.event.start;
      when.textContent = date.format(next.start);
      if (!next.event.allDay) when.textContent += `, ${time.format(next.start)}`;
      slot.append("Next: ", link, " · ", when);
    }
  } catch {
    // The program links remain available when the calendar feed fails.
  }
}

if (typeof document !== "undefined") {
  const slots = document.querySelectorAll("[data-join-event]");
  if (slots.length) showRecommendations(slots);
}
