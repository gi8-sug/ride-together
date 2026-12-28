# 一起騎

車隊用的網頁 App：在地圖上看到彼此的即時位置，直接開口聊天，靠近測速照相會先提醒。
Android 和 iPhone 都是用瀏覽器打開連結就能用，不必上架商店。

## 功能

| 功能 | 說明 |
| --- | --- |
| 即時定位 | 每個人的位置、方向、時速、離你多遠、在前方還是後方。斷訊的人會變灰，顯示幾分鐘前的位置 |
| 多人加入 | 開車隊後把連結或 6 碼代碼傳給朋友，一隊最多 20 人 |
| 語音 | 點一下開麥克風，再點一下關。沒人講話時不耗流量，也會擋掉持續的風切聲 |
| 測速提醒 | 全台 3,000 多個測速點與 96 個區間測速，會看方向、會用唸的，資料每天自動更新 |
| 超速提醒 | 可以自己設定速限，超過就發出聲音並變紅 |
| 訊息 | 有一鍵短句，朋友傳來的訊息會唸出來 |
| Google 地圖 | 點朋友 →「用 Google 地圖導航過去」。App 裡的地圖也能換成 Google 地圖（見下方） |

## 使用限制（騎之前先看）

- **螢幕要亮著，並停在這個畫面。** 網頁 App 在鎖定螢幕或切到別的 App 時，手機會暫停定位，語音也可能中斷。App 會自動保持螢幕不關，建議把手機架在車上並接充電。
- 測速資料來自政府公開資料，**不包含臨時移動測速**，也可能有遺漏。實際速限以路旁標誌為準。
- App 不知道每條路的速限，只知道測速點的速限和你自己設定的速限。
- 沒有訊號的山區，朋友的位置和語音會停住，恢復訊號後自動重連。測速提醒不需要網路。
- 出發前先設定好，騎車時不要操作手機。

## 架設（免費，約 10 分鐘）

定位和麥克風只能在 `https` 網址使用，所以要放到網路主機上。以 [Render](https://render.com) 為例：

1. 打開 [用 Render 架設](https://render.com/deploy?repo=https://github.com/gi8-sug/ride-together)，用 GitHub 帳號登入或註冊。
2. 名稱隨意填，按 **Deploy Blueprint**（或 **Apply**），等幾分鐘。
3. 完成後會得到一個 `https://….onrender.com` 網址，用手機打開就能用。
4. 在手機上選「加入主畫面」，之後就像一般 App 一樣打開。

免費方案 15 分鐘沒人用會休眠，第一個人打開時要等約 1 分鐘。每月有 5 GB 流量，6 人車隊大約可以連續講話 34 小時。

### App 內改用 Google 地圖（選用）

預設地圖是免費的 OpenStreetMap。要換成含即時路況的 Google 地圖：

1. 到 [Google Cloud Console](https://console.cloud.google.com/) 啟用 **Maps JavaScript API**，建立 API 金鑰（需要綁信用卡）。
2. **一定要**在金鑰的「網站限制」填上你的網址，並設定每日用量上限。這把金鑰會出現在網頁裡，不限制的話別人可以拿去用。
3. 在 Render 的 **Environment** 新增 `GOOGLE_MAPS_API_KEY`，貼上金鑰後重新部署。

## 隱私

只有同車隊的人看得到你的位置。位置、訊息、語音只在伺服器記憶體裡轉送，不寫入硬碟，也不錄音。按「離開車隊」會立刻移除；斷線的人保留最後位置 1 小時，全員離線 2 小時後車隊解散。知道代碼的人就能加入，所以不要公開貼出來。

## 開發

```bash
npm install
npm test
npm start        # http://localhost:3000
npm run update-cameras   # 更新內附的測速資料
```

- `server.js`、`lib/`：網頁、WebSocket 轉送、車隊狀態
- `public/js/radar.js`：測速判斷；`voice.js`、`codec.js`、`worklet.js`：語音；`net.js`：斷線重連

## 資料來源

- 測速點：內政部警政署與各縣市政府公開資料，依[政府資料開放授權條款第 1 版](https://data.gov.tw/license)使用；由 [gde-pass/tw-speed-trap](https://github.com/gde-pass/tw-speed-trap)（MIT）整理與每日更新。
- 地圖：© [OpenStreetMap](https://www.openstreetmap.org/copyright) 貢獻者。
