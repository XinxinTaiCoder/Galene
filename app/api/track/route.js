import { createClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";

// Receives batched analytics events from lib/analytics.js and stores them in
// analytics_events. The table has RLS with no policies, so only this route
// (service role) can write to it.
const TYPES = new Set(["visit", "view", "click"]);
const MAX_EVENTS = 50;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function str(v, max) {
  return typeof v === "string" && v.length > 0 ? v.slice(0, max) : null;
}

export async function POST(request) {
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return NextResponse.json({ ok: false }, { status: 503 });
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  }

  const events = Array.isArray(body?.events) ? body.events.slice(0, MAX_EVENTS) : [];
  const rows = events
    .filter((e) => e && TYPES.has(e.type) && str(e.visitor_id, 64) && str(e.session_id, 64))
    .map((e) => ({
      type: e.type,
      visitor_id: str(e.visitor_id, 64),
      session_id: str(e.session_id, 64),
      user_id: typeof e.user_id === "string" && UUID_RE.test(e.user_id) ? e.user_id : null,
      path: str(e.path, 200),
      target: e.type === "click" ? str(e.target, 60) : null,
    }));

  if (rows.length === 0) return NextResponse.json({ ok: true, stored: 0 });

  const supabaseAdmin = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY,
    { auth: { autoRefreshToken: false, persistSession: false } }
  );
  const { error } = await supabaseAdmin.from("analytics_events").insert(rows);
  if (error) {
    console.error("track insert error:", error.message, error.code);
    return NextResponse.json({ ok: false }, { status: 500 });
  }
  return NextResponse.json({ ok: true, stored: rows.length });
}
