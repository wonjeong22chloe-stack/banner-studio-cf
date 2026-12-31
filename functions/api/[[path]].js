// 배너 템플릿 스튜디오 · 팀 서버 (Cloudflare Pages Functions)
// 연결(바인딩)이 2개 필요해요:
//   DB    → D1 데이터베이스 (목록·작업 내용·팀 현황 기록)
//   FILES → KV 네임스페이스 (이미지 파일)
// 환경 변수 TEAM_PASSWORD 를 정하면 라이브러리·팀 작업함을 바꿀 때 그 비밀번호가 필요해요.
//
//   GET    /api/library              라이브러리 목록          GET /api/library/:id   이미지
//   POST   /api/library?name=&kind=  이미지 올리기 (본문 = 이미지)   DELETE /api/library/:id   PATCH /api/library/:id {brand, fav, folder}  PATCH /api/library/_folders {folders}
//   GET    /api/works                팀 작업함 목록           GET /api/works/:id  (?thumb=1 미리보기)
//   POST   /api/works                새 작업 저장            PUT /api/works/:id 덮어쓰기   DELETE /api/works/:id
//   GET|PUT /api/wimg/:hash, /api/limg/:hash   작업에 쓰인 이미지 (같은 이미지는 한 번만 저장)
//   GET    /api/live                 팀 현황 (작업 세션 + 최근 저장한 소재)
//   GET    /api/live?gallery=1       소재 갤러리 (저장한 소재 전체 + 하트·메모)
//   GET    /api/live/:id             세션 작업 상태   ?thumb=1 미리보기  ?full=1 큰 이미지  ?ev=1 저장한 소재의 작업 상태
//   DELETE /api/live/:key            소재 삭제 (key = 소재 id, 버전 전부 · 팀 비밀번호 필요)
//   POST   /api/live                 작업 상태 보내기   ?ping=1 작업 중 신호   ?event=1 소재 저장 기록   ?fav=1 하트·메모·숨기기
//   PUT    /api/live/:eid/full       저장한 소재의 큰 이미지 올리기     PUT /api/live/:eid/svg  올린 SVG 원본 (?svg=1 로 받기)
//   (소재 갤러리에서 기존 소재를 올릴 때도 ?event=1 에 type:"upload", made(제작일) 로 기록해요)
//   GET    /api/fonts                팀 폰트 목록   GET /api/fonts/:id 파일   POST /api/fonts?family=&weight=&style=&name= (본문 = 폰트 파일)   DELETE /api/fonts/:id
//   기획안 보드 ─ GET /api/plans 목록 · POST /api/plans 새 기획안({from} 이면 복제) · GET|PATCH|DELETE /api/plans/:id
//               GET /api/plans/:id/thumb · /full 시안 이미지 · GET|PUT /api/plans/:id/banner 편집기 상태(자동 동기화)
//               PUT /api/plans/:id/image 완성 이미지만 시안으로 (백업 가져오기)
//               POST /api/plans/:id/status {status,by,note} · POST /api/plans/:id/comments {by,text} 또는 {resolve,done}
//               POST /api/plans/:id/share {action: publish|revoke, renew, days} 광고주 공유 링크 · 공유본(버전) 발행
//   광고주 공유 (로그인 없이) ─ GET /api/share/:token · GET /api/share/:token/img?h= · POST /api/share/:token/feedback · POST /api/share/:token/comment
//   GET|PUT /api/options 소재명 드롭다운 목록 (브랜드 · 채널 · 매체 — 추가·삭제는 MAP팀만)
//   POST /api/notify/test 두레이 알림 테스트 (MAP팀만 · 주소는 돌려주지 않고 결과만)
//   GET /api/me 지금 로그인한 소속(map·design·client) · GET /api/client/plans 네오팜에게 공유된 기획안 목록
//   GET    /api/meta/data · POST /api/meta/refresh · GET /api/meta/img/:adId   Meta 성과 (아래 meta() 참고)

const KEEP_DAYS = 30;
const MAX_IMG = 5 * 1024 * 1024;
const MAX_FULL = 2 * 1024 * 1024;
const MAX_BODY = 1500 * 1024;

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
const bin = (data, type, cache) => new Response(data, { headers: { "content-type": type || "image/png", "cache-control": cache || "public, max-age=31536000, immutable" } });
const notFound = () => new Response("not found", { status: 404 });
const clip = (v, n) => String(v || "").slice(0, n);
const okId = (v) => /^[a-z0-9-]{6,64}$/i.test(v || "");
const okHash = (v) => /^[a-f0-9]{64}$/.test(v || "");
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const imgType = (req) => { const t = (req.headers.get("content-type") || "").split(";")[0].trim(); return /^image\/(png|jpeg|webp)$/.test(t) ? t : ""; };
function jpegBytes(d) {
  if (typeof d !== "string" || !d.startsWith("data:image/jpeg;base64,")) return null;
  const s = atob(d.slice(23)), out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/* ---------- 팀 폰트: 피그마에서 쓴 글꼴 파일을 올려 두면 편집기가 같은 이름으로 불러 써요 ---------- */
const MAX_FONT = 24 * 1024 * 1024;
async function fonts(req, env, id, password) {
  const db = env.DB;
  if (req.method === "GET" && !id) return json({ ok: true, needsPassword: Boolean(password), items: await listMeta(db, "font") });
  if (req.method === "GET") return okId(id) ? file(env, "font/" + id) : notFound();
  if (password && req.headers.get("x-team-password") !== password) return json({ code: "bad_password" }, 401);
  if (req.method === "POST" && !id) {
    const url = new URL(req.url), data = await req.arrayBuffer();
    if (!data.byteLength) return json({ code: "empty" }, 400);
    if (data.byteLength > MAX_FONT) return json({ code: "too_large" }, 413);
    const family = clip(url.searchParams.get("family"), 80).trim();
    if (!family) return json({ code: "bad_request" }, 400);
    const fmt = /^(woff2|woff|ttf|otf)$/.test(url.searchParams.get("fmt") || "") ? url.searchParams.get("fmt") : "otf";
    const type = { woff2: "font/woff2", woff: "font/woff", ttf: "font/ttf", otf: "font/otf" }[fmt];
    const nid = newId(), now = Date.now();
    const item = { family, alias: clip(url.searchParams.get("alias"), 300), weight: Math.max(100, Math.min(950, parseInt(url.searchParams.get("weight")) || 400)),
      style: url.searchParams.get("style") === "italic" ? "italic" : "normal", name: clip(url.searchParams.get("name"), 80), fmt, size: data.byteLength, t: now };
    await env.FILES.put("font/" + nid, data, { metadata: { type } });
    await put(db, "font", nid, now, item);
    return json({ ok: true, item: { id: nid, ...item } });
  }
  if (req.method === "DELETE" && okId(id)) { await env.FILES.delete("font/" + id); await del(db, "font", id); return json({ ok: true }); }
  return json({ code: "bad_request" }, 400);
}

/* ---------- storage ---------- */
let ready = false;
async function init(db) {
  if (ready) return;
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS items (ns TEXT NOT NULL, id TEXT NOT NULL, t INTEGER NOT NULL DEFAULT 0, meta TEXT, body TEXT, bin BLOB, PRIMARY KEY (ns, id))"),
    db.prepare("CREATE INDEX IF NOT EXISTS items_ns_t ON items (ns, t)"),
  ]);
  ready = true;
}
const parse = (s) => { try { return JSON.parse(s || "{}"); } catch { return {}; } };
async function metaOf(db, ns, id) { const r = await db.prepare("SELECT meta FROM items WHERE ns=? AND id=?").bind(ns, id).first(); return r ? parse(r.meta) : null; }
async function listMeta(db, ns, since = 0, limit = 5000) {
  const { results } = await db.prepare("SELECT id, meta FROM items WHERE ns=? AND t>? ORDER BY t DESC LIMIT ?").bind(ns, since, limit).all();
  return results.map((r) => ({ id: r.id, ...parse(r.meta) }));
}
function put(db, ns, id, t, meta, body = null, blob = null) {
  return db.prepare("INSERT INTO items (ns,id,t,meta,body,bin) VALUES (?,?,?,?,?,?) ON CONFLICT(ns,id) DO UPDATE SET t=excluded.t, meta=excluded.meta, body=COALESCE(excluded.body, items.body), bin=COALESCE(excluded.bin, items.bin)")
    .bind(ns, id, t, JSON.stringify(meta), body, blob).run();
}
const del = (db, ns, id) => db.prepare("DELETE FROM items WHERE ns=? AND id=?").bind(ns, id).run();
async function file(env, key, cache) {
  const e = await env.FILES.getWithMetadata(key, { type: "arrayBuffer" });
  if (!e || !e.value) return notFound();
  return bin(e.value, e.metadata && e.metadata.type, cache);
}
// content-addressed images: stored once, shared by works, live view and the gallery
async function putHashed(env, req, hash) {
  if (!okHash(hash)) return json({ code: "bad_request" }, 400);
  const type = imgType(req); if (!type) return json({ code: "bad_type" }, 415);
  if (!(await metaOf(env.DB, "img", hash))) {
    const data = await req.arrayBuffer();
    if (!data.byteLength) return json({ code: "empty" }, 400);
    if (data.byteLength > MAX_IMG) return json({ code: "too_large" }, 413);
    await env.FILES.put("img/" + hash, data, { metadata: { type } });
    await put(env.DB, "img", hash, Date.now(), { type, size: data.byteLength });
  }
  return json({ ok: true });
}

