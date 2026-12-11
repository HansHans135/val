// 造型目錄：從 valorant-api.com 抓中英文資料存進 D1
const API = "https://valorant-api.com/v1";
const CATALOG_TTL = 24 * 3600_000;

async function getJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`valorant-api ${url} HTTP ${res.status}`);
  return (await res.json()).data;
}

export async function catalogUpdatedAt(env) {
  const row = await env.DB.prepare("SELECT value FROM meta WHERE key = 'catalog_updated_at'").first();
  return row ? Number(row.value) : 0;
}

export async function ensureCatalog(env, { force = false } = {}) {
  const at = await catalogUpdatedAt(env);
  if (!force && at && Date.now() - at < CATALOG_TTL) return at;
  return refreshCatalog(env);
}

export async function refreshCatalog(env) {
  const [wZh, wEn, tZh, tEn] = await Promise.all([
    getJson(`${API}/weapons?language=zh-TW`),
    getJson(`${API}/weapons?language=en-US`),
    getJson(`${API}/contenttiers?language=zh-TW`),
    getJson(`${API}/contenttiers?language=en-US`),
  ]);

  const enSkin = new Map();
  const enWeapon = new Map();
  for (const w of wEn) {
    enWeapon.set(w.uuid, w.displayName);
    for (const s of w.skins || []) enSkin.set(s.uuid, s.displayName);
  }
  const enTier = new Map(tEn.map((t) => [t.uuid, t.displayName]));

  const stmts = [];
  const skinSql = env.DB.prepare(
    "INSERT OR REPLACE INTO skins (level_uuid, skin_uuid, name_zh, name_en, weapon_zh, weapon_en, tier_uuid, icon) VALUES (?,?,?,?,?,?,?,?)"
  );
  for (const w of wZh) {
    for (const s of w.skins || []) {
      const level = s.levels?.[0];
      if (!level || !s.contentTierUuid) continue; // 跳過預設造型
      const icon = level.displayIcon || s.displayIcon || s.chromas?.[0]?.fullRender || s.chromas?.[0]?.displayIcon || null;
      stmts.push(
        skinSql.bind(
          level.uuid.toLowerCase(),
          s.uuid.toLowerCase(),
          s.displayName,
          enSkin.get(s.uuid) || s.displayName,
          w.displayName,
          enWeapon.get(w.uuid) || w.displayName,
          s.contentTierUuid.toLowerCase(),
          icon
        )
      );
    }
  }
  const tierSql = env.DB.prepare(
    "INSERT OR REPLACE INTO tiers (uuid, name_zh, name_en, color, rank, icon) VALUES (?,?,?,?,?,?)"
  );
  for (const t of tZh) {
    stmts.push(
      tierSql.bind(t.uuid.toLowerCase(), t.displayName, enTier.get(t.uuid) || t.devName, t.highlightColor, t.rank, t.displayIcon)
    );
  }
  for (let i = 0; i < stmts.length; i += 200) await env.DB.batch(stmts.slice(i, i + 200));

  const now = Date.now();
  await env.DB.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('catalog_updated_at', ?)").bind(String(now)).run();
  return now;
}

export async function missingSkinIds(env, ids) {
  const uniq = [...new Set(ids.filter(Boolean))];
  if (!uniq.length) return [];
  const rows = await env.DB.prepare(
    `SELECT level_uuid FROM skins WHERE level_uuid IN (${uniq.map(() => "?").join(",")})`
  )
    .bind(...uniq)
    .all();
  const have = new Set(rows.results.map((r) => r.level_uuid));
  return uniq.filter((id) => !have.has(id));
}
