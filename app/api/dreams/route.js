import { createClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";

// Dream journal server actions (梦境日志), authenticated with the caller's own
// Supabase access token:
//   quota    → how many image generations the user has left today
//   generate → turn a dream's text into an image (Cloudflare Workers AI, free
//              tier) and attach it to the dream
//   edit     → change a dream's text (image is kept until regenerated)
//   delete   → delete a dream and its image
// Image fields and storage writes are server-only (see supabase/dreams.sql).

export const maxDuration = 120;

const BUCKET = "dream-images";
const PER_USER_DAILY = 2;
// Cloudflare's free tier is 10,000 neurons/day (resets 00:00 UTC). One
// generation ≈ 60 (FLUX schnell 1024², 4 steps) + ~40 (Llama prompt) neurons,
// so 90/day keeps us comfortably free.
const GLOBAL_DAILY = 90;

const TEXT_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const IMAGE_MODEL = "@cf/black-forest-labs/flux-1-schnell";

const SYSTEM_PROMPT = `You turn a person's dream journal entry (often in Chinese) into ONE English prompt for an image model.
Rules:
- Capture the dream's key scene, mood, colors and symbols.
- Style: dreamlike, surreal, soft painterly illustration, gentle light, ethereal atmosphere.
- Never depict nudity, sexual content, gore, graphic violence, self-harm or real public figures; express dark themes symbolically and gently (e.g. shadows, storms, empty rooms).
- No text, letters or watermarks in the image.
- Output ONLY the prompt, under 70 words, no quotes, no preamble.`;

function json(data, status = 200) {
  return NextResponse.json(data, { status });
}

function getAdminClient() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY,
    { auth: { autoRefreshToken: false, persistSession: false } }
  );
}

function startOfUtcDay() {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return d.toISOString();
}

async function usage(admin, userId) {
  const since = startOfUtcDay();
  const [mine, all] = await Promise.all([
    admin.from("dream_generations").select("id", { head: true, count: "exact" })
      .eq("user_id", userId).gte("created_at", since),
    admin.from("dream_generations").select("id", { head: true, count: "exact" })
      .gte("created_at", since),
  ]);
  if (mine.error) throw mine.error;
  if (all.error) throw all.error;
  return {
    remaining: Math.max(0, Math.min(PER_USER_DAILY - mine.count, GLOBAL_DAILY - all.count)),
    userLeft: PER_USER_DAILY - mine.count,
    globalLeft: GLOBAL_DAILY - all.count,
  };
}

