// 배너 템플릿 스튜디오 · 로그인과 권한 (Cloudflare Pages Functions 미들웨어)
// 사이트의 모든 페이지·이미지·API 앞에서 '누구로 들어왔는지'와 '그 사람이 열 수 있는 곳인지'를 서버에서 확인해요.
//
// 필요한 설정: Settings → Variables and secrets (모두 Secret)
//   SITE_PASSWORD    MAP팀 비밀번호 (필수 · 없으면 사이트를 열지 않고 멈춰요)
//   DESIGN_PASSWORD  디자인팀 비밀번호 (선택 · 없으면 디자인팀 로그인이 안 보여요)
//   CLIENT_PASSWORD  네오팜(광고주) 비밀번호 (선택 · 없으면 네오팜 로그인이 안 보여요)
//
//   /login   소속을 고르고 비밀번호 입력 (POST 로 확인)      /logout  로그아웃
//   /share.html · /api/share/* 는 광고주 공유 링크라 로그인 없이 열려요 (토큰이 맞아야 기획안 한 건만 보여요)
//
// 권한
//   map    (MAP팀)    모든 메뉴
//   design (디자인팀) 기획안 보드(보기 · 댓글 · 피그마 소재 링크 등록) · 가이드 · 라이브러리 원본 받기
//   client (네오팜)   광고주 화면(공유된 기획안 목록 · 컨펌 · 수정 요청)만

const COOKIE = "bs_auth";
const MAX_AGE = 30 * 24 * 60 * 60; // 30일 동안 로그인 유지
const enc = new TextEncoder();
const ROLES = {
  map: { label: "MAP팀", desc: "기획·제작 담당 · 모든 메뉴", env: "SITE_PASSWORD", home: "/" },
  design: { label: "디자인팀", desc: "기획안 확인 · 피그마 소재 링크 등록", env: "DESIGN_PASSWORD", home: "/plans.html" },
  client: { label: "네오팜", desc: "기획안 · 소재 확인과 컨펌", env: "CLIENT_PASSWORD", home: "/client.html" },
};

// 역할별로 열 수 있는 곳 (여기에 없는 곳은 서버가 막아요)
const ALLOW = {
  design: [
    /^\/plans\.html$/, /^\/guide\.html$/,
    /^\/api\/me$/, /^\/api\/options$/, /^\/api\/plans(\/[^/]+(\/(thumb|full|banner|comments|status))?)?$/,
    /^\/api\/limg\/[a-f0-9]{64}$/, /^\/api\/library\/[^/]+$/,
  ],
  client: [/^\/client\.html$/, /^\/api\/me$/, /^\/api\/client\/plans$/],
};
// 디자인팀이 바꿀 수 있는 요청 (나머지 쓰기 요청은 막아요 · 칸별 세부 확인은 서버 API에서 한 번 더 해요)
const DESIGN_WRITE = [/^\/api\/plans\/[^/]+$/, /^\/api\/plans\/[^/]+\/(comments|status)$/];

async function tokenFor(password, role) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(role ? "banner-studio-login-v2:" + role : "banner-studio-login-v1"));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// 길이와 내용을 끝까지 비교해서, 걸린 시간으로 비밀번호를 추측할 수 없게 해요
async function same(a, b) {
  const [x, y] = await Promise.all([a, b].map((s) => crypto.subtle.digest("SHA-256", enc.encode(String(s)))));
  const u = new Uint8Array(x), v = new Uint8Array(y);
  let d = 0;
  for (let i = 0; i < u.length; i++) d |= u[i] ^ v[i];
  return d === 0;
}

function cookieOf(req) {
  const m = (req.headers.get("cookie") || "").match(new RegExp("(?:^|;\\s*)" + COOKIE + "=((?:map|design|client)\\.)?([a-f0-9]{64})"));
  return m ? { role: m[1] ? m[1].slice(0, -1) : "", sig: m[2] } : null;
}

// 쿠키가 맞으면 역할을 돌려줘요 (예전 방식 쿠키는 MAP팀으로 그대로 인정해요)
async function roleOf(req, env) {
  const c = cookieOf(req);
  if (!c) return "";
  if (!c.role) return (await same(c.sig, await tokenFor(env.SITE_PASSWORD))) ? "map" : "";
  const pw = env[ROLES[c.role].env];
  return pw && (await same(c.sig, await tokenFor(pw, c.role))) ? c.role : "";
}