/* ---------- 라이브러리 ---------- */
async function library(req, env, id, password) {
  const db = env.DB;
  if (req.method === "GET" && !id) {
    const items = await listMeta(db, "lib");
    const fm = await metaOf(db, "libcfg", "folders");
    return json({ ok: true, needsPassword: Boolean(password), items, folders: (fm && Array.isArray(fm.list)) ? fm.list : [] });
  }
  if (req.method === "GET") {
    const url = new URL(req.url);
    if (!url.searchParams.has("dl")) return file(env, "lib/" + id);
    // ?dl=1 : 이름을 붙여 바로 내려받기 (디자인팀 소스 받기)
    const e = await env.FILES.getWithMetadata("lib/" + id, { type: "arrayBuffer" });
    if (!e || !e.value) return notFound();
    const m = await metaOf(db, "lib", id) || {}, type = (e.metadata && e.metadata.type) || m.type || "image/png";
    const ext = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "image/svg+xml": "svg" }[type] || "png";
    const name = String(m.name || "image").replace(/[\\/:*?"<>|]+/g, " ").trim() + "." + ext;
    return new Response(e.value, { headers: { "content-type": type, "content-disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(name), "cache-control": "private, max-age=600" } });
  }
  if (password && req.headers.get("x-team-password") !== password) return json({ code: "bad_password" }, 401);
  if (req.method === "POST" && !id) {
    const url = new URL(req.url), type = imgType(req);
    if (!type) return json({ code: "bad_type" }, 415);
    const data = await req.arrayBuffer();
    if (!data.byteLength) return json({ code: "empty" }, 400);
    if (data.byteLength > MAX_IMG) return json({ code: "too_large" }, 413);
    const nid = newId(), now = Date.now();
    const item = {
      name: clip(url.searchParams.get("name") || "이미지", 60),
      kind: ["logo", "bg"].includes(url.searchParams.get("kind")) ? url.searchParams.get("kind") : "product",
      mono: url.searchParams.get("mono") === "1",
      light: url.searchParams.get("light") === "1",
      added: now, type,
    };
    { const f = clip(url.searchParams.get("folder") || "", 40).trim(); if (f) item.folder = f; }
    await env.FILES.put("lib/" + nid, data, { metadata: { type } });
    await put(db, "lib", nid, now, item);
    return json({ ok: true, item: { id: nid, ...item } });
  }
  // 브랜드 고치기 · 즐겨찾기 (팀 모두에게 같이 보여요)
  // 폴더 목록 (빈 폴더도 팀 모두에게 보이게)
  if (req.method === "PATCH" && id === "_folders") {
    let body; try { body = await req.json(); } catch { return json({ code: "bad_request" }, 400); }
    const list = [...new Set((Array.isArray(body.folders) ? body.folders : []).map(f => clip(String(f || ""), 40).trim()).filter(Boolean))].slice(0, 200);
    await put(db, "libcfg", "folders", Date.now(), { list });
    return json({ ok: true, folders: list });
  }
  if (req.method === "PATCH" && id) {
    const m = await metaOf(db, "lib", id);
    if (!m) return json({ code: "not_found" }, 404);
    let body; try { body = await req.json(); } catch { return json({ code: "bad_request" }, 400); }
    if ("brand" in body) {
      if (body.brand === null || body.brand === "") delete m.brand;
      else if (["아토팜", "리얼베리어", "더마비", "기타"].includes(body.brand)) m.brand = body.brand;
      else return json({ code: "bad_request" }, 400);
    }
    if ("fav" in body) { if (body.fav) m.fav = true; else delete m.fav; }
    if ("folder" in body) { const f = clip(String(body.folder || ""), 40).trim(); if (f) m.folder = f; else delete m.folder; }
    await put(db, "lib", id, Number(m.added) || Date.now(), m);
    return json({ ok: true, item: { id, ...m } });
  }
  if (req.method === "DELETE" && id) {
    await del(db, "lib", id); await env.FILES.delete("lib/" + id);
    return json({ ok: true });
  }
  return json({ code: "bad_request" }, 400);
}

/* ---------- 팀 작업함 ---------- */
async function works(req, env, id, password) {
  const db = env.DB, url = new URL(req.url);
  if (req.method === "GET" && !id) return json({ ok: true, needsPassword: Boolean(password), items: await listMeta(db, "work") });
  if (req.method === "GET") {
    if (url.searchParams.get("thumb")) {
      const r = await db.prepare("SELECT bin FROM items WHERE ns='work' AND id=?").bind(id).first();
      return r && r.bin ? bin(new Uint8Array(r.bin), "image/jpeg", "no-cache") : file(env, "wt/" + id, "no-cache");
    }
    const r = await db.prepare("SELECT body FROM items WHERE ns='work' AND id=?").bind(id).first();
    return r ? new Response(r.body, { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } }) : json({ code: "not_found" }, 404);
  }
  if (password && req.headers.get("x-team-password") !== password) return json({ code: "bad_password" }, 401);
  if ((req.method === "POST" && !id) || (req.method === "PUT" && id)) {
    const text = await req.text();
    if (text.length > MAX_BODY + 400 * 1024) return json({ code: "too_large" }, 413);
    let body; try { body = JSON.parse(text); } catch { return json({ code: "bad_request" }, 400); }
    if (!body || body.format !== "banner-studio-team-work" || typeof body.state !== "string") return json({ code: "bad_request" }, 400);
    const wid = id || newId(), now = Date.now();
    const meta = { name: clip(body.name || "이름 없는 작업", 60), author: clip(body.author, 30), size: clip(body.size, 12), updated: now };
    const thumb = jpegBytes(body.thumb); delete body.thumb;
    const out = JSON.stringify(body);
    if (out.length > MAX_BODY) return json({ code: "too_large" }, 413);
    // the thumbnail lives next to the work in D1 (auto-save rewrites it often; KV allows few writes a day)
    await put(db, "work", wid, now, meta, out, thumb && thumb.length < 400 * 1024 ? thumb : null);
    return json({ ok: true, item: { id: wid, ...meta } });
  }
  if (req.method === "DELETE" && id) {
    await del(db, "work", id); await env.FILES.delete("wt/" + id);
    return json({ ok: true });
  }
  return json({ code: "bad_request" }, 400);
}

/* ---------- 팀 현황 · 소재 갤러리 ---------- */
async function live(req, env, id, sub, password) {
  const db = env.DB, url = new URL(req.url), q = (k) => url.searchParams.get(k);

  if (req.method === "GET" && !id) {
    if (q("gallery")) {
      const [events, marks] = await Promise.all([listMeta(db, "ev"), listMeta(db, "mark")]);
      return json({ ok: true, now: Date.now(), events, marks: Object.fromEntries(marks.map((m) => [m.id, m])) });
    }
    const since = Date.now() - KEEP_DAYS * 864e5;
    const [sessions, pings, events] = await Promise.all([listMeta(db, "sess", since), listMeta(db, "ping", since), listMeta(db, "ev", since, 300)]);
    const ping = Object.fromEntries(pings.map((p) => [p.id, p.updated]));
    sessions.forEach((s) => { s.seen = Math.max(s.updated || 0, ping[s.id] || 0); });
    sessions.sort((a, b) => b.seen - a.seen);
    return json({ ok: true, now: Date.now(), sessions, events });
  }

  if (req.method === "GET") {
    const isEv = id.startsWith("e-");
    if (q("full")) { const r = await file(env, "ef/" + id, "public, max-age=86400"); return r.status === 404 ? file(env, "et/" + id) : r; }
    if (q("svg")) return file(env, "esvg/" + id, "public, max-age=86400");
    if (q("thumb")) {
      if (isEv) return file(env, "et/" + id);
      const r = await db.prepare("SELECT bin FROM items WHERE ns='sess' AND id=?").bind(id).first();
      return r && r.bin ? bin(new Uint8Array(r.bin), "image/jpeg", "no-cache") : notFound();
    }
    if (q("ev")) {
      const r = await db.prepare("SELECT meta, body FROM items WHERE ns='ev' AND id=?").bind(id).first();
      if (!r || !r.body) return json({ code: "not_found" }, 404);
      return json({ ok: true, meta: parse(r.meta), ...parse(r.body) });
    }
    const r = await db.prepare("SELECT meta, body FROM items WHERE ns='sess' AND id=?").bind(id).first();
    if (!r) return json({ code: "not_found" }, 404);
    return json({ ok: true, meta: parse(r.meta), ...parse(r.body) });
  }

  // 갤러리에서 소재 삭제: 같은 소재의 저장 기록(버전) 전부와 이미지, 하트·메모까지 지워요
  if (req.method === "DELETE" && id) {
    if (password && req.headers.get("x-team-password") !== password) return json({ code: "bad_password" }, 401);
    if (!okId(id)) return json({ code: "bad_request" }, 400);
    const { results } = await db.prepare("SELECT id FROM items WHERE ns='ev' AND (id=? OR json_extract(meta,'$.cid')=?)").bind(id, id).all();
    await db.batch([
      db.prepare("DELETE FROM items WHERE ns='ev' AND (id=? OR json_extract(meta,'$.cid')=?)").bind(id, id),
      db.prepare("DELETE FROM items WHERE ns='mark' AND id=?").bind(id),
    ]);
    await Promise.all(results.flatMap((r) => ["et/", "ef/", "esvg/"].map((p) => env.FILES.delete(p + r.id).catch(() => {}))));
    return json({ ok: true, deleted: results.length });
  }

  // 갤러리에 올린 피그마 SVG 원본 (편집기에서 레이어로 다시 나눌 때 써요)
  if (req.method === "PUT" && id && sub === "svg") {
    const m = await metaOf(db, "ev", id);
    if (!m) return json({ code: "not_found" }, 404);
    // 이미 SVG가 있어도 새로 올린 것으로 바꿔요
    const data = await req.arrayBuffer();
    if (!data.byteLength || data.byteLength > 20 * 1024 * 1024) return json({ code: "too_large" }, 413);
    await env.FILES.put("esvg/" + id, data, { metadata: { type: "image/svg+xml" } });
    await db.prepare("UPDATE items SET meta=? WHERE ns='ev' AND id=?").bind(JSON.stringify({ ...m, svg: true }), id).run();
    return json({ ok: true });
  }

  // 저장한 소재의 큰 이미지 (기록을 만든 직후 한 번만)
  if (req.method === "PUT" && id && sub === "full") {
    const m = await metaOf(db, "ev", id);
    if (!m) return json({ code: "not_found" }, 404);
    if (m.full) return json({ ok: true });
    if (imgType(req) !== "image/jpeg") return json({ code: "bad_type" }, 415);
    const data = await req.arrayBuffer();
    if (!data.byteLength || data.byteLength > MAX_FULL) return json({ code: "too_large" }, 413);
    await env.FILES.put("ef/" + id, data, { metadata: { type: "image/jpeg" } });
    await db.prepare("UPDATE items SET meta=? WHERE ns='ev' AND id=?").bind(JSON.stringify({ ...m, full: true }), id).run();
    return json({ ok: true });
  }

  if (req.method !== "POST" || id) return json({ code: "bad_request" }, 400);
  const text = await req.text();
  if (text.length > MAX_BODY) return json({ code: "too_large" }, 413);
  let b; try { b = JSON.parse(text); } catch { return json({ code: "bad_request" }, 400); }
  const now = Date.now();

  if (q("fav")) {
    if (!b || !okId(b.key)) return json({ code: "bad_request" }, 400);
    const prev = (await metaOf(db, "mark", b.key)) || {};
    const next = { ...prev, time: now, by: clip(b.name, 30) || prev.by || "" };
    if ("fav" in b) { next.fav = !!b.fav; if (b.fav) next.favBy = next.by; }
    if ("memo" in b) next.memo = clip(b.memo, 300);
    if ("hidden" in b) next.hidden = !!b.hidden;
    // 성과 대시보드에서 손으로 연결한 Meta 광고 (광고 ID 목록)
    const okAd = (x) => /^\d{1,30}$/.test(String(x));
    if (Array.isArray(b.addAds)) next.ads = [...new Set([...(next.ads || []), ...b.addAds.filter(okAd).map(String)])].slice(-300);
    if (Array.isArray(b.removeAds)) { const rm = new Set(b.removeAds.map(String)); next.ads = (next.ads || []).filter((x) => !rm.has(x)); if (!next.ads.length) delete next.ads; }
    await put(db, "mark", b.key, now, next);
    return json({ ok: true, mark: next });
  }

  if (!b || !okId(b.sid)) return json({ code: "bad_request" }, 400);
  const name = clip(b.name, 30) || "이름 없음";

  if (q("ping")) {
    await put(db, "ping", b.sid, now, { updated: now, name });
    return json({ ok: true });
  }

  const pm = (await metaOf(db, "sess", b.sid)) || null;

  if (q("event")) {
    const eid = "e-" + now.toString(36) + Math.random().toString(36).slice(2, 6);
    const ev = {
      sid: b.sid, name, type: clip(b.type, 8), tid: clip(b.tid, 16), size: clip(b.size, 12), headline: clip(b.headline, 40),
      title: clip(b.title, 40), cid: okId(b.cid) ? b.cid : "", tname: clip(b.tname, 24), time: now,
    };
    // 갤러리에 직접 올린 기존 소재: 제작일을 그대로 써요
    if (ev.type === "upload") { const made = Number(b.made); if (made > 1420070400000 && made <= now) ev.time = made; }
    const thumb = jpegBytes(b.thumb);
    if (thumb && thumb.length < 300 * 1024) await env.FILES.put("et/" + eid, thumb, { metadata: { type: "image/jpeg" } });
    const body = typeof b.state === "string" ? JSON.stringify({ state: b.state, imgs: b.imgs || null }) : null;
    await put(db, "ev", eid, ev.time, ev, body);
    if (pm) await db.prepare("UPDATE items SET meta=? WHERE ns='sess' AND id=?").bind(JSON.stringify({ ...pm, exports: (pm.exports || 0) + 1, updated: now, name }), b.sid).run();
    return json({ ok: true, id: eid });
  }

  if (typeof b.state !== "string") return json({ code: "bad_request" }, 400);
  const p = pm || {};
  const meta = {
    name, started: p.started || now, updated: now, edits: (p.edits || 0) + 1, exports: p.exports || 0,
    tid: clip(b.tid, 16), size: clip(b.size, 12), headline: clip(b.headline, 40),
  };
  const thumb = jpegBytes(b.thumb);
  await put(db, "sess", b.sid, now, meta, JSON.stringify({ state: b.state, imgs: b.imgs || null }), thumb && thumb.length < 200 * 1024 ? thumb : null);
  return json({ ok: true });
}

/* ---------- Meta 성과 (대시보드 Worker를 서비스 바인딩 META 로 불러와요) ---------- */
//   GET /api/meta/data      전체 성과 데이터     POST /api/meta/refresh   Meta에서 다시 받기
//   GET /api/meta/img/:adId 광고 썸네일    GET /api/meta/full/:adId 광고 원본 이미지 (편집기에서 배경으로 열 때)
// 필요한 설정: Bindings → Service binding  META = meta-creative-dashboard,  Secret  META_KEY = 대시보드의 STUDIO_KEY 와 같은 값
async function meta(req, env, id, sub) {
  if (!env.META || !env.META_KEY) return json({ code: "meta_not_connected", message: "성과 대시보드가 아직 연결되지 않았어요" }, 503);
  let path;
  if (id === "data" && req.method === "GET") path = "/api/data";
  else if (id === "refresh" && req.method === "POST") path = "/api/refresh";
  else if (id === "img" && req.method === "GET" && /^\d{1,30}$/.test(sub || "")) path = "/img/" + sub;
  else if (id === "full" && req.method === "GET" && /^\d{1,30}$/.test(sub || "")) path = "/full/" + sub;
  else return json({ code: "not_found" }, 404);
  const res = await env.META.fetch(new Request("https://meta-dashboard.internal" + path, { method: req.method, headers: { "x-studio-key": env.META_KEY } }));
  if (res.status === 401) return json({ code: "meta_key_mismatch", message: "성과 대시보드 연결 키가 맞지 않아요" }, 502);
  const h = new Headers();
  ["content-type", "cache-control"].forEach((k) => { const v = res.headers.get(k); if (v) h.set(k, v); });
  return new Response(res.body, { status: res.status, headers: h });
}


/* ---------- 기획안 보드 ---------- */
// 상태: 작성중 → 광고주 기획 확인(수정 요청) → 디자인 제작 → 소재 완성(피그마 링크) → 광고주 최종 확인(수정 요청) → 종료
// (review·revise·approved 는 예전 이름이라 그대로 받아요)
const PLAN_STATUS = ["draft", "client", "client_revise", "design", "design_done", "final", "final_revise", "done", "review", "revise", "approved"];
const PLAN_TEXT = { title: 60, brand: 20, channel: 30, period: 40, size: 80, direction: 3000, sources: 3000, tdTitle: 64, tdBody: 3000, memo: 1000, source: 200, figma: 500, ym: 4, ch: 30, promo: 60, media: 30 };
const MAX_PLAN_IMG = 900 * 1024;
function jpegOk(d, max) { const b = jpegBytes(d); return b && b.length > 3 && b.length <= max && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? b : null; }
function planFields(b) {
  const out = {};
  for (const [k, n] of Object.entries(PLAN_TEXT)) if (b && k in b) out[k] = clip(b[k], n);
  if (b && Array.isArray(b.refs)) out.refs = b.refs.filter((r) => r && okHash(r.hash)).slice(0, 8).map((r) => ({ hash: r.hash, note: clip(r.note, 40) }));
  if (b && b.bsl && typeof b.bsl === "object") out.bsl = bslClean(b.bsl);
  return out;
}
// 브랜드검색 구성 (PC·MO 각각 메인이미지 1개 + 썸네일 3개). 이미지는 해시만, 글자는 길이 제한
const BS_DEV = ["pc", "mo"];
function bslClean(x) {
  const o = { dev: BS_DEV.includes(x.dev) ? x.dev : "pc" };
  for (const d of BS_DEV) {
    const s = x[d]; if (!s || typeof s !== "object") continue;
    const m = (s.main && typeof s.main === "object") ? s.main : {};
    o[d] = { main: { hash: okHash(m.hash) ? m.hash : "", sub: clip(m.sub, 30), title: clip(m.title, 40), d1: clip(m.d1, 50), d2: clip(m.d2, 50), bottom: clip(m.bottom, 30), note: clip(m.note, 300) },
      th: [0, 1, 2].map((i) => { const t = (Array.isArray(s.th) && s.th[i] && typeof s.th[i] === "object") ? s.th[i] : {}; return { hash: okHash(t.hash) ? t.hash : "", text: clip(t.text, 20), note: clip(t.note, 300) }; }) };
  }
  return o;
}
const bslHashes = (b) => { const out = []; if (!b) return out; for (const d of BS_DEV) { const s = b[d]; if (!s) continue; if (s.main && s.main.hash) out.push(s.main.hash); (s.th || []).forEach((t) => t && t.hash && out.push(t.hash)); } return out; };
const planMeta = (f, m) => ({ ...m, title: f.title || "이름 없는 기획안", brand: f.brand || "", channel: f.channel || "", period: f.period || "", size: f.size || "", source: f.source || "", figma: f.figma ? 1 : 0, ym: f.ym || "", ch: f.ch || "", promo: f.promo || "", media: f.media || "" });
const cmtRange = (pid) => [pid + ".", pid + "/"];
const PLAN_LABEL = { draft: "작성중", client: "광고주 기획 확인 중", client_revise: "광고주 수정 요청", design: "디자인 제작 중", design_done: "소재 완성", final: "광고주 최종 확인 중", final_revise: "광고주 소재 수정 요청", done: "종료", review: "광고주 기획 확인 중", revise: "광고주 수정 요청", approved: "종료" };
const PLAN_COLOR = { client_revise: "orange", final_revise: "orange", done: "green", design: "purple", design_done: "purple" };
// 메일에 바로 붙여넣을 소재 완성 안내 문구 (제목의 '2701_' 같은 앞 번호와 ' · 시안1' 은 빼요)
const mailName = (t) => String(t || "").replace(/\s*·\s*시안\s*\d+\s*$/, "").replace(/^\d{4}[_\s-]+/, "").replace(/_/g, " ").replace(/\s+/g, " ").trim();
// 두레이 메신저 알림 (수신 웹훅 주소는 코드에 쓰지 않고 환경 변수 DOORAY_HOOK_URL 에서 읽어요)
async function notifyDooray(env, origin, id, meta, fields, from, to, by, note, extra, addRev) {
  const hook = String(env.DOORAY_HOOK_URL || "");
  if (!/^https:\/\/[a-z0-9.-]+\.dooray\.com\/services\/\S+$/i.test(hook)) return;
  const lines = [`변경한 사람: ${by || "이름 없음"}`];
  const info = [fields.brand, fields.channel, fields.period].filter(Boolean).join(" · ");
  if (info) lines.push(`정보: ${info}`);
  if (note) lines.push(`메모: ${note}`);
  if (fields.figma && /^https?:\/\//.test(fields.figma)) lines.push(`피그마: ${fields.figma}`);
  if (extra) lines.push(extra);
  const same = from === to;
  const head = addRev ? `[➕ ${to === "final_revise" ? "소재" : "기획안"} 수정 요청 추가] ${fields.title || meta.title || "기획안"}` : same ? `[💬 광고주 댓글] ${fields.title || meta.title || "기획안"}` : `[${PLAN_LABEL[to] || to}] ${fields.title || meta.title || "기획안"}`;
  const figma = fields.figma && /^https?:\/\/\S+$/.test(fields.figma) ? fields.figma : "";
  const mail = to === "design_done" && figma
    ? `\n\n📧 메일 문구 (복사해서 쓰세요)\n${mailName(fields.title || meta.title)} 소재 제작 완료되어 공유드립니다.\n[링크](${figma}) 확인 부탁드리며, 수정 필요한 부분은 말씀 부탁드립니다.`
    : "";
  const body = {
    botName: "기획안 보드",
    text: head + mail,
    attachments: [{ title: same ? `지금 단계: ${PLAN_LABEL[to] || to}` : `${PLAN_LABEL[from] || "작성중"} → ${PLAN_LABEL[to] || to}`, titleLink: `${origin}/plans.html?id=${encodeURIComponent(id)}`, text: lines.join("\n"), color: PLAN_COLOR[to] || "blue" }],
  };
  try { await fetch(hook, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000) }); } catch (e) { /* 알림 실패는 상태 변경에 영향을 주지 않아요 */ }
}


const cleanPins = (arr) => Array.isArray(arr) ? arr.slice(0, 20).map((p) => ({ x: Math.min(1, Math.max(0, Number(p && p.x))), y: Math.min(1, Math.max(0, Number(p && p.y))), t: clip(p && p.t, 300) })).filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y)) : [];
// 단계 바꾸기 (팀 화면·광고주 공유 링크 공통): 기록을 남기고 두레이로 알려요
async function applyStatus(ctx, id, meta, body, to, by, note, pins, snap, quiet) {
  const { db, env, origin, waitUntil } = ctx, now = Date.now();
  const entry = { status: to, by, time: now, note: clip(note, 1000) };
  if (pins && pins.length) entry.pins = pins;
  if (okHash(snap)) entry.snap = snap;
  body.history = [...(body.history || []), entry].slice(-300);
  const next = { ...meta, status: to, statusBy: by, statusAt: now, updated: now };
  await put(db, "plan", id, now, next, JSON.stringify(body));
  // 같은 수정 요청 단계에서 내용을 더 적은 경우(수정 요청 추가)도 알려요
  const addRev = to === meta.status && /revise$/.test(STAGE(to)) && (String(note || "").trim() || (pins && pins.some((p) => p.t)));
  if (!quiet && (to !== meta.status || addRev)) {
    const pinText = (pins || []).filter((p) => p.t).map((p, i) => `📍${i + 1} ${p.t}`).join("\n");
    const sh = shareActive(body.share) ? `광고주 링크: ${origin}/share.html?t=${body.share.token}` : "";
    const job = notifyDooray(env, origin, id, meta, body.fields || {}, meta.status, to, by, [clip(note, 300), pinText].filter(Boolean).join("\n"), ["client", "final"].includes(to) ? sh : "", !!addRev);
    if (waitUntil) waitUntil(job); else await job;
  }
  return next;
}