async function runCloudflare(model, input) {
  const res = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}/ai/run/${model}`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.success === false) {
    const msg = data?.errors?.map((e) => `${e.code}: ${e.message}`).join("; ") || `HTTP ${res.status}`;
    const err = new Error(`Cloudflare ${model} failed: ${msg}`);
    // 429 / daily allocation exhausted → treat as global quota
    err.quota = res.status === 429 || /neuron|quota|allocation|limit/i.test(msg);
    throw err;
  }
  return data.result;
}

async function buildPrompt(dreamText) {
  const result = await runCloudflare(TEXT_MODEL, {
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: dreamText.slice(0, 1500) },
    ],
    max_tokens: 160,
    temperature: 0.7,
  });
  const prompt = String(result?.response || "").replace(/^["'\s]+|["'\s]+$/g, "").slice(0, 600);
  if (!prompt) throw new Error("Empty prompt from text model");
  return prompt;
}

async function generateImage(prompt) {
  const result = await runCloudflare(IMAGE_MODEL, {
    prompt: `${prompt}. No text, no letters, no captions, no watermark.`,
    steps: 4,
  });
  if (!result?.image) throw new Error("No image returned");
  return Buffer.from(result.image, "base64");
}

export async function POST(request) {
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) return json({ error: "not_configured" }, 503);

  const authHeader = request.headers.get("Authorization");
  if (!authHeader?.startsWith("Bearer ")) return json({ error: "unauthorized" }, 401);
  const admin = getAdminClient();
  const { data: { user }, error: authError } = await admin.auth.getUser(authHeader.slice(7));
  if (authError || !user) return json({ error: "unauthorized" }, 401);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "invalid_body" }, 400);
  }
  const { action, dreamId, text } = body || {};
  const aiConfigured = !!(process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_API_TOKEN);

  try {
    if (action === "quota") {
      if (!aiConfigured) return json({ enabled: false, remaining: 0, perDay: PER_USER_DAILY });
      const u = await usage(admin, user.id);
      return json({ enabled: true, remaining: u.remaining, perDay: PER_USER_DAILY });
    }

    if (typeof dreamId !== "string") return json({ error: "invalid_body" }, 400);
    const { data: dream, error: dreamErr } = await admin
      .from("dreams").select("id, author_id, body, image_path, hidden").eq("id", dreamId).maybeSingle();
    if (dreamErr) throw dreamErr;
    if (!dream || dream.author_id !== user.id) return json({ error: "not_found" }, 404);

    if (action === "delete") {
      if (dream.image_path) await admin.storage.from(BUCKET).remove([dream.image_path]);
      const { error } = await admin.from("dreams").delete().eq("id", dreamId);
      if (error) throw error;
      return json({ ok: true });
    }

    if (action === "edit") {
      const newBody = typeof text === "string" ? text.trim() : "";
      if (!newBody || newBody.length > 2000) return json({ error: "invalid_body" }, 400);
      if (dream.hidden) return json({ error: "not_found" }, 404);
      const { error } = await admin.from("dreams").update({ body: newBody }).eq("id", dreamId);
      if (error) throw error;
      return json({ ok: true, body: newBody });
    }

    if (action !== "generate") return json({ error: "invalid_action" }, 400);
    if (!aiConfigured) return json({ error: "not_configured" }, 503);
    if (dream.hidden) return json({ error: "not_found" }, 404);

    const { data: prof } = await admin.from("profiles").select("banned").eq("id", user.id).maybeSingle();
    if (prof?.banned) return json({ error: "banned" }, 403);

    const u = await usage(admin, user.id);
    if (u.userLeft <= 0) return json({ error: "quota_user", remaining: 0 }, 429);
    if (u.globalLeft <= 0) return json({ error: "quota_global", remaining: 0 }, 429);

    // Reserve the slot up front so parallel requests can't overspend.
    const { data: slot, error: slotErr } = await admin
      .from("dream_generations").insert({ user_id: user.id }).select("id").single();
    if (slotErr) throw slotErr;

    try {
      const prompt = await buildPrompt(dream.body);
      const image = await generateImage(prompt);
      const path = `${user.id}/${dream.id}-${Date.now()}.jpg`;
      const { error: upErr } = await admin.storage.from(BUCKET)
        .upload(path, image, { contentType: "image/jpeg", upsert: false });
      if (upErr) throw upErr;
      const { error: updErr } = await admin.from("dreams")
        .update({ image_path: path, image_prompt: prompt }).eq("id", dream.id);
      if (updErr) throw updErr;
      if (dream.image_path) await admin.storage.from(BUCKET).remove([dream.image_path]);

      const { data: signed } = await admin.storage.from(BUCKET).createSignedUrl(path, 24 * 60 * 60);
      return json({ ok: true, image_path: path, url: signed?.signedUrl || null, remaining: Math.max(0, u.remaining - 1) });
    } catch (err) {
      // Failed generations don't count against the user's quota.
      await admin.from("dream_generations").delete().eq("id", slot.id);
      console.error("dream generate error:", err?.message);
      if (err.quota) return json({ error: "quota_global", remaining: 0 }, 429);
      return json({ error: "generate_failed" }, 502);
    }
  } catch (err) {
    console.error("dreams route error:", err?.message, err?.code);
    return json({ error: "server_error" }, 500);
  }
}
