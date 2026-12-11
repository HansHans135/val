// Riot / VALORANT API 串接
export const VP_ID = "85ad13f7-3d1b-5128-9eb2-7cd8ee0b5741";

const USER_AGENT = "ShooterGame/13 Windows/10.0.19042.1.256.64bit";
const CLIENT_PLATFORM = btoa(
  JSON.stringify({
    platformType: "PC",
    platformOS: "Windows",
    platformOSVersion: "10.0.19042.1.256.64bit",
    platformChipset: "Unknown",
  })
);

// riot-geo 回傳的地區 -> pd 伺服器 shard
const REGION_TO_SHARD = { na: "na", latam: "na", br: "na", eu: "eu", ap: "ap", kr: "kr", pbe: "pbe" };

export class RiotError extends Error {
  constructor(message, status = 502, code = "riot_error") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** 從使用者貼上的跳轉網址取出 token（token 在 # 之後的 fragment） */
export function parseRedirectUrl(input) {
  const s = String(input || "").trim();
  let frag = "";
  const hash = s.indexOf("#");
  if (hash >= 0) frag = s.slice(hash + 1);
  else if (s.includes("access_token=")) frag = s.slice(s.indexOf("access_token="));
  const p = new URLSearchParams(frag);
  const accessToken = p.get("access_token");
  const idToken = p.get("id_token");
  const expiresIn = Number(p.get("expires_in")) || 3600;
  if (!accessToken) {
    throw new RiotError("網址裡找不到 access_token，請確認貼上的是登入後跳轉頁面的完整網址。", 400, "bad_url");
  }
  if (!idToken) {
    throw new RiotError("網址裡找不到 id_token，請使用頁面上的「前往 Riot 登入」按鈕重新登入。", 400, "bad_url");
  }
  return { accessToken, idToken, expiresIn };
}

export function decodeJwtPayload(token) {
  const part = String(token).split(".")[1];
  if (!part) return null;
  const b64 = part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "=");
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}

async function riotFetch(url, init, what) {
  let res;
  try {
    res = await fetch(url, { ...init, headers: { "User-Agent": USER_AGENT, ...(init.headers || {}) } });
  } catch (e) {
    throw new RiotError(`${what}：連線失敗（${e.message}）`);
  }
  const text = await res.text();
  if (!res.ok) {
    if (res.status === 400 || res.status === 401 || res.status === 403) {
      throw new RiotError(`${what}：Riot 授權已失效，請重新連接帳號。`, 401, "token_expired");
    }
    throw new RiotError(`${what}：Riot 回應 HTTP ${res.status}`);
  }
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new RiotError(`${what}：無法解析 Riot 回應`);
  }
}

export async function getEntitlementsToken(accessToken) {
  const data = await riotFetch(
    "https://entitlements.auth.riotgames.com/api/token/v1",
    {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: "{}",
    },
    "取得 entitlements"
  );
  if (!data?.entitlements_token) throw new RiotError("取得 entitlements：回應缺少 token");
  return data.entitlements_token;
}

export async function getUserInfo(accessToken) {
  const data = await riotFetch(
    "https://auth.riotgames.com/userinfo",
    { method: "GET", headers: { Authorization: `Bearer ${accessToken}` } },
    "取得帳號資訊"
  );
  if (!data?.sub) throw new RiotError("取得帳號資訊：回應缺少 puuid");
  return {
    puuid: data.sub,
    gameName: data.acct?.game_name || null,
    tagLine: data.acct?.tag_line || null,
  };
}

/** 用 PUT riot-geo 查地區；地區在回傳 JWT（token）的 payload 中 */
export async function getRegion(accessToken, idToken) {
  const data = await riotFetch(
    "https://riot-geo.pas.si.riotgames.com/pas/v1/product/valorant",
    {
      method: "PUT",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ id_token: idToken }),
    },
    "查詢地區"
  );
  let region = null;
  if (data?.token) {
    const p = decodeJwtPayload(data.token) || {};
    region =
      (typeof p.affinity === "string" && p.affinity) ||
      p.affinities?.live ||
      p.affinity?.live ||
      (typeof p.region === "string" && p.region) ||
      null;
  }
  region = region || data?.affinities?.live || null;
  if (!region) throw new RiotError("查詢地區：回傳中找不到地區資訊");
  region = String(region).toLowerCase();
  const shard = REGION_TO_SHARD[region];
  if (!shard) throw new RiotError(`查詢地區：未知的地區「${region}」`);
  return { region, shard };
}