/* ---------- 광고주 공유 링크 ---------- */
const SHARE_DAYS = 30;
const hexOf = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const shareActive = (sh) => !!(sh && sh.token && !sh.revoked && sh.exp > Date.now());
const STAGE = (st) => ({ review: "client", revise: "client_revise", approved: "done" })[st] || st;
async function storeJpeg(env, bytes) {
  const h = hexOf(await crypto.subtle.digest("SHA-256", bytes));
  if (!(await metaOf(env.DB, "img", h))) { await env.FILES.put("img/" + h, bytes, { metadata: { type: "image/jpeg" } }); await put(env.DB, "img", h, Date.now(), { type: "image/jpeg", size: bytes.byteLength }); }
  return h;
}
// 공유본(버전) 발행: 지금 시안 이미지와 광고주에게 보일 칸을 그대로 얼려 두고, 광고주는 이것만 봐요
async function publishShare(ctx, id, meta, body, b) {
  const { db, env, origin } = ctx, now = Date.now();
  const r = await db.prepare("SELECT bin FROM items WHERE ns='pban' AND id=?").bind(id).first();
  const snap = r && r.bin ? await storeJpeg(env, new Uint8Array(r.bin)) : "";
  const f = body.fields || {};
  const versions = body.versions || [];
  const v = { v: (versions.length ? versions[versions.length - 1].v : 0) + 1, at: now, by: clip(b.by, 30), snap, stage: STAGE(meta.status),
    fields: { title: f.title || meta.title || "", brand: f.brand || "", channel: f.channel || "", period: f.period || "", size: f.size || "", direction: f.direction || "", tdTitle: f.tdTitle || "", tdBody: f.tdBody || "", figma: f.figma || "", ...(f.bsl ? { bsl: f.bsl } : {}) } };
  body.versions = [...versions, v].slice(-30);
  const days = Math.min(90, Math.max(1, Number(b.days) || SHARE_DAYS));
  if (!shareActive(body.share) || b.renew) {
    if (body.share && body.share.token) await del(db, "share", body.share.token);
    const tok = hexOf(crypto.getRandomValues(new Uint8Array(32)));
    body.share = { token: tok, created: now, by: clip(b.by, 30), exp: now + days * 864e5, revoked: false };
  } else body.share.exp = Math.max(body.share.exp, now + days * 864e5);
  await put(db, "share", body.share.token, now, { pid: id, exp: body.share.exp });
  await put(db, "plan", id, now, { ...meta, shared: true, shareV: v.v, updated: now }, JSON.stringify(body));
  return shareInfo(origin, body);
}
function shareInfo(origin, body) {
  const sh = body.share || null, vs = body.versions || [], last = vs[vs.length - 1];
  return { active: shareActive(sh), url: sh && sh.token ? `${origin}/share.html?t=${sh.token}` : "", exp: sh ? sh.exp : 0, revoked: !!(sh && sh.revoked),
    version: last ? { v: last.v, at: last.at, by: last.by } : null, versions: vs.map((x) => ({ v: x.v, at: x.at, by: x.by })) };
}
// 광고주 화면에서 쓰는 API (로그인 없이 · 토큰으로만)
async function share(req, env, token, sub, waitUntil) {
  const db = env.DB, url = new URL(req.url), now = Date.now();
  if (!/^[a-f0-9]{64}$/.test(token || "")) return json({ code: "not_found" }, 404);
  const sm = await metaOf(db, "share", token);
  if (!sm || !okId(sm.pid)) return json({ code: "not_found" }, 404);
  if (sm.exp < now) return json({ code: "expired" }, 410);
  const row = await db.prepare("SELECT meta, body FROM items WHERE ns='plan' AND id=?").bind(sm.pid).first();
  if (!row) return json({ code: "not_found" }, 404);
  const meta = parse(row.meta), body = parse(row.body);
  if (!body.share || body.share.token !== token || body.share.revoked) return json({ code: "not_found" }, 404);
  const vs = body.versions || [], last = vs[vs.length - 1];
  if (!last) return json({ code: "not_found" }, 404);
  const stage = STAGE(meta.status), waiting = stage === "client" || stage === "final";
  const extHist = (body.history || []).filter((h) => ["client_revise", "final_revise", "design", "done"].includes(STAGE(h.status)) || h.ext);
  const allowed = new Set([...vs.map((x) => x.snap), ...extHist.map((h) => h.snap), ...vs.flatMap((x) => bslHashes(x.fields && x.fields.bsl))].filter(Boolean));
  const readJson = async (max) => { const t = await req.text(); if (t.length > max) throw { status: 413 }; try { return JSON.parse(t) || {}; } catch { throw { status: 400 }; } };
  const ctx = { db, env, origin: url.origin, waitUntil };
  try {
    if (req.method === "GET" && sub === "img") {
      const h = url.searchParams.get("h") || "";
      if (!okHash(h) || !allowed.has(h)) return notFound();
      return file(env, "img/" + h, "private, max-age=86400");
    }
    if (req.method === "GET" && !sub) {
      const [a, z] = cmtRange(sm.pid);
      const { results } = await db.prepare("SELECT id, meta FROM items WHERE ns='pcm' AND id>? AND id<? ORDER BY t ASC LIMIT 500").bind(a, z).all();
      const cm = results.map((r) => parse(r.meta)).filter((c) => c.ext || c.toClient).map((c) => ({ by: c.by, text: c.text, time: c.time, ext: !!c.ext }));
      const people = optList(((await metaOf(db, "opt", "plan")) || {}).clients, []).slice(0, 20);
      return json({ ok: true, now, stage, waiting, people, adding: stage === "client_revise" || stage === "final_revise", exp: sm.exp,
        versions: vs.map((x) => ({ v: x.v, at: x.at, snap: x.snap, stage: x.stage, fields: x.fields })),
        history: extHist.map((h) => ({ status: STAGE(h.status), by: h.by, time: h.time, note: h.note, pins: h.pins || [], snap: h.snap || "", ext: !!h.ext })),
        comments: cm });
    }
    if (req.method === "POST" && sub === "feedback") {
      const b = await readJson(32 * 1024);
      const name = clip(String(b.name || "").trim(), 30);
      if (!name) return json({ code: "name_required" }, 400);
      const adding = stage === "client_revise" || stage === "final_revise";
      if (!["approve", "revise"].includes(b.decision)) return json({ code: "bad_request" }, 400);
      if (!waiting && !(adding && b.decision === "revise")) return json({ code: "not_waiting" }, 409);
      const pins = b.decision === "revise" ? cleanPins(b.pins) : [];
      const note = clip(b.note, 1000);
      if (b.decision === "revise" && !note.trim() && !pins.some((p) => p.t)) return json({ code: "note_required" }, 400);
      const to = adding ? stage : stage === "client" ? (b.decision === "approve" ? "design" : "client_revise") : (b.decision === "approve" ? "done" : "final_revise");
      const label = b.decision === "approve" ? (stage === "client" ? "광고주 기획안 컨펌" : "광고주 최종 컨펌") : "";
      const by = `${name} (광고주)`;
      await applyStatus(ctx, sm.pid, meta, body, to, by, [label, note].filter(Boolean).join("\n"), pins, pins.length ? last.snap : "", false);
      body.history[body.history.length - 1].ext = true;
      await db.prepare("UPDATE items SET body=? WHERE ns='plan' AND id=?").bind(JSON.stringify(body), sm.pid).run();
      return json({ ok: true, stage: STAGE(to) });
    }
    if (req.method === "POST" && sub === "comment") {
      const b = await readJson(8 * 1024);
      const name = clip(String(b.name || "").trim(), 30), text = clip(String(b.text || ""), 1000).trim();
      if (!name || !text) return json({ code: "bad_request" }, 400);
      if ((meta.extComments || 0) >= 200) return json({ code: "too_many" }, 429);
      const cid = sm.pid + "." + now.toString(36) + Math.random().toString(36).slice(2, 6);
      const cmt = { by: `${name} (광고주)`, text, time: now, done: false, ext: true };
      await put(db, "pcm", cid, now, cmt);
      await db.prepare("UPDATE items SET meta=? WHERE ns='plan' AND id=?").bind(JSON.stringify({ ...meta, comments: (meta.comments || 0) + 1, extComments: (meta.extComments || 0) + 1, updated: now }), sm.pid).run();
      const job = notifyDooray(env, url.origin, sm.pid, meta, body.fields || {}, meta.status, meta.status, cmt.by, `💬 광고주 댓글: ${text.slice(0, 300)}`);
      if (waitUntil) waitUntil(job); else await job;
      return json({ ok: true });
    }
    return json({ code: "bad_request" }, 400);
  } catch (e) {
    if (e && e.status) return json({ code: e.status === 413 ? "too_large" : "bad_request" }, e.status);
    throw e;
  }
}

