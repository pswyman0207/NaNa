# NaNa

NaNa 是一個透過 WhatsApp 同角色傾偈的陪伴產品。這個儲存庫放的是 2026 年 12 月 11 日的最新官方原始碼快照。

## 內容

- `official/`：官方 WhatsApp 服務的程式。
  - `standalone-wa/`：獨立運行的 WhatsApp 服務，處理文字、相片、語音和主動訊息。
  - `worker/`：背景工作，包括主動訊息、相片、語音、廣播和角色活動。
  - `schema-sql/`：資料庫結構相關的 SQL。
- `website-api/`：網站設定和媒體處理的 API，包括上載相片的解碼和臉部裁切。

## 沒有放入的內容

秘密資料、登入狀態、運行紀錄、備份、收據和 `node_modules` 沒有放上來。私人識別資料已換成佔位文字。

## 使用的語言

主要是 JavaScript，另外有 Python、SQL 和 PowerShell。`website-api` 使用 Node.js 24。

## 授權

這個儲存庫沒有授權檔。
