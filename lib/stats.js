// Site-wide totals, read with a service-role Supabase client. Used by the
// admin dashboard (/api/admin "stats") and the weekly email report.

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

async function countAuthUsers(supabaseAdmin, since) {
  let total = 0;
  let anonymous = 0;
  let newSince = 0;
  for (let page = 1; ; page++) {
    const { data, error } = await supabaseAdmin.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw error;
    const users = data?.users || [];
    total += users.length;
    for (const u of users) {
      if (u.is_anonymous) anonymous++;
      if (new Date(u.created_at) >= since) newSince++;
    }
    if (users.length < 1000) break;
  }
  return { total, anonymous, registered: total - anonymous, newSince };
}

async function countRows(supabaseAdmin, table, build = (q) => q) {
  const { count, error } = await build(
    supabaseAdmin.from(table).select("*", { head: true, count: "exact" })
  );
  if (error) throw error;
  return count ?? 0;
}

// Start of "today" in Beijing time, as an ISO timestamp.
function startOfTodayShanghai() {
  const day = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Shanghai" }); // YYYY-MM-DD
  return new Date(`${day}T00:00:00+08:00`).toISOString();
}

// Distinct visitor_ids, paging through the visit rows (every visitor has at
// least one "visit" event, so this covers everyone).
async function countVisitors(supabaseAdmin, sinceIso) {
  const ids = new Set();
  for (let from = 0; ; from += 1000) {
    let q = supabaseAdmin.from("analytics_events").select("visitor_id").eq("type", "visit")
      .order("id").range(from, from + 999);
    if (sinceIso) q = q.gte("created_at", sinceIso);
    const { data, error } = await q;
    if (error) throw error;
    data.forEach((r) => ids.add(r.visitor_id));
    if (data.length < 1000) break;
  }
  return ids.size;
}

async function getAnalytics(supabaseAdmin, weekIso) {
  const today = startOfTodayShanghai();
  const ev = (type, sinceIso) =>
    countRows(supabaseAdmin, "analytics_events", (q) => {
      let r = q.eq("type", type);
      return sinceIso ? r.gte("created_at", sinceIso) : r;
    });
  const [views, clicks, visits, visitors, views_today, clicks_today, visits_today, visitors_today, views_week, clicks_week, first] =
    await Promise.all([
      ev("view"), ev("click"), ev("visit"), countVisitors(supabaseAdmin),
      ev("view", today), ev("click", today), ev("visit", today), countVisitors(supabaseAdmin, today),
      ev("view", weekIso), ev("click", weekIso),
      supabaseAdmin.from("analytics_events").select("created_at").order("id").limit(1),
    ]);
  return {
    views, clicks, visits, visitors,
    views_today, clicks_today, visits_today, visitors_today,
    views_week, clicks_week,
    since: first.data?.[0]?.created_at ?? null,
  };
}

export async function getSiteStats(supabaseAdmin) {
  const since = new Date(Date.now() - WEEK_MS);
  const sinceIso = since.toISOString();

  const [users, posts, postsWeek, analytics] = await Promise.all([
    countAuthUsers(supabaseAdmin, since),
    countRows(supabaseAdmin, "posts"),
    countRows(supabaseAdmin, "posts", (q) => q.gte("created_at", sinceIso)),
    // null if the analytics_events table doesn't exist
    getAnalytics(supabaseAdmin, sinceIso).catch((err) => {
      console.error("analytics stats error:", err?.message);
      return null;
    }),
  ]);

  return {
    users,
    posts: { total: posts, week: postsWeek },
    analytics,
    generatedAt: new Date().toISOString(),
  };
}