/* ---------- 소재명 드롭다운 목록 (년도월_브랜드_채널_프로모션명_매체) ---------- */
const OPT_DEFAULT = { brands: ["아토팜", "더마비", "리얼베리어", "제로이드"], channels: ["자사몰", "무신사", "11번가", "스마트스토어", "카카오", "브랜드검색", "올리브영", "쿠팡"], media: ["메타", "GFA", "비즈보드"] };
const optList = (a, d) => { const out = []; (Array.isArray(a) ? a : d).forEach((x) => { const v = String(x || "").replace(/[_\n\r\t]/g, " ").trim().slice(0, 20); if (v && !out.includes(v)) out.push(v); }); return out.slice(0, 60); };
async function options(req, env, role) {
  const db = env.DB, now = Date.now();
  const cur = (await metaOf(db, "opt", "plan")) || {};
  // clients: 광고주 담당자 이름 (공개 저장소에 이름이 남지 않게 코드가 아니라 DB에만 저장해요)
  const val = { brands: optList(cur.brands, OPT_DEFAULT.brands), channels: optList(cur.channels, OPT_DEFAULT.channels), media: optList(cur.media, OPT_DEFAULT.media), clients: optList(cur.clients, []).slice(0, 20) };
  if (req.method === "GET") return json({ ok: true, ...val });
  if (req.method !== "PUT" || role !== "map") return json({ code: "forbidden" }, 403);
  const t = await req.text(); if (t.length > 16 * 1024) return json({ code: "too_large" }, 413);
  let b; try { b = JSON.parse(t) || {}; } catch { return json({ code: "bad_request" }, 400); }
  const next = { brands: optList(b.brands, val.brands), channels: optList(b.channels, val.channels), media: optList(b.media, val.media), clients: optList(b.clients, val.clients).slice(0, 20) };
  if (!next.brands.length || !next.channels.length || !next.media.length) return json({ code: "bad_request" }, 400);
  await put(db, "opt", "plan", now, { ...next, updated: now });
  return json({ ok: true, ...next });
}