let cachedVersion = null;
async function getClientVersion() {
  if (cachedVersion && Date.now() - cachedVersion.at < 3600_000) return cachedVersion.v;
  const res = await fetch("https://valorant-api.com/v1/version");
  if (!res.ok) throw new RiotError("無法取得遊戲版本號");
  const v = (await res.json())?.data?.riotClientVersion;
  if (!v) throw new RiotError("無法取得遊戲版本號");
  cachedVersion = { v, at: Date.now() };
  return v;
}

async function pdHeaders(acc) {
  return {
    Authorization: `Bearer ${acc.access_token}`,
    "X-Riot-Entitlements-JWT": acc.entitlements_token,
    "X-Riot-ClientVersion": await getClientVersion(),
    "X-Riot-ClientPlatform": CLIENT_PLATFORM,
    "Content-Type": "application/json",
  };
}

/** 商店：POST /store/v3/storefront/{puuid}（舊的 GET v2 已失效） */
export async function getStorefront(acc) {
  return riotFetch(
    `https://pd.${acc.shard}.a.pvp.net/store/v3/storefront/${acc.puuid}`,
    { method: "POST", headers: await pdHeaders(acc), body: "{}" },
    "取得商店"
  );
}

export async function getVpBalance(acc) {
  try {
    const data = await riotFetch(
      `https://pd.${acc.shard}.a.pvp.net/store/v1/wallet/${acc.puuid}`,
      { method: "GET", headers: await pdHeaders(acc) },
      "取得錢包"
    );
    const v = data?.Balances?.[VP_ID];
    return typeof v === "number" ? v : null;
  } catch {
    return null; // 錢包不是必要資訊
  }
}

function offerItemId(offer) {
  const r = offer?.Rewards?.[0];
  return (r?.ItemID || offer?.OfferID || "").toLowerCase();
}

/** 把 storefront 回應整理成 { daily, dailyEndsAt, night, nightEndsAt } */
export function parseStorefront(sf, now = Date.now()) {
  const panel = sf?.SkinsPanelLayout || {};
  let daily = (panel.SingleItemStoreOffers || []).map((o) => ({
    id: offerItemId(o),
    vp: o?.Cost?.[VP_ID] ?? null,
  }));
  if (!daily.length && Array.isArray(panel.SingleItemOffers)) {
    daily = panel.SingleItemOffers.map((id) => ({ id: String(id).toLowerCase(), vp: null }));
  }
  const dailySec = panel.SingleItemOffersRemainingDurationInSeconds;
  const dailyEndsAt = typeof dailySec === "number" ? now + dailySec * 1000 : null;

  let night = null;
  let nightEndsAt = null;
  const bonus = sf?.BonusStore;
  if (bonus && Array.isArray(bonus.BonusStoreOffers) && bonus.BonusStoreOffers.length) {
    night = bonus.BonusStoreOffers.map((b) => {
      const base = b?.Offer?.Cost?.[VP_ID] ?? null;
      const vp = b?.DiscountCosts?.[VP_ID] ?? null;
      let pct = typeof b?.DiscountPercent === "number" ? b.DiscountPercent : null;
      if (pct == null && base && vp != null) pct = Math.round((1 - vp / base) * 100);
      return { id: offerItemId(b?.Offer), vp, base, pct };
    });
    const s = bonus.BonusStoreRemainingDurationInSeconds;
    nightEndsAt = typeof s === "number" ? now + s * 1000 : null;
  }
  return { daily, dailyEndsAt, night, nightEndsAt };
}
