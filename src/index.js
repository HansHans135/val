import {
  RiotError,
  parseRedirectUrl,
  getEntitlementsToken,
  getUserInfo,
  getRegion,
  getStorefront,
  getVpBalance,
  parseStorefront,
} from "./riot.js";
import INDEX_HTML from "../public/index.html";
import { ensureCatalog, refreshCatalog, catalogUpdatedAt, missingSkinIds } from "./catalog.js";

const COOKIE = "vs_sid";

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });

const fail = (message, status = 400, code = "error") => json({ error: message, code }, status);

const utcDate = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);

function getCookie(req, name) {
  const h = req.headers.get("Cookie") || "";
  for (const part of h.split(/;\s*/)) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i) === name) return decodeURIComponent(part.slice(i + 1));
  }
  return null;
}

function sessionCookie(id, maxAge = 365 * 24 * 3600) {
  return `${COOKIE}=${id}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

function newSessionId() {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

async function currentAccount(req, env) {
  const sid = getCookie(req, COOKIE);
  if (!sid) return null;
  return env.DB.prepare(
    "SELECT a.* FROM sessions s JOIN accounts a ON a.puuid = s.puuid WHERE s.id = ?"
  )
    .bind(sid)
    .first();
}

function publicAccount(a) {
  return {
    puuid: a.puuid,
    gameName: a.game_name,
    tagLine: a.tag_line,
    region: a.region,
    vpBalance: a.vp_balance,
    tokenValid: !!a.access_token && a.token_expires_at > Date.now() + 30_000,
    tokenExpiresAt: a.token_expires_at,
  };
}

function storeRow(r) {
  if (!r) return null;
  return {
    date: r.date,
    daily: JSON.parse(r.daily_json),
    dailyEndsAt: r.daily_ends_at,
    night: r.night_json ? JSON.parse(r.night_json) : null,
    nightEndsAt: r.night_ends_at,
    syncedAt: r.synced_at,
  };
}

async function readJson(req) {
  const ct = req.headers.get("Content-Type") || "";
  if (!ct.includes("application/json")) throw new RiotError("需要 JSON 請求", 415, "bad_request");
  try {
    return await req.json();
  } catch {
    throw new RiotError("JSON 格式錯誤", 400, "bad_request");
  }
}

/** 同步商店並寫入歷史 */
async function syncStore(env, acc, ctx) {
  if (!acc.access_token || acc.token_expires_at <= Date.now()) {
    throw new RiotError("Riot 授權已過期，請重新連接帳號。", 401, "token_expired");
  }
  const [sf, vp] = await Promise.all([getStorefront(acc), getVpBalance(acc)]);
  const now = Date.now();
  const s = parseStorefront(sf, now);
  const date = utcDate(now);

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO stores (puuid, date, daily_json, daily_ends_at, night_json, night_ends_at, synced_at)
       VALUES (?,?,?,?,?,?,?)
       ON CONFLICT(puuid, date) DO UPDATE SET daily_json=excluded.daily_json, daily_ends_at=excluded.daily_ends_at,
         night_json=excluded.night_json, night_ends_at=excluded.night_ends_at, synced_at=excluded.synced_at`
    ).bind(
      acc.puuid,
      date,
      JSON.stringify(s.daily),
      s.dailyEndsAt,
      s.night ? JSON.stringify(s.night) : null,
      s.nightEndsAt,
      now
    ),
    env.DB.prepare("UPDATE accounts SET vp_balance = COALESCE(?, vp_balance), updated_at = ? WHERE puuid = ?").bind(
      vp,
      now,
      acc.puuid
    ),
  ]);

  // 若有目錄裡沒有的新造型，背景更新目錄
  const ids = [...s.daily.map((x) => x.id), ...(s.night || []).map((x) => x.id)];
  const missing = await missingSkinIds(env, ids);
  let catalogRefreshed = false;
  if (missing.length) {
    try {
      await refreshCatalog(env);
      catalogRefreshed = true;
    } catch (e) {
      console.error("catalog refresh failed", e);
    }
  }

  return {
    store: { date, ...s, syncedAt: now },
    vpBalance: vp ?? acc.vp_balance,
    catalogRefreshed,
  };
}

