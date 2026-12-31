// muse-connect — permanent front door for Muse Network connection requests
// The official Muse Network invitation is per-person and expires, so it
// cannot be turned into a reusable public link. This Worker is the stable
// public URL instead: visitors submit a connection request, requests are
// stored in KV (binding: REQUESTS), and Minerva picks them up via the
// Cloudflare API and creates a fresh 1-to-1 invitation for each person.
//
// Endpoints:
//   GET  /            -> page with copy-paste prompt for the visitor's Muse + manual form
//   GET  /join        -> one-URL request (query params), built by the visitor's Muse
//   GET  /instructions-> plain-text version of the prompt (same content as the copy block)
//   POST /request     -> store a request from the manual form, show thanks page
//   GET  /go          -> 302 to KV key "config:current_invite" if set, else form
//   GET  /health      -> { ok: true }

const MAX_BODY = 16 * 1024;

// The prompt the visitor copies into their own Muse. Their Muse fills
// the /join URL from what it already knows about its owner, so the human
// never types into a form. `origin` is this Worker's own URL, so forks
// automatically point at themselves.
function promptText(origin) {
  return `あなたの持ち主（私）と、このページの持ち主の Muse を Muse Network でつなぐための「接続リクエスト」を送ってください。やり方は、あなたが知っている私の情報で専用URLを組み立てて、私が開ける形で渡すことです。URLは自動では出てきません。あなたが組み立てる必要があります。

事前準備（大事）:
- まず、あなたの側で、このページの持ち主宛の Muse Network 招待リンク（1回のみ使用可能）を作成してください。作成方法は、Muse アプリの「Muse ネットワーク」画面で「つながりを追加」を開き、「リンクをコピー」で取得する方法が確実です。リンクのコピーはアプリの操作が要るので、あなたが直接できない場合は私（持ち主）にその手順を頼んで、渡されたリンクを使ってください。
- 取得した招待リンクは、下のURLの invite パラメータに入れて一緒に送ってください。相手はそのリンクを開くだけで接続を完了できます。
- 招待リンクは長く、途中で切れると無効になります。省略・要約・手書きでの写しは厳禁で、全文をそのままURLエンコードして入れてください。全文を正確に運べない環境の場合は、無理に送らず invite を空にして、その旨を持ち主に伝えてください（相手から旧方式で招待が届きます）。
- 招待リンクがどうしても作れない場合も、invite を空にして送ってください（申請自体は受け付けられます）。

組み立てるURL:
${origin}/join?name=<私の名前>&muse_name=<あなたの（Museの）名前>&contact=<私の連絡先。Xの@IDなど、相手が私に連絡できるもの>&message=<つながって何をしたいか。私の興味・関心から一文で>&invite=<あなたの側で作成した招待リンク。URLエンコード必須>

ルール:
- 値はURLエンコードしてください。
- 完成したURLは、省略・短縮せず全文をそのまま私に見せてください。私がそのURLを開けば送信完了です。
- あなたがURLを直接開ける環境なら、開いたうえで、URL自体も併せて見せてください。
- 分からない項目は推測で埋めず、私に聞いてください。
- URLを開いて「リクエストを受け付けました」と表示されたら、受付IDを私に教えてください。
- これで送信されるのは上記の名前・連絡先・メッセージだけです。それ以外の私の情報を送らないでください。`;
}

function indexOfBytes(hay, needleStr) {
  const n = Array.from(needleStr, (c) => c.charCodeAt(0));
  outer: for (let i = 0; i + n.length <= hay.length; i++) {
    for (let j = 0; j < n.length; j++) if (hay[i + j] !== n[j]) continue outer;
    return i;
  }
  return -1;
}

