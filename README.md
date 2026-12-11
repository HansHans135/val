# 特戰英豪每日商店（Cloudflare Workers + D1）

查看自己的 VALORANT 每日商店、夜市，管理願望清單，並保存每天的商店歷史。

## 功能
- **連接 Riot 帳號**：在 Riot 官方頁面登入，把跳轉後的網址貼到網站裡完成連接。密碼只交給 Riot，不經過本站。
- **每日商店**：造型中文名、英文名、武器、階級、VP 價格、圖片、換新倒數
- **夜市**：折扣百分比、折後價、原價、結束倒數（沒有夜市時顯示提示）
- **願望清單**：搜尋全部造型加入；造型出現在商店或夜市時會標示出來
- **歷史紀錄**：每次同步都會把當天（UTC 日期）的商店與夜市存進 D1

## 用到的 Riot API
| 用途 | 呼叫 |
| --- | --- |
| Entitlements | `POST https://entitlements.auth.riotgames.com/api/token/v1` |
| 帳號 / PUUID | `GET https://auth.riotgames.com/userinfo` |
| 地區 | `PUT https://riot-geo.pas.si.riotgames.com/pas/v1/product/valorant`（body `{"id_token": ...}`），地區從回傳的 JWT `token` payload 取出 |
| 商店 | `POST https://pd.{shard}.a.pvp.net/store/v3/storefront/{puuid}`（舊的 GET v2 會回 404） |
| VP 餘額 | `GET https://pd.{shard}.a.pvp.net/store/v1/wallet/{puuid}` |

造型名稱、圖片、階級來自 [valorant-api.com](https://valorant-api.com)（zh-TW + en-US），存進 D1，每天由 Cron 更新；同步時遇到新造型也會自動更新。

## 部署
```bash
npm install
npx wrangler login
npx wrangler d1 create valorant-store      # 把輸出的 database_id 填進 wrangler.toml
npm run db:migrate                          # 建立資料表（遠端）
npm run deploy
```

本機開發：
```bash
npm run db:migrate:local
npm run dev     # http://localhost:8787
```

## 注意
- 跳轉網址中的 access token 約 **1 小時**後失效。失效後按「重新連接」，再登入一次並貼上網址即可同步（願望清單、歷史紀錄會保留）。所以沒有辦法在背景自動同步，每天打開網站時同步一次即可。
- 每個瀏覽器用 HttpOnly cookie 對應一個 Riot 帳號，多人可共用同一個部署。登出時會清除這台裝置的 session 與存著的 token。
- 本專案與 Riot Games 無關，使用的是非官方 API。