async function handleConnect(req, env, ctx) {
  const body = await readJson(req);
  const { accessToken, idToken, expiresIn } = parseRedirectUrl(body.url);

  const [entitlements, user, geo] = await Promise.all([
    getEntitlementsToken(accessToken),
    getUserInfo(accessToken),
    getRegion(accessToken, idToken),
  ]);
  const now = Date.now();
  const expiresAt = now + expiresIn * 1000;

  const sid = newSessionId();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO accounts (puuid, game_name, tag_line, region, shard, access_token, entitlements_token, token_expires_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?)
       ON CONFLICT(puuid) DO UPDATE SET game_name=excluded.game_name, tag_line=excluded.tag_line, region=excluded.region,
         shard=excluded.shard, access_token=excluded.access_token, entitlements_token=excluded.entitlements_token,
         token_expires_at=excluded.token_expires_at, updated_at=excluded.updated_at`
    ).bind(user.puuid, user.gameName, user.tagLine, geo.region, geo.shard, accessToken, entitlements, expiresAt, now),
    env.DB.prepare("INSERT INTO sessions (id, puuid, created_at) VALUES (?,?,?)").bind(sid, user.puuid, now),
  ]);

  // 確保有造型目錄，然後立即同步一次
  await ensureCatalog(env).catch((e) => console.error("catalog", e));
  const acc = await env.DB.prepare("SELECT * FROM accounts WHERE puuid = ?").bind(user.puuid).first();
  let sync = null;
  let syncError = null;
  try {
    sync = await syncStore(env, acc, ctx);
  } catch (e) {
    syncError = e.message;
  }
  acc.vp_balance = sync?.vpBalance ?? acc.vp_balance;
  return json({ account: publicAccount(acc), store: sync?.store ?? null, syncError }, 200, {
    "Set-Cookie": sessionCookie(sid),
  });
}

async function handleApi(req, env, ctx, url) {
  const path = url.pathname;
  const method = req.method;

  // 公開：造型目錄
  if (path === "/api/catalog" && method === "GET") {
    await ensureCatalog(env);
    const updatedAt = await catalogUpdatedAt(env);
    const etag = `"c${updatedAt}"`;
    if (req.headers.get("If-None-Match") === etag) return new Response(null, { status: 304, headers: { ETag: etag } });
    const [skins, tiers] = await Promise.all([
      env.DB.prepare(
        "SELECT level_uuid, skin_uuid, name_zh, name_en, weapon_zh, weapon_en, tier_uuid, icon FROM skins"
      ).raw(),
      env.DB.prepare("SELECT uuid, name_zh, name_en, color, rank, icon FROM tiers").all(),
    ]);
    return new Response(JSON.stringify({ updatedAt, skins, tiers: tiers.results }), {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "public, max-age=0, must-revalidate",
        ETag: etag,
      },
    });
  }

  if (path === "/api/connect" && method === "POST") return handleConnect(req, env, ctx);

  const acc = await currentAccount(req, env);

  if (path === "/api/me" && method === "GET") {
    return json({ connected: !!acc, account: acc ? publicAccount(acc) : null, today: utcDate() });
  }

  if (!acc) return fail("尚未連接 Riot 帳號", 401, "not_connected");

  if (path === "/api/logout" && method === "POST") {
    const sid = getCookie(req, COOKIE);
    await env.DB.batch([
      env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(sid),
      env.DB.prepare(
        "UPDATE accounts SET access_token = NULL, entitlements_token = NULL, token_expires_at = 0 WHERE puuid = ?"
      ).bind(acc.puuid),
    ]);
    return json({ ok: true }, 200, { "Set-Cookie": sessionCookie("", 0) });
  }

  if (path === "/api/sync" && method === "POST") {
    await readJson(req); // 強制 JSON，避免跨站表單觸發
    const r = await syncStore(env, acc, ctx);
    return json(r);
  }

  if (path === "/api/store" && method === "GET") {
    const row = await env.DB.prepare("SELECT * FROM stores WHERE puuid = ? ORDER BY date DESC LIMIT 1")
      .bind(acc.puuid)
      .first();
    return json({ store: storeRow(row), today: utcDate() });
  }

  if (path === "/api/history" && method === "GET") {
    const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 60, 1), 365);
    const before = url.searchParams.get("before") || "9999-12-31";
    const rows = await env.DB.prepare(
      "SELECT * FROM stores WHERE puuid = ? AND date < ? ORDER BY date DESC LIMIT ?"
    )
      .bind(acc.puuid, before, limit)
      .all();
    return json({ history: rows.results.map(storeRow) });
  }

  if (path === "/api/wishlist" && method === "GET") {
    const rows = await env.DB.prepare("SELECT level_uuid, added_at FROM wishlist WHERE puuid = ? ORDER BY added_at DESC")
      .bind(acc.puuid)
      .all();
    return json({ wishlist: rows.results.map((r) => ({ id: r.level_uuid, addedAt: r.added_at })) });
  }

  if (path === "/api/wishlist" && method === "POST") {
    const body = await readJson(req);
    const id = String(body.id || "").toLowerCase();
    if (!/^[0-9a-f-]{36}$/.test(id)) return fail("造型 ID 格式錯誤");
    const exists = await env.DB.prepare("SELECT 1 FROM skins WHERE level_uuid = ?").bind(id).first();
    if (!exists) return fail("找不到這個造型", 404);
    await env.DB.prepare("INSERT OR IGNORE INTO wishlist (puuid, level_uuid, added_at) VALUES (?,?,?)")
      .bind(acc.puuid, id, Date.now())
      .run();
    return json({ ok: true });
  }

  const m = path.match(/^\/api\/wishlist\/([0-9a-fA-F-]{36})$/);
  if (m && method === "DELETE") {
    await env.DB.prepare("DELETE FROM wishlist WHERE puuid = ? AND level_uuid = ?")
      .bind(acc.puuid, m[1].toLowerCase())
      .run();
    return json({ ok: true });
  }

  return fail("找不到 API", 404, "not_found");
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/api/")) {
      try {
        return await handleApi(req, env, ctx, url);
      } catch (e) {
        if (e instanceof RiotError) return fail(e.message, e.status, e.code);
        console.error(e);
        return fail(`伺服器錯誤：${e.message}`, 500, "server_error");
      }
    }
    if (req.method !== "GET" && req.method !== "HEAD") return new Response("Method not allowed", { status: 405 });
    return new Response(INDEX_HTML, {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-cache",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
      },
    });
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(refreshCatalog(env));
  },
};
