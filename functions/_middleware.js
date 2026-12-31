// 배너 템플릿 스튜디오 · 사이트 비밀번호 (Cloudflare Pages Functions 미들웨어)
// 사이트의 모든 페이지·이미지·API 앞에서 비밀번호를 확인해요.
// 필요한 설정: Settings → Variables and secrets → SITE_PASSWORD (Secret)
// SITE_PASSWORD 가 없으면 사이트를 열지 않고 멈춰요.
//
//   /login   비밀번호 입력 화면 (POST 로 확인)
//   /logout  로그아웃
//   /share.html · /api/share/* 는 광고주 공유 링크라 로그인 없이 열려요 (토큰이 맞아야 기획안 한 건만 보여요)

const COOKIE = "bs_auth";
const MAX_AGE = 30 * 24 * 60 * 60; // 30일 동안 로그인 유지
const enc = new TextEncoder();

async function tokenFor(password) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode("banner-studio-login-v1"));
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

function cookieOf(req, name) {
  const m = (req.headers.get("cookie") || "").match(new RegExp("(?:^|;\\s*)" + name + "=([a-f0-9]{64})"));
  return m ? m[1] : "";
}

// 로그인 뒤 돌아갈 주소: 이 사이트 안의 경로만 허용해요
function safeNext(v) {
  return typeof v === "string" && /^\/(?!\/)[\w\-./?=&%]*$/.test(v) && !v.startsWith("/login") ? v : "/";
}

const SEC_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "same-origin",
};

function page(body, status = 200, extra = {}) {
  return new Response(
    `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>배너 스튜디오 · 로그인</title>
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f3f5f8;font-family:'Malgun Gothic','Apple SD Gothic Neo',sans-serif;color:#1d2433}
form,.box{background:#fff;padding:32px 28px;border-radius:14px;box-shadow:0 6px 24px rgba(0,0,0,.08);width:min(340px,88vw)}
h1{font-size:20px;margin:0 0 6px}p{margin:0 0 18px;color:#5b6475;font-size:14px;line-height:1.5}
input{width:100%;box-sizing:border-box;padding:12px;border:1px solid #cfd5df;border-radius:8px;font-size:15px}
button{margin-top:12px;width:100%;padding:12px;border:0;border-radius:8px;background:#1f4e79;color:#fff;font-size:15px;font-weight:700;cursor:pointer}
.err{color:#c0392b;font-size:13px;margin:10px 0 0}
</style></head><body>${body}</body></html>`,
    { status, headers: { ...SEC_HEADERS, ...extra } }
  );
}

function loginForm(next, failed) {
  const n = safeNext(next).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  return page(
    `<form method="post" action="/login">
  <h1>배너 스튜디오</h1>
  <p>팀 비밀번호를 입력해 주세요.</p>
  <input type="hidden" name="next" value="${n}">
  <input type="password" name="password" aria-label="팀 비밀번호" placeholder="팀 비밀번호" autocomplete="current-password" required autofocus maxlength="200">
  <button type="submit">들어가기</button>
  ${failed ? '<p class="err" role="alert">비밀번호가 맞지 않아요.</p>' : ""}
</form>`,
    failed ? 401 : 200
  );
}

export async function onRequest(context) {
  const { request, env, next } = context;
  const password = env.SITE_PASSWORD;

  // 비밀번호가 설정되지 않았으면 열지 않고 멈춰요 (내부 설정 이름은 화면에 보여주지 않아요)
  if (!password) {
    return page('<div class="box"><h1>잠시 이용할 수 없어요</h1><p>사이트 설정이 끝나지 않았어요. 관리자에게 알려주세요.</p></div>', 503);
  }

  const url = new URL(request.url);
  const expected = await tokenFor(password);

  if (url.pathname === "/logout") {
    return new Response(null, { status: 302, headers: { location: "/login", "set-cookie": `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax` } });
  }

  if (url.pathname === "/login") {
    if (request.method === "POST") {
      let form;
      try { form = await request.formData(); } catch { return loginForm("/", true); }
      const pw = String(form.get("password") || "").slice(0, 200);
      const nextPath = safeNext(String(form.get("next") || "/"));
      if (pw && (await same(await tokenFor(pw), expected))) {
        return new Response(null, {
          status: 303,
          headers: { location: nextPath, "set-cookie": `${COOKIE}=${expected}; Path=/; Max-Age=${MAX_AGE}; HttpOnly; Secure; SameSite=Lax` },
        });
      }
      await new Promise((r) => setTimeout(r, 800)); // 연속으로 틀리면 조금씩 늦게 답해요
      return loginForm(nextPath, true);
    }
    return loginForm(url.searchParams.get("next"), false);
  }

  // 광고주 공유 링크: 공유 페이지와 공유 API만 비밀번호 없이 열어요 (볼 수 있는 건 전용 링크의 기획안 하나뿐)
  if (url.pathname === "/share.html" || url.pathname.startsWith("/api/share/")) {
    const res = await next();
    const out = new Response(res.body, res);
    out.headers.set("x-content-type-options", "nosniff");
    out.headers.set("referrer-policy", "no-referrer");
    out.headers.set("x-frame-options", "DENY");
    out.headers.set("x-robots-tag", "noindex, nofollow");
    return out;
  }

  const got = cookieOf(request, COOKIE);
  if (got && (await same(got, expected))) {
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
  if (url.pathname.startsWith("/api/")) {
    return new Response(JSON.stringify({ code: "login_required" }), {
      status: 401,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    });
  }
  return new Response(null, { status: 302, headers: { location: "/login?next=" + encodeURIComponent(url.pathname + url.search), "cache-control": "no-store" } });
}