// 로그인 뒤 돌아갈 주소: 이 사이트 안의 경로만 허용해요
function safeNext(v) {
  return typeof v === "string" && /^\/(?!\/)[\w\-./?=&%]*$/.test(v) && !v.startsWith("/login") ? v : "";
}
function allowed(role, path, method) {
  if (role === "map") return true;
  if (!(ALLOW[role] || []).some((re) => re.test(path))) return false;
  if (role === "design" && !["GET", "HEAD"].includes(method)) return DESIGN_WRITE.some((re) => re.test(path)) && ["POST", "PATCH"].includes(method);
  if (role === "client" && !["GET", "HEAD"].includes(method)) return false;
  return true;
}

const SEC_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "same-origin",
};
const escAttr = (s) => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

function page(body, status = 200, extra = {}) {
  return new Response(
    `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>배너 스튜디오 · 로그인</title>
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f3f5f8;font-family:'Malgun Gothic','Apple SD Gothic Neo',sans-serif;color:#1d2433}
form,.box{background:#fff;padding:30px 26px;border-radius:14px;box-shadow:0 6px 24px rgba(0,0,0,.08);width:min(380px,90vw)}
h1{font-size:20px;margin:0 0 6px}p{margin:0 0 16px;color:#5b6475;font-size:14px;line-height:1.5}
.roles{display:flex;flex-direction:column;gap:8px;margin-bottom:14px;border:0;padding:0}
.roles legend{font-size:13px;color:#5b6475;margin-bottom:6px;padding:0}
.roles label{display:flex;gap:10px;align-items:center;border:1px solid #d6dbe4;border-radius:10px;padding:10px 12px;cursor:pointer}
.roles label:has(input:checked){border-color:#1f4e79;background:#eef4fb;box-shadow:0 0 0 1px #1f4e79 inset}
.roles b{display:block;font-size:14.5px}.roles small{display:block;color:#6b7385;font-size:12px}
input[type=password]{width:100%;box-sizing:border-box;padding:12px;border:1px solid #cfd5df;border-radius:8px;font-size:15px}
button{margin-top:12px;width:100%;padding:12px;border:0;border-radius:8px;background:#1f4e79;color:#fff;font-size:15px;font-weight:700;cursor:pointer}
.err{color:#c0392b;font-size:13px;margin:10px 0 0}
a{color:#1f4e79}
</style></head><body>${body}</body></html>`,
    { status, headers: { ...SEC_HEADERS, ...extra } }
  );
}

function loginForm(env, next, failed, pick, note) {
  const n = escAttr(safeNext(next) || "");
  const avail = Object.entries(ROLES).filter(([, r]) => env[r.env]);
  const sel = avail.some(([k]) => k === pick) ? pick : avail[0][0];
  const roles = avail.map(([k, r]) => `<label><input type="radio" name="role" value="${k}" ${k === sel ? "checked" : ""}><span><b>${r.label}</b><small>${r.desc}</small></span></label>`).join("");
  return page(
    `<form method="post" action="/login">
  <h1>배너 스튜디오</h1>
  <p>${note ? escAttr(note) : "소속을 고르고 비밀번호를 입력해 주세요."}</p>
  ${avail.length > 1 ? `<fieldset class="roles"><legend>소속</legend>${roles}</fieldset>` : `<input type="hidden" name="role" value="${sel}">`}
  <input type="hidden" name="next" value="${n}">
  <input type="password" name="password" aria-label="비밀번호" placeholder="비밀번호" autocomplete="current-password" required autofocus maxlength="200">
  <button type="submit">들어가기</button>
  ${failed ? '<p class="err" role="alert">비밀번호가 맞지 않아요. 소속을 다시 확인해 주세요.</p>' : ""}
</form>`,
    failed ? 401 : 200
  );
}

