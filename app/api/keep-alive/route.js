import { createClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";

// Supabase pauses free-tier projects after 7 days without activity. A Vercel
// schedule (see vercel.json) calls this once a day so the database stays awake
// even when nobody visits the site.
export const dynamic = "force-dynamic";

export async function GET(request) {
  const cronSecret = process.env.CRON_SECRET;
  if (cronSecret && request.headers.get("authorization") !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    { auth: { persistSession: false } }
  );

  // A tiny read is enough to count as project activity.
  const { error } = await supabase.from("posts").select("id", { head: true, count: "exact" }).limit(1);
  if (error) {
    console.error("Keep-alive query error:", error.message, error.code);
    return NextResponse.json({ ok: false }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