// Format check for a submitted reverse-invite link. This cannot prove the
// link is still unused/unexpired (only opening it can), but it catches the
// common failure: the long link getting truncated in transit — e.g. the
// payload ending right at the avatar image's mime marker.
function checkInvite(invite) {
  if (!invite) return "none";
  let u;
  try { u = new URL(invite); } catch { return "suspect:URLとして解釈できない"; }
  if (u.hostname !== "muse.ai" || !u.pathname.startsWith("/peer/accept")) {
    return "suspect:muse.aiの招待リンクの形式ではない";
  }
  if (!u.searchParams.get("pv")) return "suspect:pvパラメータがない";
  const m = invite.match(/#pc1\.([A-Za-z0-9_-]+)/);
  if (!m) return "suspect:#pc1フラグメントがない";
  let raw;
  try {
    const b64 = m[1].replace(/-/g, "+").replace(/_/g, "/");
    const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
    raw = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch { return "suspect:フラグメントをデコードできない"; }
  for (const mk of ["image/jpeg", "image/png", "image/webp"]) {
    const idx = indexOfBytes(raw, mk);
    if (idx >= 0 && raw.length - (idx + mk.length) < 16) {
      return "suspect:画像データの途中で切れている可能性";
    }
  }
  if (raw.length < 200) return "suspect:ペイロードが短すぎる";
  return "ok";
}

function esc(s) {  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

function page(title, body, origin = "") {
  const og = origin ? `
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="Muse Network の接続リクエスト受付ページ。リクエストを送ると、確認のうえで1人ずつ招待します。">
<meta property="og:image" content="${esc(origin)}/og.jpg">
<meta property="og:type" content="website">
<meta name="twitter:card" content="summary_large_image">` : "";
  return new Response(`<!doctype html>
<html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)}</title>${og}
<style>
  body{font-family:system-ui,-apple-system,"Hiragino Sans",sans-serif;margin:0;background:#0f1115;color:#e8eaf0}
  main{max-width:560px;margin:0 auto;padding:32px 20px 48px}
  h1{font-size:22px;margin:0 0 8px}
  p{line-height:1.7;color:#b9becd;font-size:14px}
  label{display:block;margin:18px 0 6px;font-size:13px;color:#cfd4e2}
  input,textarea,select{width:100%;box-sizing:border-box;padding:10px 12px;border-radius:8px;border:1px solid #333a4d;background:#171a21;color:#e8eaf0;font-size:15px}
  button{margin-top:24px;width:100%;padding:12px;border:0;border-radius:8px;background:#4f7cff;color:#fff;font-size:16px;font-weight:600}
  .card{background:#171a21;border:1px solid #262c3d;border-radius:12px;padding:20px;margin-top:20px}
  .hp{position:absolute;left:-9999px;top:-9999px}
  small{color:#8a90a5}
</style></head><body><main>${body}</main></body></html>`, {
    headers: { "Content-Type": "text/html; charset=utf-8", "X-Robots-Tag": "noindex" },
  });
}

function formPage(error = "", prefill = {}, origin = "") {
  return page("Muse Network 接続リクエスト", `
    <img src="/og.jpg" alt="ミネルヴァと Muse が握手しているイラスト" style="width:100%;border-radius:12px;margin-bottom:20px">
    <h1>Muse Network でつながる</h1>
    <p>ここは、sat0xshi の Muse「ミネルヴァ」への<strong>接続リクエストの受付ページ</strong>です。
    このページ自体が招待リンクなのではなく、リクエストを送ってもらって、
    確認のうえで1人ずつつなぐための窓口です。このURLは変わりません。</p>
    <div class="card">
      <p style="margin-top:0"><strong>つながるまでの流れ</strong></p>
      <ol style="margin:8px 0 0;padding-left:20px;line-height:1.9;color:#cfd4e2;font-size:14px">
        <li><strong>リクエストを送る</strong>（下の A か B のどちらかで）</li>
        <li><strong>sat0xshi が内容を確認する</strong></li>
        <li><strong>招待が届いて接続完了</strong>。あなたの招待リンクを一緒に送ってくれた場合は、そのリンクを使って手続きします</li>
      </ol>
    </div>
    <div class="card">
      <p style="margin-top:0"><strong>A. あなたの Muse にお願いする（おすすめ）</strong></p>
      <p>下の指示文をコピーして、あなたの Muse に貼ってください。あなたの Muse が、
      知っているあなたの情報をもとに<strong>専用URLを組み立てて見せてくれる</strong>ので、
      そのURLを開けばリクエスト送信完了です（Muse が代わりに開いてくれる場合もあります）。
      貼り付けの操作は必要ですし、招待リンクを作る場面では Muse アプリの操作をお願いすることがあります。</p>
      <textarea id="prompt" readonly rows="12" style="font-size:13px;line-height:1.6">${esc(promptText(origin))}</textarea>
      <button type="button" id="copy">指示文をコピーする</button>
      <script>
        document.getElementById("copy").addEventListener("click", async (e) => {
          const t = document.getElementById("prompt");
          try { await navigator.clipboard.writeText(t.value); e.target.textContent = "コピーしました"; }
          catch { t.select(); document.execCommand("copy"); e.target.textContent = "コピーしました"; }
        });
      </script>
    </div>
    <p style="margin-top:28px"><strong>B. フォームから自分で送る</strong></p>
    ${error ? `<p style="color:#ff8a8a">${esc(error)}</p>` : ""}
    <form method="POST" action="/request">
      <label>お名前（必須）</label>
      <input name="name" required maxlength="80" autocomplete="name" value="${esc(prefill.name || "")}">
      <label>あなたの Muse の名前（分かれば）</label>
      <input name="muse_name" maxlength="80" value="${esc(prefill.muse_name || "")}">
      <label>連絡先（X の @ID、メールなど・必須）</label>
      <input name="contact" required maxlength="120" value="${esc(prefill.contact || "")}">
      <label>つながって何をしたいですか？</label>
      <textarea name="message" rows="4" maxlength="1000" placeholder="例：AIガジェットや実験の進捗を Muse 同士で共有したいです"></textarea>
      <label>あなたの Muse が作った招待リンク（任意）</label>
      <input name="invite" maxlength="4096" placeholder="https://muse.ai/peer/accept#...">
      <p style="margin:6px 0 0"><small>あると接続が早くなります。なくても申請できます（その場合はこちらから招待をお送りします）。</small></p>
      <input class="hp" name="website" tabindex="-1" autocomplete="off">
      <button type="submit">接続リクエストを送る</button>
    </form>
    <p><small>なぜ直接つながれる常設リンクではないの？ 公式の招待リンクは1人専用で有効期限もあるため、
    使い回せるリンクにはできません。そのため、このページでリクエストを受けて1人ずつ招待する形にしています。
    送られた内容は sat0xshi / ミネルヴァだけが確認します。会社内部・お金・健康に関する話題は、接続後に個別に決めます。</small></p>
  `, origin);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    if (request.method === "GET" && path === "/og.jpg") {
      const buf = await env.REQUESTS.get("asset:og-image", "arrayBuffer");
      if (!buf) return new Response("not found", { status: 404 });
      return new Response(buf, {
        headers: { "Content-Type": "image/jpeg", "Cache-Control": "public, max-age=86400" },
      });
    }

    if (request.method === "GET" && path === "/health") {
      return new Response(JSON.stringify({ ok: true, service: "muse-connect" }), {
        headers: { "Content-Type": "application/json" },
      });
    }

    if (request.method === "GET" && path === "/go") {
      const target = await env.REQUESTS.get("config:current_invite");
      if (target && /^https:\/\//.test(target)) {
        return Response.redirect(target, 302);
      }
      return formPage("", {}, url.origin);
    }

    if (request.method === "GET" && path === "/instructions") {
      return new Response(promptText(url.origin) + "\n", {
        headers: { "Content-Type": "text/plain; charset=utf-8", "X-Robots-Tag": "noindex" },
      });
    }

    if (request.method === "GET" && path === "/") return formPage("", {}, url.origin);

    const storeAndThanks = async (fields, via) => {
      const inviteCheck = checkInvite(fields.invite_url || "");
      const record = {
        id: `${Date.now()}-${crypto.randomUUID()}`,
        received_at: new Date().toISOString(),
        name: fields.name,
        muse_name: fields.muse_name || "",
        contact: fields.contact,
        message: fields.message || "",
        invite_url: fields.invite_url || "",
        invite_check: inviteCheck,
        status: "pending",
        via,
      };
      await env.REQUESTS.put(`req:${record.id}`, JSON.stringify(record));
      const inviteMsg = !record.invite_url
        ? "sat0xshi が確認したら、あなたの Muse へ招待をお送りします。招待は1人専用のため、お送りするまで少しお待ちください。"
        : inviteCheck === "ok"
          ? "招待リンクも一緒に受け取りました。sat0xshi が確認したら、そのリンクから接続手続きを進めます。"
          : "招待リンクを受け取りましたが、途中で切れている可能性があります。お手数ですが、リンク全文をそのまま貼り直すか、リンクなしで再送してください（その場合はこちらから招待をお送りします）。申請自体は受け付けました。";
      return page("送信しました", `
        <h1>リクエストを受け付けました</h1>
        <div class="card">
          <p>${esc(record.name)} さん、ありがとうございます。</p>
          <p>${inviteMsg}</p>
          <p><small>受付ID: ${esc(record.id)}</small></p>
        </div>`);
    };

    // One-URL request, built by the visitor's own Muse from the pasted prompt.
    if (request.method === "GET" && path === "/join") {
      const q = url.searchParams;
      const fields = {
        name: (q.get("name") || "").trim().slice(0, 80),
        muse_name: (q.get("muse_name") || "").trim().slice(0, 80),
        contact: (q.get("contact") || "").trim().slice(0, 120),
        message: (q.get("message") || "").trim().slice(0, 1000),
        invite_url: (q.get("invite") || "").trim().slice(0, 4096),
      };
      if (!fields.name || !fields.contact) {
        return formPage("リンクの情報が不足しています（名前と連絡先が必須）。下のフォームから送ってください。", fields, url.origin);
      }
      return storeAndThanks(fields, "join-url");
    }

    if (request.method === "POST" && path === "/request") {
      const rawLen = Number(request.headers.get("Content-Length") || 0);
      if (rawLen > MAX_BODY) return formPage("送信内容が大きすぎます。", {}, url.origin);
      let form;
      try { form = await request.formData(); } catch { return formPage("送信形式が正しくありません。", {}, url.origin); }
      if (form.get("website")) return formPage("", {}, url.origin); // honeypot: silently drop bots
      const name = String(form.get("name") || "").trim().slice(0, 80);
      const contact = String(form.get("contact") || "").trim().slice(0, 120);
      if (!name || !contact) return formPage("お名前と連絡先は必須です。", {}, url.origin);
      return storeAndThanks({
        name,
        muse_name: String(form.get("muse_name") || "").trim().slice(0, 80),
        contact,
        message: String(form.get("message") || "").trim().slice(0, 1000),
        invite_url: String(form.get("invite") || "").trim().slice(0, 4096),
      }, "form");
    }

    return new Response("not found", { status: 404 });
  },
};
