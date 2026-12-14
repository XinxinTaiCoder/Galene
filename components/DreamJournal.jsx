"use client";
import React, { useState, useEffect, useCallback, useRef } from "react";
import { supabase } from "@/lib/supabase";
import { detectCrisis, filterAbuse } from "@/lib/safety";
import { Moon, Lock, Globe, Trash2, Flag, RefreshCw, Sparkles, Pencil } from "lucide-react";

// 梦境日志 — record dreams, turn them into an AI image (Cloudflare Workers AI
// free tier, via /api/dreams), keep them private or share publicly.

const BUCKET = "dream-images";
// Private images are served via signed URLs; when one expires (or fails to
// load) the card asks for a fresh one, so dreams stay viewable indefinitely.
const SIGN_TTL = 24 * 60 * 60;

const DREAM_CSS = `
@keyframes dreamDrift {
  0%   { transform: scale(1.06) translate(0, 0); }
  50%  { transform: scale(1.14) translate(-2%, -1.5%); }
  100% { transform: scale(1.06) translate(0, 0); }
}
@keyframes dreamGlow {
  0%, 100% { opacity: .25; }
  50%      { opacity: .55; }
}
@keyframes dreamShimmer {
  0%   { background-position: 0% 50%; }
  100% { background-position: 200% 50%; }
}
.dream-img { animation: dreamDrift 18s ease-in-out infinite; transition: opacity .6s ease; }
.dream-glow { animation: dreamGlow 6s ease-in-out infinite; }
.dream-weaving {
  background: linear-gradient(110deg, #E9E1F2, #F5D9C8, #DCE6F2, #E9E1F2);
  background-size: 200% 100%;
  animation: dreamShimmer 2.4s linear infinite;
}
@media (prefers-reduced-motion: reduce) {
  .dream-img, .dream-glow, .dream-weaving { animation: none; }
}`;

const tr = (lang, zh, en) => (lang === "zh" ? zh : en);

function timeLabel(dateStr, lang) {
  const d = new Date(dateStr);
  const diffMin = Math.floor((Date.now() - d) / 60000);
  if (diffMin < 1) return tr(lang, "刚刚", "just now");
  if (diffMin < 60) return tr(lang, `${diffMin} 分钟前`, `${diffMin}m ago`);
  const hrs = Math.floor(diffMin / 60);
  if (hrs < 24) return tr(lang, `${hrs} 小时前`, `${hrs}h ago`);
  return d.toLocaleDateString(lang === "zh" ? "zh-CN" : "en-US", { month: "short", day: "numeric" });
}

