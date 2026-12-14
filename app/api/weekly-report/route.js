import { createClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { getSiteStats } from "@/lib/stats";

// Weekly summary email to the admin: total users, total clicks, total posts
// (plus this week's additions). Triggered by the "weekly-report" schedule in
// vercel.json.
export const dynamic = "force-dynamic";

const ADMIN_EMAIL = process.env.ADMIN_NOTIFY_EMAIL || "galene_support@proton-mail.com";
const RESEND_FROM = process.env.RESEND_FROM || "Galene <onboarding@resend.dev>";

const fmt = (n) => (n === null || n === undefined ? "—" : Number(n).toLocaleString("en-US"));

function row(label, total, week) {
  return `<tr>
    <td style="padding:10px 14px;border-bottom:1px solid #EBDDD2;color:#4A2F3D">${label}</td>
    <td style="padding:10px 14px;border-bottom:1px solid #EBDDD2;font-weight:700;font-size:18px;color:#4A2F3D;text-align:right">${fmt(total)}</td>
    <td style="padding:10px 14px;border-bottom:1px solid #EBDDD2;color:#7E9484;text-align:right">+${fmt(week)}</td>
  </tr>`;
}

export async function GET(request) {
  const cronSecret = process.env.CRON_SECRET;
  if (cronSecret && request.headers.get("authorization") !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!process.env.RESEND_API_KEY || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return NextResponse.json({ ok: false, reason: "not configured" }, { status: 503 });
  }

  const supabaseAdmin = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY,
    { auth: { autoRefreshToken: false, persistSession: false } }
  );

  let stats;
  try {
    stats = await getSiteStats(supabaseAdmin);
  } catch (err) {
    console.error("weekly-report stats error:", err?.message);
    return NextResponse.json({ ok: false }, { status: 500 });
  }

  const a = stats.analytics;
  const date = new Date().toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai" });
  const html = `<div style="font-family:-apple-system,sans-serif;max-width:520px;color:#4A2F3D">
    <h2 style="margin:0 0 4px">🌊 Galene 周报 · ${date}</h2>
    <p style="margin:0 0 16px;color:#8C7480;font-size:13px">累计总数 / 最近 7 天新增</p>
    <table style="border-collapse:collapse;width:100%;background:#fff;border:1px solid #EBDDD2;border-radius:12px">
      <tr style="color:#8C7480;font-size:12px">
        <td style="padding:8px 14px">指标</td><td style="padding:8px 14px;text-align:right">累计</td><td style="padding:8px 14px;text-align:right">本周</td>
      </tr>
      ${row("👥 用户数", stats.users.total, stats.users.newSince)}
      ${row("👆 点击数 (clicks)", a?.clicks, a?.clicks_week)}
      ${row("📝 发帖数", stats.posts.total, stats.posts.week)}
      ${row("👀 浏览量 (views)", a?.views, a?.views_week)}
    </table>
    <p style="margin:14px 0 0;color:#8C7480;font-size:12px">
      用户中注册 ${fmt(stats.users.registered)} 人、匿名 ${fmt(stats.users.anonymous)} 人。
      ${a ? `累计访问量 ${fmt(a.visits)} 次，独立访客 ${fmt(a.visitors)} 个。点击/浏览自 ${new Date(a.since || Date.now()).toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai" })} 开始统计。` : "点击/浏览统计尚未启用（analytics_events 表不存在）。"}
    </p>
  </div>`;

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: RESEND_FROM,
      to: [ADMIN_EMAIL],
      subject: `📊 Galene 周报：用户 ${fmt(stats.users.total)} · 点击 ${fmt(a?.clicks)} · 帖子 ${fmt(stats.posts.total)}`,
      html,
    }),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    console.error("weekly-report resend error:", res.status, detail);
    return NextResponse.json({ ok: false }, { status: 502 });
  }
  return NextResponse.json({ ok: true, stats });
}
