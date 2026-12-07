// ききじょうず道場：AI 中継用 Cloudflare Worker（Gemini / Claude 両対応）
// ・APIキーは Cloudflare の「シークレット」に入れる（このファイルには書かない）
// ・混み合い・回数制限のエラーは、待ってから自動でやり直す。だめなら別のモデルに切り替える
//
// 設定する値（Cloudflare の Settings → Variables and Secrets）
//   GEMINI_API_KEY     （シークレット・必須）Google AI Studio の APIキー
//   ALLOWED_ORIGIN     （任意）使ってよいページの住所。例 https://kitkatsuzo.github.io
//   MODEL_FAST         （任意）会話・ヒント用。初期値 gemini-3.5-flash-lite
//   MODEL_SMART        （任意）採点用。初期値 gemini-3.8-flash
//   DAILY_LIMIT / LIMIT_KV（任意）1日の上限回数。未設定なら上限なし
//   ※ Claude を使いたいときは PROVIDER=anthropic と ANTHROPIC_API_KEY を設定

const FALLBACK = {
  gemini: ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-3.8-flash"],
  anthropic: ["claude-haiku-5-5", "claude-sonnet-5-5"],
};
const RETRY_STATUS = new Set([408, 429, 500, 502, 503, 504, 529]);
const WAITS = [1000, 2500, 5000]; // 1モデルあたり最大4回（初回＋3回）

export default {
  async fetch(req, env) {
    const origin = req.headers.get("Origin") || "";
    const allowed = (env.ALLOWED_ORIGIN || "").split(",").map((s) => s.trim()).filter(Boolean);
    const okOrigin = allowed.length === 0 || allowed.includes(origin);
    const cors = {
      "Access-Control-Allow-Origin": okOrigin ? origin || "*" : "null",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Vary": "Origin",
    };
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405, cors);
    if (!okOrigin) return json({ error: "origin_not_allowed" }, 403, cors);

    const provider = env.PROVIDER === "anthropic" ? "anthropic" : "gemini";
    const key = provider === "anthropic" ? env.ANTHROPIC_API_KEY : env.GEMINI_API_KEY;
    if (!key) return json({ error: "no_api_key" }, 500, cors);

    let body;
    try { body = await req.json(); } catch { return json({ error: "bad_json" }, 400, cors); }
    const prompt = String(body.prompt || "");
    if (!prompt || prompt.length > 40000) return json({ error: "bad_prompt" }, 400, cors);
    const smart = body.tier === "complex";

    if (env.LIMIT_KV && env.DAILY_LIMIT) {
      const day = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
      const k = "count:" + day;
      const n = parseInt((await env.LIMIT_KV.get(k)) || "0", 10);
      if (n >= parseInt(env.DAILY_LIMIT, 10)) return json({ error: "daily_limit" }, 429, cors);
      await env.LIMIT_KV.put(k, String(n + 1), { expirationTtl: 172800 });
    }

    // 使うモデルの順番：指定のモデル → 予備のモデル
    const first = provider === "anthropic"
      ? (smart ? env.MODEL_SMART || "claude-sonnet-5-5" : env.MODEL_FAST || "claude-haiku-5-5")
      : (smart ? env.MODEL_SMART || "gemini-3.8-flash" : env.MODEL_FAST || "gemini-3.5-flash-lite");
    const models = [first, ...FALLBACK[provider].filter((m) => m !== first)];

    let last = { status: 0, detail: "" };
    for (const model of models) {
      for (let i = 0; i <= WAITS.length; i++) {
        const r = await callModel(provider, key, model, prompt, smart);
        if (r.ok) return json({ text: r.text, model }, 200, cors);
        last = r;
        console.log("AI error", provider, model, r.status, (r.detail || "").slice(0, 300));
        if (r.status === 404 || r.status === 400) break; // モデル名が使えない等 → 次のモデルへ
        if (!RETRY_STATUS.has(r.status)) break;
        if (i < WAITS.length) await sleep(Math.min(r.retryAfter || WAITS[i], 8000));
      }
    }
    return json({ error: "upstream", status: last.status }, 502, cors);
  },
};

async function callModel(provider, key, model, prompt, smart) {
  try {
    let res;
    if (provider === "anthropic") {
      res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
        body: JSON.stringify({ model, max_tokens: smart ? 3000 : 1200, messages: [{ role: "user", content: prompt }] }),
      });
    } else {
      res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
        method: "POST",
        headers: { "x-goog-api-key": key, "content-type": "application/json" },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: { maxOutputTokens: smart ? 4096 : 2048, responseMimeType: "application/json", temperature: 0.9 },
        }),
      });
    }
    const ra = parseFloat(res.headers.get("retry-after") || "");
    if (!res.ok) return { ok: false, status: res.status, retryAfter: ra > 0 ? ra * 1000 : 0, detail: await res.text().catch(() => "") };
    const d = await res.json();
    const text = provider === "anthropic"
      ? (d.content || []).filter((c) => c.type === "text").map((c) => c.text).join("")
      : ((d.candidates && d.candidates[0] && d.candidates[0].content && d.candidates[0].content.parts) || [])
          .filter((p) => !p.thought).map((p) => p.text || "").join("");
    if (!text.trim()) return { ok: false, status: 503, detail: "empty" }; // 空の返事もやり直し
    return { ok: true, text };
  } catch (e) {
    return { ok: false, status: 503, detail: String(e) }; // 通信エラーもやり直し
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function json(obj, status, headers) {
  return new Response(JSON.stringify(obj), { status, headers: { ...headers, "Content-Type": "application/json; charset=utf-8" } });
}