async function callDreams(action, dreamId, extra = {}) {
  const { data: { session } } = await supabase.auth.getSession();
  const res = await fetch("/api/dreams", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${session?.access_token || ""}`,
    },
    body: JSON.stringify({ action, dreamId, ...extra }),
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

function errorText(code, lang) {
  switch (code) {
    case "quota_user": return tr(lang, "今天的织梦次数用完了，明天再来吧 🌙", "You've used today's dream images — come back tomorrow 🌙");
    case "quota_global": return tr(lang, "今天大家的织梦额度用完了，明天早上 8 点恢复 🌙", "Today's shared dream quota is used up — it resets tomorrow 🌙");
    case "not_configured": return tr(lang, "画面生成暂未开放，梦已保存 🌙", "Image generation isn't available yet — your dream is saved 🌙");
    case "banned": return tr(lang, "你的账号暂时不能使用该功能", "Your account can't use this feature right now");
    default: return tr(lang, "画面没能织出来，请稍后再试", "Couldn't create the image, please try again later");
  }
}

function DreamImage({ url, weaving, lang, C, onBroken }) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [lastUrl, setLastUrl] = useState(url);
  if (url !== lastUrl) { setLastUrl(url); setLoaded(false); setFailed(false); }

  if (weaving) {
    return (
      <div className="dream-weaving" style={{ marginTop: 12, height: 240, borderRadius: 14,
        display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 8 }}>
        <Moon size={28} color={C.plumSoft} />
        <div style={{ fontSize: 13, color: C.plum }}>{tr(lang, "正在织梦…", "Weaving your dream…")}</div>
        <div style={{ fontSize: 11, color: C.plumSoft }}>{tr(lang, "大约需要 10–30 秒", "About 10–30 seconds")}</div>
      </div>
    );
  }
  if (!url) return null;
  return (
    <div className={loaded ? undefined : "dream-weaving"} style={{ marginTop: 12, borderRadius: 14, overflow: "hidden",
      position: "relative", aspectRatio: "1 / 1", background: "#E9E1F2" }}>
      {!loaded && (
        <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center",
          fontSize: 12, color: C.plumSoft }}>
          {failed ? tr(lang, "画面暂时加载不出来，稍后再看看", "Couldn't load the image, try again later")
            : tr(lang, "画面加载中…", "Loading image…")}
        </div>
      )}
      <img src={url} alt="" className="dream-img"
        onLoad={() => setLoaded(true)}
        onError={() => { setFailed(true); onBroken?.(); }}
        style={{ width: "100%", height: "100%", objectFit: "cover", display: "block", opacity: loaded ? 1 : 0 }} />
      {loaded && (
        <div className="dream-glow" style={{ position: "absolute", inset: 0, pointerEvents: "none",
          background: "radial-gradient(circle at 30% 20%, rgba(255,255,255,.55), transparent 55%)" }} />
      )}
    </div>
  );
}

function DreamCard({ dream, url, weaving, mine, lang, C, onToggleVisibility, onRegenerate, onGenerate,
  onDelete, onReport, reported, canGenerate, busy, onSaveEdit, onImageBroken }) {
  const author = dream.profiles || {};
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(dream.body);
  const startEdit = () => { setDraft(dream.body); setEditing(true); };
  const submitEdit = async (regenerate) => {
    const ok = await onSaveEdit(draft, regenerate);
    if (ok) setEditing(false);
  };
  const isPublic = dream.visibility === "public";
  const btn = {
    border: `1px solid ${C.line}`, background: C.card, color: C.plumSoft, borderRadius: 999,
    padding: "6px 12px", fontSize: 12, cursor: "pointer", display: "flex", alignItems: "center", gap: 5,
  };
  return (
    <div style={{ margin: "0 16px 14px", background: C.card, borderRadius: 18, padding: 16,
      border: `1px solid ${C.line}` }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
        {!mine && <span style={{ fontSize: 20 }}>{author.avatar || "🌙"}</span>}
        <div style={{ flex: 1, minWidth: 0 }}>
          {!mine && (
            <div style={{ fontSize: 13, color: C.plum, fontWeight: 500 }}>
              {author.nickname || tr(lang, "匿名", "anonymous")}
            </div>
          )}
          <div style={{ fontSize: 11, color: C.plumSoft }}>{timeLabel(dream.created_at, lang)}</div>
        </div>
        {mine && (
          <span style={{ fontSize: 11, padding: "3px 9px", borderRadius: 999,
            color: isPublic ? C.sage : C.plumSoft, background: isPublic ? "#EEF3EF" : C.cardWarm,
            display: "flex", alignItems: "center", gap: 4 }}>
            {isPublic ? <Globe size={11} /> : <Lock size={11} />}
            {isPublic ? tr(lang, "公开", "Public") : tr(lang, "仅自己可见", "Only me")}
          </span>
        )}
      </div>

      {editing ? (
        <div>
          <textarea value={draft} onChange={(e) => setDraft(e.target.value.slice(0, 2000))} rows={5} autoFocus
            style={{ width: "100%", boxSizing: "border-box", border: `1px solid ${C.line}`, outline: "none",
              resize: "vertical", background: C.cardWarm, borderRadius: 12, padding: 12, fontSize: 14.5,
              lineHeight: 1.6, color: C.plum, fontFamily: "inherit" }} />
          <div style={{ display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap", justifyContent: "flex-end" }}>
            <button disabled={busy} onClick={() => setEditing(false)} style={btn}>{tr(lang, "取消", "Cancel")}</button>
            <button disabled={busy || !draft.trim()} onClick={() => submitEdit(false)} style={btn}>
              {tr(lang, "保存", "Save")}
            </button>
            {canGenerate && (
              <button disabled={busy || !draft.trim()} onClick={() => submitEdit(true)}
                style={{ ...btn, border: "none", background: C.terracotta, color: "#fff" }}>
                <Sparkles size={13} /> {tr(lang, "保存并重新织梦", "Save & recreate image")}
              </button>
            )}
          </div>
        </div>
      ) : (
        <div style={{ fontSize: 14.5, color: C.plum, lineHeight: 1.7, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
          {dream.body}
        </div>
      )}

      <DreamImage url={url} weaving={weaving} lang={lang} C={C} onBroken={onImageBroken} />

      {!editing && <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap", alignItems: "center" }}>
        {mine ? (
          <>
            <button disabled={busy} onClick={onToggleVisibility} style={btn}>
              {isPublic ? <Lock size={13} /> : <Globe size={13} />}
              {isPublic ? tr(lang, "改为仅自己可见", "Make private") : tr(lang, "公开发布", "Share publicly")}
            </button>
            <button disabled={busy || weaving} onClick={startEdit} style={btn}>
              <Pencil size={13} /> {tr(lang, "编辑", "Edit")}
            </button>
            {!weaving && canGenerate && (
              dream.image_path ? (
                <button disabled={busy} onClick={onRegenerate} style={btn}>
                  <RefreshCw size={13} /> {tr(lang, "重新生成", "Regenerate")}
                </button>
              ) : (
                <button disabled={busy} onClick={onGenerate} style={btn}>
                  <Sparkles size={13} /> {tr(lang, "生成画面", "Create image")}
                </button>
              )
            )}
            <button disabled={busy} onClick={onDelete}
              aria-label={tr(lang, "删除梦境", "Delete dream")}
              style={{ ...btn, marginLeft: "auto", border: "none", padding: 4 }}>
              <Trash2 size={14} />
            </button>
          </>
        ) : !onReport ? null : reported ? (
          <span style={{ marginLeft: "auto", fontSize: 12, color: C.sage }}>
            {tr(lang, "已收到，我们会查看 🌿", "Received, we'll review 🌿")}
          </span>
        ) : (
          <button onClick={onReport} aria-label={tr(lang, "举报", "Report")}
            style={{ marginLeft: "auto", border: "none", background: "none", color: C.plumSoft,
              cursor: "pointer", display: "flex", alignItems: "center" }}>
            <Flag size={15} />
          </button>
        )}
      </div>}
    </div>
  );
}

export default function DreamJournal({ lang, userId, profile, C, onCrisisDetected, onAbuseDetected }) {
  const [view, setView] = useState("mine"); // "mine" | "public"
  const [mine, setMine] = useState([]);
  const [publicDreams, setPublicDreams] = useState([]);
  const [urls, setUrls] = useState({}); // image_path → signed url
  const [loading, setLoading] = useState(true);
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  const [weavingId, setWeavingId] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [quota, setQuota] = useState({ enabled: true, remaining: null, perDay: 2 });
  const [notice, setNotice] = useState(null);
  const [reportedIds, setReportedIds] = useState(new Set());

  const flash = (msg) => {
    setNotice(msg);
    setTimeout(() => setNotice((n) => (n === msg ? null : n)), 5000);
  };

  const signUrls = useCallback(async (rows) => {
    const paths = rows.map((d) => d.image_path).filter(Boolean);
    if (paths.length === 0) return;
    const { data } = await supabase.storage.from(BUCKET).createSignedUrls(paths, SIGN_TTL);
    const next = {};
    (data || []).forEach((s) => { if (s.signedUrl && s.path) next[s.path] = s.signedUrl; });
    setUrls((prev) => ({ ...prev, ...next }));
  }, []);

  useEffect(() => {
    if (!userId) return;
    const load = async () => {
      setLoading(true);
      try {
        const [{ data: blockData }, mineRes, pubRes] = await Promise.all([
          supabase.from("blocks").select("blocked_id").eq("blocker_id", userId),
          supabase.from("dreams").select("*").eq("author_id", userId)
            .order("created_at", { ascending: false }).limit(500),
          supabase.from("dreams").select("*, profiles!author_id(nickname, avatar, banned)")
            .eq("visibility", "public").eq("hidden", false)
            .order("created_at", { ascending: false }).limit(60),
        ]);
        if (mineRes.error) throw mineRes.error;
        if (pubRes.error) throw pubRes.error;
        const blocked = new Set((blockData || []).map((b) => b.blocked_id));
        const pub = (pubRes.data || []).filter((d) => !blocked.has(d.author_id) && !d.profiles?.banned);
        setMine(mineRes.data || []);
        setPublicDreams(pub);
        await signUrls([...(mineRes.data || []), ...pub]);
      } catch (err) {
        console.error("Dreams load error:", err?.message, err?.code);
      } finally {
        setLoading(false);
      }
    };
    load();
    callDreams("quota").then(({ ok, data }) => { if (ok) setQuota(data); }).catch(() => {});
  }, [userId, signUrls]);

  // A signed URL expired or failed: fetch a fresh one (at most once a minute per image).
  const resignedAt = useRef({});
  const resign = useCallback(async (path) => {
    if (!path || Date.now() - (resignedAt.current[path] || 0) < 60000) return;
    resignedAt.current[path] = Date.now();
    const { data } = await supabase.storage.from(BUCKET).createSignedUrl(path, SIGN_TTL);
    if (data?.signedUrl) setUrls((prev) => ({ ...prev, [path]: data.signedUrl }));
  }, []);

  const saveEdit = async (dream, newText, regenerate) => {
    const body = newText.trim();
    if (!body) return false;
    if (dream.visibility === "public" && filterAbuse(body)) { onAbuseDetected?.(); return false; }
    setBusyId(dream.id);
    try {
      const { ok, data } = await callDreams("edit", dream.id, { text: body });
      if (!ok) throw new Error(data?.error || "edit failed");
      const patch = (d) => (d.id === dream.id ? { ...d, body } : d);
      setMine((prev) => prev.map(patch));
      setPublicDreams((prev) => prev.map(patch));
      if (detectCrisis(body)) onCrisisDetected?.();
      if (regenerate) generate({ ...dream, body });
      else flash(tr(lang, "已保存修改 ✏️", "Changes saved ✏️"));
      return true;
    } catch (err) {
      console.error("Dream edit error:", err?.message);
      flash(tr(lang, "保存失败，请重试", "Couldn't save, please try again"));
      return false;
    } finally {
      setBusyId(null);
    }
  };

  const generate = async (dream) => {
    setWeavingId(dream.id);
    try {
      const { ok, data } = await callDreams("generate", dream.id);
      if (!ok) {
        flash(errorText(data.error, lang));
        if (data.error === "quota_user" || data.error === "quota_global") setQuota((q) => ({ ...q, remaining: 0 }));
        if (data.error === "not_configured") setQuota((q) => ({ ...q, enabled: false }));
        return;
      }
      const patch = { image_path: data.image_path };
      setMine((prev) => prev.map((d) => (d.id === dream.id ? { ...d, ...patch } : d)));
      setPublicDreams((prev) => prev.map((d) => (d.id === dream.id ? { ...d, ...patch } : d)));
      if (data.url) setUrls((prev) => ({ ...prev, [data.image_path]: data.url }));
      setQuota((q) => ({ ...q, remaining: data.remaining }));
    } catch (err) {
      console.error("Dream generate error:", err?.message);
      flash(errorText(null, lang));
    } finally {
      setWeavingId(null);
    }
  };

  const save = async (withImage) => {
    const body = text.trim();
    if (!body || !userId || saving) return;
    if (profile?.banned) { flash(errorText("banned", lang)); return; }
    setSaving(true);
    try {
      const { data, error } = await supabase.from("dreams")
        .insert({ body, visibility: "private" }).select("*").single();
      if (error) throw error;
      setMine((prev) => [data, ...prev]);
      setText("");
      setView("mine");
      if (detectCrisis(body)) onCrisisDetected?.();
      if (withImage) generate(data);
    } catch (err) {
      console.error("Dream save error:", err?.message, err?.code);
      flash(tr(lang, "保存失败，请重试", "Couldn't save, please try again"));
    } finally {
      setSaving(false);
    }
  };

  const toggleVisibility = async (dream) => {
    const next = dream.visibility === "public" ? "private" : "public";
    if (next === "public" && filterAbuse(dream.body)) { onAbuseDetected?.(); return; }
    setBusyId(dream.id);
    try {
      const { error } = await supabase.from("dreams").update({ visibility: next }).eq("id", dream.id);
      if (error) throw error;
      const updated = { ...dream, visibility: next };
      setMine((prev) => prev.map((d) => (d.id === dream.id ? updated : d)));
      setPublicDreams((prev) => {
        const rest = prev.filter((d) => d.id !== dream.id);
        if (next !== "public") return rest;
        return [{ ...updated, profiles: { nickname: profile?.nickname, avatar: profile?.avatar } }, ...rest];
      });
      flash(next === "public"
        ? tr(lang, "已公开发布，大家可以在「大家的梦」看到 🌍", "Shared — everyone can see it in “Everyone's dreams” 🌍")
        : tr(lang, "已设为仅自己可见 🔒", "Now only visible to you 🔒"));
    } catch (err) {
      console.error("Dream visibility error:", err?.message);
      flash(tr(lang, "操作失败，请重试", "Something went wrong, please try again"));
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (dream) => {
    if (!window.confirm(tr(lang, "确定删除这个梦吗？删除后无法恢复。", "Delete this dream? This can't be undone."))) return;
    setBusyId(dream.id);
    try {
      const { ok } = await callDreams("delete", dream.id);
      if (!ok) throw new Error("delete failed");
      setMine((prev) => prev.filter((d) => d.id !== dream.id));
      setPublicDreams((prev) => prev.filter((d) => d.id !== dream.id));
    } catch (err) {
      console.error("Dream delete error:", err?.message);
      flash(tr(lang, "删除失败，请重试", "Couldn't delete, please try again"));
    } finally {
      setBusyId(null);
    }
  };

  const report = async (dream) => {
    try {
      await supabase.from("reports").insert({
        target_type: "dream", target_id: dream.id, reporter_id: userId, reason: null, status: "open",
      });
      setReportedIds((prev) => new Set([...prev, dream.id]));
    } catch (err) {
      console.error("Dream report error:", err?.message);
    }
  };

  const canGenerate = quota.enabled && quota.remaining !== 0;
  const list = view === "mine" ? mine : publicDreams;
  const seg = (on) => ({
    flex: 1, padding: "8px 0", borderRadius: 999, border: "none", cursor: "pointer", fontSize: 13,
    fontWeight: on ? 600 : 400, background: on ? C.plum : "transparent", color: on ? "#fff" : C.plumSoft,
  });

  return (
    <div style={{ paddingBottom: "calc(90px + env(safe-area-inset-bottom, 0px))" }}>
      <style>{DREAM_CSS}</style>
      <div style={{ padding: "18px 16px 14px" }}>
        <div style={{ fontFamily: "'Noto Serif SC',serif", fontSize: 24, fontWeight: 700, color: C.plum }}>
          {tr(lang, "梦境日志", "Dream Journal")}
        </div>
        <div style={{ color: C.plumSoft, fontSize: 12.5, marginTop: 2 }}>
          {tr(lang, "记下昨夜的梦，让它变成一幅画", "Write down last night's dream and watch it become a picture")}
        </div>
      </div>

      {/* Compose */}
      <div style={{ margin: "0 16px 14px", background: C.card, borderRadius: 18, padding: 14,
        border: `1px solid ${C.line}` }}>
        <textarea value={text} onChange={(e) => setText(e.target.value.slice(0, 2000))} rows={4}
          placeholder={tr(lang,
            "昨晚梦见了什么？\n不想打字的话，点键盘上的 🎤 直接说出来",
            "What did you dream about?\nTap 🎤 on your keyboard to speak instead of typing")}
          style={{ width: "100%", boxSizing: "border-box", border: "none", outline: "none", resize: "vertical",
            background: C.cardWarm, borderRadius: 12, padding: 12, fontSize: 14.5, lineHeight: 1.6,
            color: C.plum, fontFamily: "inherit" }} />
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
          <div style={{ fontSize: 11.5, color: C.plumSoft, flex: 1, minWidth: 140 }}>
            {!quota.enabled
              ? tr(lang, "画面生成即将开放", "Image generation coming soon")
              : quota.remaining === null
                ? " "
                : tr(lang, `今天还可以织梦 ${quota.remaining} 次`, `${quota.remaining} dream image(s) left today`)}
            <br />{tr(lang, "保存后默认仅自己可见", "Saved as private by default")}
          </div>
          <button onClick={() => save(false)} disabled={!text.trim() || saving}
            style={{ border: `1px solid ${C.line}`, background: C.card, color: C.plumSoft, borderRadius: 999,
              padding: "9px 14px", fontSize: 13, cursor: "pointer", opacity: !text.trim() ? 0.5 : 1 }}>
            {tr(lang, "只保存文字", "Save text only")}
          </button>
          {canGenerate && (
            <button onClick={() => save(true)} disabled={!text.trim() || saving || !!weavingId}
              style={{ border: "none", background: C.terracotta, color: "#fff", borderRadius: 999,
                padding: "9px 16px", fontSize: 13, fontWeight: 500, cursor: "pointer",
                display: "flex", alignItems: "center", gap: 5,
                opacity: !text.trim() || weavingId ? 0.5 : 1 }}>
              <Sparkles size={14} /> {tr(lang, "保存并织梦", "Save & create image")}
            </button>
          )}
        </div>
      </div>

      {notice && (
        <div style={{ margin: "0 16px 12px", padding: "11px 14px", borderRadius: 12, background: C.cardWarm,
          border: `1px solid ${C.line}`, fontSize: 12.5, color: C.plum, textAlign: "center" }}>
          {notice}
        </div>
      )}

      {/* Mine / everyone */}
      <div style={{ margin: "0 16px 14px", display: "flex", background: C.cardWarm, borderRadius: 999, padding: 4 }}>
        <button style={seg(view === "mine")} onClick={() => setView("mine")}>{tr(lang, "我的梦", "My dreams")}</button>
        <button style={seg(view === "public")} onClick={() => setView("public")}>{tr(lang, "大家的梦", "Everyone's dreams")}</button>
      </div>

      {loading ? (
        <div style={{ padding: "40px 16px", textAlign: "center", color: C.plumSoft, fontSize: 13 }}>
          {tr(lang, "载入中…", "Loading…")}
        </div>
      ) : list.length === 0 ? (
        <div style={{ padding: "40px 16px", textAlign: "center", color: C.plumSoft, fontSize: 13 }}>
          {view === "mine"
            ? tr(lang, "还没有记录梦境，从昨晚的梦开始吧 🌙", "No dreams yet — start with last night's 🌙")
            : tr(lang, "还没有人公开梦境 🌙", "No public dreams yet 🌙")}
        </div>
      ) : (
        list.map((d) => {
          const isMine = d.author_id === userId;
          return (
            <DreamCard key={d.id} dream={d} url={d.image_path ? urls[d.image_path] : null}
              weaving={weavingId === d.id} mine={view === "mine" && isMine} lang={lang} C={C}
              canGenerate={canGenerate && !weavingId} busy={busyId === d.id || weavingId === d.id}
              onToggleVisibility={() => toggleVisibility(d)}
              onGenerate={() => generate(d)} onRegenerate={() => generate(d)}
              onDelete={() => remove(d)}
              onSaveEdit={(text, regen) => saveEdit(d, text, regen)}
              onImageBroken={() => resign(d.image_path)}
              onReport={isMine ? undefined : () => report(d)}
              reported={reportedIds.has(d.id)} />
          );
        })
      )}
    </div>
  );
}