// 네오팜 화면: 공유 중인 기획안만 (토큰·최신 공유본 이미지) 보여줘요
async function clientPlans(req, env) {
  const db = env.DB, url = new URL(req.url), now = Date.now();
  const { results } = await db.prepare("SELECT id, meta, body FROM items WHERE ns='plan' AND json_extract(meta,'$.shared')=1 ORDER BY t DESC LIMIT 300").all();
  const items = [];
  for (const r of results) {
    const meta = parse(r.meta), body = parse(r.body), sh = body.share, vs = body.versions || [], last = vs[vs.length - 1];
    if (!shareActive(sh) || !last) continue;
    const stage = STAGE(meta.status);
    items.push({ title: last.fields.title || meta.title, brand: last.fields.brand || "", channel: last.fields.channel || "", period: last.fields.period || "",
      stage, waiting: stage === "client" || stage === "final", v: last.v, at: last.at, snap: last.snap, url: `${url.origin}/share.html?t=${sh.token}`, token: sh.token, updated: meta.statusAt || meta.updated || 0 });
  }
  return json({ ok: true, now, items });
}

async function plans(req, env, id, sub, password, waitUntil, role) {
  const db = env.DB, url = new URL(req.url), now = Date.now();
  const readJson = async (max) => { const t = await req.text(); if (t.length > max) throw { status: 413 }; try { return JSON.parse(t) || {}; } catch { throw { status: 400 }; } };
  try {
    if (!id) {
      if (req.method === "GET") return json({ ok: true, items: await listMeta(db, "plan") });
      if (role !== "map") return json({ code: "forbidden" }, 403);
      if (req.method !== "POST") return json({ code: "bad_request" }, 400);
      const b = await readJson(64 * 1024), pid = "p-" + newId(), by = clip(b.by, 30);
      let fields = planFields(b), banner = null, thumb = null;
      if (b.from) {
        if (!okId(b.from)) return json({ code: "bad_request" }, 400);
        const src = await db.prepare("SELECT body, bin FROM items WHERE ns='plan' AND id=?").bind(b.from).first();
        if (!src) return json({ code: "not_found" }, 404);
        const sf = parse(src.body).fields || {};
        fields = { ...sf, ...fields, title: clip(b.title || (sf.title || "") + " 복사", PLAN_TEXT.title) };
        thumb = src.bin ? new Uint8Array(src.bin) : null;
        banner = await db.prepare("SELECT body, bin FROM items WHERE ns='pban' AND id=?").bind(b.from).first();
      }
      const meta = planMeta(fields, { status: "draft", author: by, created: now, updated: now, statusAt: now, statusBy: by, banner: !!banner, cid: "" });
      const body = { fields, history: [{ status: "draft", by, time: now, note: b.from ? "기존 기획안에서 복제" : "새 기획안" }] };
      await put(db, "plan", pid, now, meta, JSON.stringify(body), thumb);
      if (banner) await put(db, "pban", pid, now, { updated: now }, banner.body, banner.bin ? new Uint8Array(banner.bin) : null);
      return json({ ok: true, item: { id: pid, ...meta } });
    }

    if (!okId(id)) return json({ code: "bad_request" }, 400);
    const row = await db.prepare("SELECT meta, body FROM items WHERE ns='plan' AND id=?").bind(id).first();
    if (!row) return json({ code: "not_found" }, 404);
    const meta = parse(row.meta), body = parse(row.body);
    body.fields = body.fields || {}; body.history = body.history || [];
    // 디자인팀: 피그마 소재 링크 등록·댓글·'소재 완성' 단계만 바꿀 수 있어요 (미들웨어에서 한 번, 여기서 칸별로 한 번 더 확인)
    if (role === "design" && req.method !== "GET") {
      const okDesign = (req.method === "POST" && sub === "comments") || (req.method === "PATCH" && !sub) || (req.method === "POST" && sub === "status");
      if (!okDesign) return json({ code: "forbidden" }, 403);
      if (req.method === "PATCH" || sub === "status") {
        const peek = await req.clone().json().catch(() => ({}));
        if (req.method === "PATCH" && Object.keys((peek && peek.fields) || {}).some((k) => k !== "figma")) return json({ code: "forbidden" }, 403);
        if (sub === "status" && (peek.status !== "design_done" || !["design", "final_revise"].includes(STAGE(meta.status)))) return json({ code: "forbidden" }, 403);
      }
    }

    if (req.method === "GET" && !sub) {
      const [a, z] = cmtRange(id);
      const { results } = await db.prepare("SELECT id, meta FROM items WHERE ns='pcm' AND id>? AND id<? ORDER BY t ASC LIMIT 500").bind(a, z).all();
      return json({ ok: true, item: { id, ...meta }, fields: body.fields, editor: body.editor || null, share: shareInfo(url.origin, body), history: body.history.slice(-300), comments: results.map((r) => ({ id: r.id, ...parse(r.meta) })) });
    }
    if (req.method === "GET" && sub === "thumb") {
      const r = await db.prepare("SELECT bin FROM items WHERE ns='plan' AND id=?").bind(id).first();
      return r && r.bin ? bin(new Uint8Array(r.bin), "image/jpeg", "no-cache") : notFound();
    }
    if (req.method === "GET" && sub === "full") {
      const r = await db.prepare("SELECT bin FROM items WHERE ns='pban' AND id=?").bind(id).first();
      return r && r.bin ? bin(new Uint8Array(r.bin), "image/jpeg", "no-cache") : notFound();
    }
    if (req.method === "GET" && sub === "banner") {
      const r = await db.prepare("SELECT body FROM items WHERE ns='pban' AND id=?").bind(id).first();
      if (!r || !r.body) return json({ code: "not_found" }, 404);
      return json({ ok: true, cid: meta.cid || "", ...parse(r.body) });
    }

    // 편집기 자동 동기화: 시안 상태 + 큰 이미지 + 미리보기
    if (req.method === "PUT" && sub === "banner") {
      const b = await readJson(MAX_BODY + 2 * MAX_PLAN_IMG);
      if (typeof b.state !== "string" || b.state.length > MAX_BODY) return json({ code: "bad_request" }, 400);
      const full = jpegOk(b.full, MAX_PLAN_IMG), thumb = jpegOk(b.thumb, 200 * 1024);
      if (!full) return json({ code: "bad_type" }, 415);
      const imgs = b.imgs && typeof b.imgs === "object" ? b.imgs : null;
      await put(db, "pban", id, now, { updated: now, by: clip(b.by, 30) }, JSON.stringify({ state: b.state, imgs }), full);
      // 작업화면의 소재 텍스트 · 사용한 소스 · 레퍼런스도 기획안에 함께 남겨요
      const srcs = Array.isArray(b.srcs) ? b.srcs.slice(0, 30).map((x) => ({ kind: clip(x && x.kind, 10), name: clip(x && x.name, 80), url: /^https:\/\/[^\s"<>]+$/.test(String(x && x.url || "")) ? clip(x.url, 300) : "" })).filter((x) => x.name) : [];
      const ref = b.ref && okHash(b.ref.hash) ? { hash: b.ref.hash, name: clip(b.ref.name, 60), note: clip(b.ref.note, 80) } : null;
      body.editor = { copy: clip(b.copy, 3000), srcs, ref, at: now };
      // 기획 템플릿에 적혀 온 T&D: 기획안의 T&D가 비어 있을 때만 채워요
      if (b.td && typeof b.td === "object" && !String(body.fields.tdTitle || "").trim() && !String(body.fields.tdBody || "").trim()) {
        if (b.td.title) body.fields.tdTitle = clip(b.td.title, PLAN_TEXT.tdTitle);
        if (b.td.body) body.fields.tdBody = clip(b.td.body, PLAN_TEXT.tdBody);
      }
      if (!String(body.fields.sources || "").trim() && srcs.length)
        body.fields.sources = srcs.map((x) => `• ${x.kind ? x.kind + ": " : ""}${x.name}${x.url ? " " + x.url : ""}`).join("\n");
      const next = { ...meta, banner: true, imageOnly: false, bannerAt: now, bannerBy: clip(b.by, 30), cid: okId(b.cid) ? b.cid : meta.cid || "", updated: now };
      await put(db, "plan", id, now, next, JSON.stringify(body), thumb);
      return json({ ok: true, bannerAt: now });
    }

    // 백업 가져오기: 편집기 상태 없이 완성 이미지만 시안으로 저장해요 (편집기에서 열면 배경 이미지로 열려요)
    if (req.method === "PUT" && sub === "image") {
      const b = await readJson(2 * MAX_PLAN_IMG + 300 * 1024);
      const full = jpegOk(b.full, MAX_PLAN_IMG), thumb = jpegOk(b.thumb, 200 * 1024);
      if (!full) return json({ code: "bad_type" }, 415);
      await put(db, "pban", id, now, { updated: now, by: clip(b.by, 30) }, JSON.stringify({ state: null, image: true }), full);
      const next = { ...meta, banner: true, imageOnly: true, bannerAt: now, bannerBy: clip(b.by, 30), updated: now };
      await put(db, "plan", id, now, next, null, thumb);
      return json({ ok: true, bannerAt: now });
    }

    if (req.method === "PATCH" && !sub) {
      const b = await readJson(64 * 1024), f = planFields(b.fields || {});
      if (!Object.keys(f).length) return json({ code: "bad_request" }, 400);
      body.fields = { ...body.fields, ...f };
      const next = planMeta(body.fields, { ...meta, updated: now, editedBy: clip(b.by, 30) });
      await put(db, "plan", id, now, next, JSON.stringify(body));
      return json({ ok: true, item: { id, ...next } });
    }

    if (req.method === "POST" && sub === "status") {
      const b = await readJson(32 * 1024);
      if (!PLAN_STATUS.includes(b.status)) return json({ code: "bad_request" }, 400);
      // 수정 요청: 시안 위에 찍은 위치(0~1 비율)와 그때의 시안 이미지(해시)를 함께 남겨요
      const next = await applyStatus({ db, env, origin: url.origin, waitUntil }, id, meta, body, b.status, clip(b.by, 30), b.note, cleanPins(b.pins), b.snap, !!b.quiet);
      return json({ ok: true, item: { id, ...next }, history: body.history });
    }

    // 광고주 공유 링크 만들기 · 공유본 발행 · 공유 중지
    if (req.method === "POST" && sub === "share") {
      const b = await readJson(4 * 1024), ctx = { db, env, origin: url.origin, waitUntil };
      if (b.action === "publish") return json({ ok: true, share: await publishShare(ctx, id, meta, body, b) });
      if (b.action === "revoke") {
        if (body.share && body.share.token) await del(db, "share", body.share.token);
        if (body.share) body.share.revoked = true;
        await put(db, "plan", id, now, { ...meta, shared: false, updated: now }, JSON.stringify(body));
        return json({ ok: true, share: shareInfo(url.origin, body) });
      }
      return json({ code: "bad_request" }, 400);
    }

    if (req.method === "POST" && sub === "comments") {
      const b = await readJson(8 * 1024);
      if (b.resolve) {
        const [a, z] = cmtRange(id);
        if (typeof b.resolve !== "string" || !(b.resolve > a && b.resolve < z) || !/^[a-z0-9.\-]{6,90}$/i.test(b.resolve)) return json({ code: "bad_request" }, 400);
        const cm = await metaOf(db, "pcm", b.resolve); if (!cm) return json({ code: "not_found" }, 404);
        const nm = { ...cm, done: !!b.done, doneBy: clip(b.by, 30), doneAt: now };
        await db.prepare("UPDATE items SET meta=? WHERE ns='pcm' AND id=?").bind(JSON.stringify(nm), b.resolve).run();
        return json({ ok: true, comment: { id: b.resolve, ...nm } });
      }
      const text = clip(b.text, 1000).trim();
      if (!text) return json({ code: "bad_request" }, 400);
      const cid = id + "." + now.toString(36) + Math.random().toString(36).slice(2, 6);
      const cm = { by: clip(b.by, 30) || "이름 없음", text, time: now, done: false };
      await put(db, "pcm", cid, now, cm);
      await db.prepare("UPDATE items SET meta=? WHERE ns='plan' AND id=?").bind(JSON.stringify({ ...meta, comments: (meta.comments || 0) + 1, updated: now }), id).run();
      return json({ ok: true, comment: { id: cid, ...cm } });
    }

    if (req.method === "DELETE" && !sub) {
      if (password && req.headers.get("x-team-password") !== password) return json({ code: "bad_password" }, 401);
      const [a, z] = cmtRange(id);
      await db.batch([
        db.prepare("DELETE FROM items WHERE ns='plan' AND id=?").bind(id),
        db.prepare("DELETE FROM items WHERE ns='pban' AND id=?").bind(id),
        db.prepare("DELETE FROM items WHERE ns='pcm' AND id>? AND id<?").bind(a, z),
        ...(body.share && body.share.token ? [db.prepare("DELETE FROM items WHERE ns='share' AND id=?").bind(body.share.token)] : []),
      ]);
      return json({ ok: true });
    }
    return json({ code: "bad_request" }, 400);
  } catch (e) {
    if (e && e.status) return json({ code: e.status === 413 ? "too_large" : "bad_request" }, e.status);
    throw e;
  }
}

export async function onRequest({ request, env, params, waitUntil, data }) {
  const role = (data && data.role) || "map";
  const [area0, id0, sub0] = (params.path || []).map((s) => decodeURIComponent(s));
  if (area0 === "meta" && role !== "map") return json({ code: "forbidden" }, 403);
  if (area0 === "meta") {
    try { return await meta(request, env, id0, sub0); }
    catch (e) { return json({ code: "meta_error", message: String(e && e.message || e) }, 502); }
  }
  if (!env.DB || !env.FILES) return json({ code: "not_configured", message: "DB(D1)와 FILES(KV) 연결이 필요해요" }, 503);
  await init(env.DB);
  const [area, id, sub] = (params.path || []).map((s) => decodeURIComponent(s));
  const password = env.TEAM_PASSWORD || "";
  try {
    if (area === "me") return json({ ok: true, role, label: { map: "MAP팀", design: "디자인팀", client: "네오팜" }[role] });
    if (area === "client" && id === "plans" && request.method === "GET") return await clientPlans(request, env);
    if (area === "share") return await share(request, env, id, sub, waitUntil);
    if (area === "options" && role !== "client") return await options(request, env, role);
    if (role !== "map" && area !== "plans" && area !== "limg" && !(area === "library" && request.method === "GET")) return json({ code: "forbidden" }, 403);
    if (role === "client") return json({ code: "forbidden" }, 403);
    if (role !== "map" && (area === "limg" || area === "library") && request.method !== "GET") return json({ code: "forbidden" }, 403);
    if (area === "notify" && id === "test" && request.method === "POST") {
      const hook = String(env.DOORAY_HOOK_URL || "");
      if (!hook) return json({ ok: false, configured: false, reason: "missing" });
      if (!/^https:\/\/[a-z0-9.-]+\.dooray\.com\/services\/\S+$/i.test(hook)) return json({ ok: false, configured: false, reason: "format" });
      let st = 0;
      try { const r = await fetch(hook, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ botName: "기획안 보드", text: "🔔 알림 테스트 — 이 메시지가 보이면 두레이 알림 설정이 정상이에요." }), signal: AbortSignal.timeout(5000) }); st = r.status; }
      catch (e) { return json({ ok: false, configured: true, reason: "network" }); }
      return json({ ok: st >= 200 && st < 300, configured: true, status: st, reason: st >= 200 && st < 300 ? "" : "rejected" });
    }
    if (area === "library") return await library(request, env, id, password);
    if (area === "fonts") return await fonts(request, env, id, password);
    if (area === "works") return await works(request, env, id, password);
    if (area === "live") return await live(request, env, id, sub, password);
    if (area === "plans") return await plans(request, env, id, sub, password, waitUntil, role);
    if (area === "wimg" || area === "limg") {
      if (request.method === "GET") return okHash(id) ? await file(env, "img/" + id) : json({ code: "bad_request" }, 400);
      if (request.method === "PUT") {
        if (area === "wimg" && password && request.headers.get("x-team-password") !== password) return json({ code: "bad_password" }, 401);
        return await putHashed(env, request, id);
      }
    }
    return json({ code: "not_found" }, 404);
  } catch (e) {
    return json({ code: "server_error", message: "잠시 뒤 다시 시도해 주세요" }, 500);
  }
}
