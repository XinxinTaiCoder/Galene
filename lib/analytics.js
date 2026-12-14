// First-party analytics tracker (browser only). Records:
//   visit — a new session (first activity after 30 min of inactivity)
//   view  — a page load or an in-app screen (tab) change
//   click — a click on a button / link / role=button element
// Events are batched and sent to /api/track, which writes them to the
// analytics_events table with the service role key.

const VID_KEY = "galene_vid";
const SID_KEY = "galene_sid";
const LAST_KEY = "galene_last_activity";
const SESSION_GAP_MS = 30 * 60 * 1000;
const FLUSH_MS = 5000;

let queue = [];
let userId = null;
let timer = null;
let started = false;

function randomId() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

function store(key, value) {
  try {
    if (value === undefined) return localStorage.getItem(key);
    localStorage.setItem(key, value);
  } catch {
    // storage blocked (private mode etc.) — fall back to in-memory ids
  }
  return value;
}

const memory = {};
function getVisitorId() {
  let vid = store(VID_KEY) || memory.vid;
  if (!vid) vid = memory.vid = store(VID_KEY, randomId());
  return vid;
}

// Returns the current session id, starting a new session (and queueing a
// "visit") when there's been no activity for SESSION_GAP_MS.
function touchSession() {
  const now = Date.now();
  const last = Number(store(LAST_KEY) || memory.last || 0);
  let sid = store(SID_KEY) || memory.sid;
  if (!sid || now - last > SESSION_GAP_MS) {
    sid = memory.sid = store(SID_KEY, randomId());
    queue.push(baseEvent("visit", sid));
  }
  memory.last = now;
  store(LAST_KEY, String(now));
  return sid;
}

function baseEvent(type, sid, extra = {}) {
  return {
    type,
    visitor_id: getVisitorId(),
    session_id: sid,
    user_id: userId,
    path: extra.path ?? location.pathname,
    target: extra.target ?? null,
  };
}

function isExcluded() {
  return typeof location === "undefined" || location.pathname.startsWith("/admin");
}

function enqueue(type, extra) {
  if (isExcluded()) return;
  const sid = touchSession();
  queue.push(baseEvent(type, sid, extra));
  if (!timer) timer = setTimeout(flush, FLUSH_MS);
}

export function flush(useBeacon = false) {
  clearTimeout(timer);
  timer = null;
  if (queue.length === 0) return;
  const events = queue.splice(0, 50);
  const body = JSON.stringify({ events });
  try {
    if (useBeacon && navigator.sendBeacon) {
      navigator.sendBeacon("/api/track", new Blob([body], { type: "application/json" }));
    } else {
      fetch("/api/track", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        keepalive: true,
      }).catch(() => {});
    }
  } catch {
    // analytics must never break the app
  }
  if (queue.length > 0) timer = setTimeout(flush, FLUSH_MS);
}

export function trackView(path) {
  enqueue("view", { path: path ?? location.pathname });
}

export function setTrackUser(id) {
  userId = id || null;
}

function labelFor(el) {
  const raw =
    el.getAttribute("aria-label") ||
    el.getAttribute("title") ||
    el.getAttribute("data-track") ||
    el.textContent ||
    el.tagName.toLowerCase();
  return raw.replace(/\s+/g, " ").trim().slice(0, 60);
}

export function startTracking() {
  if (started || typeof window === "undefined") return;
  started = true;

  document.addEventListener(
    "click",
    (e) => {
      const el = e.target?.closest?.("button, a, [role=button], input[type=submit], summary");
      if (!el) return;
      enqueue("click", { target: labelFor(el) });
    },
    { capture: true, passive: true }
  );

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flush(true);
  });
  window.addEventListener("pagehide", () => flush(true));
}
