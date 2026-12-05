// Vercel serverless function: turns a plain-English job request into a structured proposal using Groq.
// The model only PROPOSES. The page validates every field against hard limits before anything is created,
// and the smart contract enforces payment. Set GROQ_API_KEY in the Vercel project settings (never in the repo).
const SYSTEM = [
  "You are Luna, a contracting agent. Convert the user's request into ONE JSON object and output only that JSON.",
  'Schema: {"provider": string (a 0x address or a known contact name, else empty string), "milestones": [{"title": string, "amount": number (USD₮), "dueDays": integer, "template": "logoPack"|"demoCards"|"none"}], "summary": string (one friendly sentence), "clarify": string or null}',
  'Known contacts: ["tochi"]. Use template logoPack for a logo pack deliverable, demoCards for three 1600x900 demo cards, otherwise "none".',
  "Split a single total across milestones if the request implies several deliverables. Never invent addresses, names or amounts.",
  'If the provider or the budget is missing, set "clarify" to ONE short question asking for what is missing and use an empty milestones array. Otherwise clarify is null.',
].join("\n");

const hits = new Map(); // best-effort per-instance rate limit: 20 requests per minute per IP

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "GET") return res.status(200).json({ enabled: Boolean(process.env.GROQ_API_KEY) });
  if (req.method !== "POST") return res.status(405).json({ error: "method not allowed" });

  const key = process.env.GROQ_API_KEY;
  if (!key) return res.status(503).json({ error: "AI is not configured" });

  const origin = req.headers.origin;
  if (origin) { try { if (new URL(origin).host !== req.headers.host) return res.status(403).json({ error: "forbidden" }); } catch (e) { return res.status(403).json({ error: "forbidden" }); } }

  const ip = String(req.headers["x-forwarded-for"] || "anon").split(",")[0].trim(), now = Date.now();
  const recent = (hits.get(ip) || []).filter((t) => now - t < 60000);
  if (recent.length >= 20) return res.status(429).json({ error: "slow down" });
  hits.set(ip, [...recent, now]);

  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch (e) { body = null; } }
  const text = String((body && body.text) || "").trim().slice(0, 500);
  if (!text) return res.status(400).json({ error: "text required" });

  try {
    const r = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: "Bearer " + key, "content-type": "application/json" },
      body: JSON.stringify({
        model: process.env.GROQ_MODEL || "llama-3.3-70b-versatile",
        temperature: 0, max_tokens: 400, response_format: { type: "json_object" },
        messages: [{ role: "system", content: SYSTEM }, { role: "user", content: text }],
      }),
      signal: AbortSignal.timeout(12000),
    });
    if (!r.ok) return res.status(502).json({ error: "upstream " + r.status });
    const data = await r.json();
    const content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
    const plan = JSON.parse(content);
    if (!plan || typeof plan !== "object") throw new Error("bad plan");
    return res.status(200).json({ plan });
  } catch (e) {
    return res.status(502).json({ error: "AI request failed" });
  }
};
