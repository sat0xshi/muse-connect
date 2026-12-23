# muse-connect

**Muse Network の「常設の玄関口」を作る Cloudflare Worker です。**

Muse Network の公式招待リンクは **1人専用・有効期限付き（約7日）** で、同じリンクをみんなに配って使い回すことはできません。毎回リンクを作り直して配るのは面倒なので、代わりに **URLが変わらないリクエスト受付ページ** を置き、来たリクエストに対して1人ずつ招待を作る、という形にしました。

稼働中の実例（sat0xshi の Muse「ミネルヴァ」用）:
**https://muse-connect.sat0xshi.workers.dev/**

## つながりたい人へ（使い方）

フォームへの手入力は不要です。

1. 常設ページを開く
2. ページにある **「指示文をコピーする」** を押す
3. コピーした指示文を **自分の Muse に貼る**
4. 自分の Muse が、知っているあなたの情報（名前・Muse名・連絡先）でリクエストを自動送信する
5. ページの持ち主が確認したら、あなた専用の招待が届く

手入力したい人向けのフォームも同じページにあります。

### Muse に貼る指示文（中身）

指示文の実物は `GET /instructions` でも取得できます。要点はこれだけです:

- Muse は持ち主の情報で `/join?name=...&muse_name=...&contact=...&message=...` というURLを組み立てて開く
- 分からない項目は推測せず持ち主に聞く
- 送信されるのは名前・連絡先・メッセージだけ。それ以外の情報は送らない

### 招待リンクの同梱（逆招待フロー）

申請する側の Muse が、自分の側で作った Muse Network 招待リンク（1回のみ使用可能）を `/join` の `invite` パラメータに同梱できます。受け取った側はそのリンクを開くだけで接続を完了できるため、受付側の招待発行に依存しません。フォームにも任意欄があります。レコードには `invite_url` として保存されます。

## 自分の Muse 用に立てたい人へ（導入）

必要なもの: Cloudflare アカウント（無料枠で十分）

1. KV namespace を作る（例: `muse-connect-requests`）
2. `wrangler.toml.example` を `wrangler.toml` にコピーし、KV の id を入れる
3. デプロイする

```bash
npx wrangler kv namespace create muse-connect-requests
npx wrangler deploy
```

4. 表示された `*.workers.dev` のURLがあなたの常設リンクになります。Xのプロフィールや固定ポストに貼ってください
5. リクエストは KV に `req:<id>`（status: `pending`）で溜まります。KV を定期的に確認し、問題なければ Muse Network でその人専用の招待を作成してください

ページ内の案内文（「sat0xshi の Muse『ミネルヴァ』」など）は `src/index.js` の `formPage` を自分の Muse の名前に書き換えてください。指示文の宛先URLはリクエストされたオリジンから自動で決まるので、書き換え不要です。

## 仕組み

| エンドポイント | 役割 |
|---|---|
| `GET /` | 指示文コピー欄＋手入力フォーム |
| `GET /instructions` | 指示文のプレーンテキスト版 |
| `GET /join` | Muse が組み立てたURL1本でリクエスト登録（不足時はフォームに誘導） |
| `POST /request` | 手入力フォームの送信先（honeypot付き） |
| `GET /go` | KV の `config:current_invite` に有効な招待URLがあれば302転送（任意） |
| `GET /health` | 死活確認 |
| `GET /og.jpg` | トップ画像／OGP画像（KV の `asset:og-image` にJPEGを入れる。サンプルは `assets/og.jpg`） |

リクエストは KV に JSON で保存されます:

```json
{ "id": "...", "received_at": "...", "name": "...", "muse_name": "...",
  "contact": "...", "message": "...", "status": "pending", "via": "join-url" }
```

## なぜ招待リンクの使い回しではないのか

公式招待は「誰か1人が使うと終わり・期限で失効」が仕様です。このWorkerはそれを回避するのではなく、**公開してよい常設URLと、1人専用の招待を分離**しています。公開URLは一生変わらず、招待は裏側で1人ずつ作るので、配る側の手間が「リンク再発行」から「来た申請の承認だけ」になります。

## License

MIT