function denied(role, path) {
  if (path.startsWith("/api/")) {
    return new Response(JSON.stringify({ code: "forbidden" }), { status: 403, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
  }
  const r = ROLES[role];
  return page(`<div class="box"><h1>이 메뉴는 열 수 없어요</h1><p>${r.label} 계정으로는 볼 수 없는 메뉴예요.<br>다른 소속으로 들어가려면 로그아웃 후 다시 로그인해 주세요.</p>
<p><a href="${r.home}">${r.label} 첫 화면으로</a> · <a href="/logout">로그아웃</a></p></div>`, 403);
}

export async function onRequest(context) {
  const { request, env, next } = context;

  // MAP팀 비밀번호가 설정되지 않았으면 열지 않고 멈춰요 (내부 설정 이름은 화면에 보여주지 않아요)
  if (!env.SITE_PASSWORD) {
    return page('<div class="box"><h1>잠시 이용할 수 없어요</h1><p>사이트 설정이 끝나지 않았어요. 관리자에게 알려주세요.</p></div>', 503);
  }

  const url = new URL(request.url), path = url.pathname;

  if (path === "/logout") {
    return new Response(null, { status: 302, headers: { location: "/login", "set-cookie": `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax` } });
  }

  if (path === "/login") {
    if (request.method === "POST") {
      let form;
      try { form = await request.formData(); } catch { return loginForm(env, "", true); }
      const role = String(form.get("role") || "map");
      const pw = String(form.get("password") || "").slice(0, 200);
      const nextPath = safeNext(String(form.get("next") || ""));
      const want = ROLES[role] && env[ROLES[role].env];
      if (want && pw && (await same(await tokenFor(pw, role), await tokenFor(want, role)))) {
        const sig = await tokenFor(want, role);
        const dest = nextPath && allowed(role, nextPath.split("?")[0], "GET") ? nextPath : ROLES[role].home;
        return new Response(null, {
          status: 303,
          headers: { location: dest, "set-cookie": `${COOKIE}=${role}.${sig}; Path=/; Max-Age=${MAX_AGE}; HttpOnly; Secure; SameSite=Lax` },
        });
      }
      await new Promise((r) => setTimeout(r, 800)); // 연속으로 틀리면 조금씩 늦게 답해요
      return loginForm(env, nextPath, true, role);
    }
    return loginForm(env, url.searchParams.get("next"), false, url.searchParams.get("role"));
  }

  // 광고주 공유 링크: 공유 페이지와 공유 API만 비밀번호 없이 열어요 (볼 수 있는 건 전용 링크의 기획안 하나뿐)
  if (path === "/share.html" || path.startsWith("/api/share/")) {
    const res = await next();
    const out = new Response(res.body, res);
    out.headers.set("x-content-type-options", "nosniff");
    out.headers.set("referrer-policy", "no-referrer");
    out.headers.set("x-frame-options", "DENY");
    out.headers.set("x-robots-tag", "noindex, nofollow");
    return out;
  }

  const role = await roleOf(request, env);
  if (role) {
    if (!allowed(role, path, request.method)) {
      // 첫 화면 등 열 수 없는 페이지로 오면 그 소속의 첫 화면으로 보내요
      if (!path.startsWith("/api/") && (path === "/" || path === "/index.html")) return new Response(null, { status: 302, headers: { location: ROLES[role].home, "cache-control": "no-store" } });
      return denied(role, path);
    }
    context.data.role = role; // 서버 API가 칸별 권한을 한 번 더 확인할 때 써요
    const res = await next();
    const out = new Response(res.body, res);
    out.headers.set("x-content-type-options", "nosniff");
    out.headers.set("referrer-policy", "same-origin");
    // 갤러리에 올린 SVG를 주소로 직접 열어도 안의 스크립트가 실행되지 않게 막아요
    if ((out.headers.get("content-type") || "").includes("image/svg+xml")) {
      out.headers.set("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox");
    }
    return out;
  }

  // 로그인하지 않은 요청: API는 401, 페이지는 로그인 화면으로
  if (path.startsWith("/api/")) {
    return new Response(JSON.stringify({ code: "login_required" }), {
      status: 401,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    });
  }
  return new Response(null, { status: 302, headers: { location: "/login?next=" + encodeURIComponent(path + url.search), "cache-control": "no-store" } });
}
