const express = require("express");
const fs = require("fs");
const path = require("path");

const SECRET = process.env.WEBHOOK_SECRET || "demo-secret";
const CRM_KEY = process.env.CRM_API_KEY || "demo-crm-key";
const ADMIN_KEY = process.env.ADMIN_KEY || "demo-admin-key";
const STAGES = ["new", "qualified", "demo", "closed"];
const STOP = new Set(["the","a","an","is","are","to","of","on","in","and","you","your","our","we","i","my","me","can","do","what","how","at","for","with","this","it"]);

const app = express();
app.use(express.json());

// Protects admin/debug endpoints with a shared API key
function requireAdmin(req, res, next) {
  if (req.get("x-api-key") !== ADMIN_KEY) return res.status(401).json({ error: "invalid api key" });
  next();
}

// ---------- In-memory storage (swap for MySQL/Postgres later) ----------
const leads = new Map();            // phone -> lead
let nextId = 1;
const messages = [];                // processed chats
const seenEvents = new Set();       // idempotency
const queue = [];
const deadLetters = [];
const crmContacts = new Map();      // mock CRM storage
let crmDown = false;                // toggle to demo retries
const faq = fs.readFileSync(path.join(__dirname, "faq.txt"), "utf8").split("\n").filter(Boolean);

// ---------- 1. REST API: leads ----------
app.get("/health", (req, res) => res.json({ status: "ok" }));

app.post("/leads", (req, res) => {
  const { name, phone } = req.body;
  if (!name || !phone) return res.status(400).json({ error: "name and phone are required" });
  if (leads.has(phone)) return res.status(409).json({ error: "lead with this phone already exists" });
  const lead = { id: nextId++, name, phone, stage: "new", createdAt: new Date().toISOString() };
  leads.set(phone, lead);
  res.status(201).json(lead);
});

app.get("/leads", (req, res) => {
  const all = [...leads.values()];
  res.json(req.query.stage ? all.filter((l) => l.stage === req.query.stage) : all);
});

app.get("/leads/:id", (req, res) => {
  const lead = [...leads.values()].find((l) => l.id === Number(req.params.id));
  if (!lead) return res.status(404).json({ error: "lead not found" });
  res.json(lead);
});

app.put("/leads/:id", (req, res) => {
  const lead = [...leads.values()].find((l) => l.id === Number(req.params.id));
  if (!lead) return res.status(404).json({ error: "lead not found" });
  if (req.body.stage && !STAGES.includes(req.body.stage)) return res.status(400).json({ error: `stage must be one of ${STAGES.join(", ")}` });
  Object.assign(lead, { name: req.body.name ?? lead.name, stage: req.body.stage ?? lead.stage });
  res.json(lead);
});

app.delete("/leads/:id", (req, res) => {
  const lead = [...leads.values()].find((l) => l.id === Number(req.params.id));
  if (!lead) return res.status(404).json({ error: "lead not found" });
  leads.delete(lead.phone);
  res.status(204).end();
});

// ---------- 2. Webhook: receive WhatsApp-style events ----------
app.post("/webhook", (req, res) => {
  if (req.get("x-webhook-secret") !== SECRET) return res.status(401).json({ error: "invalid secret" });
  const { eventId, from, text } = req.body;
  if (!eventId || !from || !text) return res.status(400).json({ error: "eventId, from and text are required" });
  if (seenEvents.has(eventId)) return res.status(200).json({ status: "duplicate_ignored" });
  seenEvents.add(eventId);
  queue.push({ eventId, from, text, attempts: 0 });
  res.status(202).json({ status: "queued" }); // reply fast, work in background
});

// ---------- 3. Bot: rules + FAQ retrieval (RAG-lite, no LLM) ----------
function words(s) {
  return s.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(" ").filter((w) => w && !STOP.has(w));
}

function botReply(text) {
  const t = text.toLowerCase();
  if (/\b(hi|hello|hey)\b/.test(t)) return { reply: "Hello! How can we help you today?", source: "rule" };
  const q = new Set(words(text));
  let best = { score: 0, line: null };
  for (const line of faq) {
    const score = words(line).filter((w) => q.has(w)).length;
    if (score > best.score) best = { score, line };
  }
  if (best.score >= 2) return { reply: best.line, source: "faq" };
  return { reply: "I will connect you with a team member who can help.", source: "handoff" }; // NOT_FOUND: never guess
}

function upsertLead(phone, text) {
  let lead = leads.get(phone);
  if (!lead) {
    lead = { id: nextId++, name: "WhatsApp user", phone, stage: "new", createdAt: new Date().toISOString() };
    leads.set(phone, lead);
  }
  if (lead.stage === "new" && /(price|cost|book|appointment|demo)/i.test(text)) lead.stage = "qualified";
  return lead;
}

// ---------- 4. Third-party API call: sync lead to CRM (with timeout + errors) ----------
async function syncToCrm(lead) {
  const url = process.env.CRM_URL || `http://localhost:${app.locals.port}/mock-crm/contacts`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 3000);
  try {
    const r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${CRM_KEY}` },
      body: JSON.stringify(lead),
      signal: ctrl.signal,
    });
    if (!r.ok) throw new Error(`CRM responded ${r.status}`);
  } finally {
    clearTimeout(timer);
  }
}

// ---------- Mock CRM (stands in for HubSpot/Salesforce) ----------
app.post("/mock-crm/contacts", (req, res) => {
  if (req.get("authorization") !== `Bearer ${CRM_KEY}`) return res.status(401).json({ error: "bad api key" });
  if (crmDown) return res.status(503).json({ error: "CRM unavailable" });
  crmContacts.set(req.body.phone, req.body); // upsert by phone = no duplicates
  res.status(200).json({ status: "synced" });
});
app.get("/mock-crm/contacts", (req, res) => res.json([...crmContacts.values()]));
app.post("/mock-crm/outage", requireAdmin, (req, res) => { crmDown = Boolean(req.body.down); res.json({ crmDown }); });

// ---------- Background worker: retry with exponential backoff ----------
let busy = false;
async function tick() {
  if (busy) return;
  const job = queue.shift();
  if (!job) return;
  busy = true;
  try {
    const lead = upsertLead(job.from, job.text);
    const { reply, source } = botReply(job.text);
    await syncToCrm(lead);
    messages.push({ eventId: job.eventId, from: job.from, text: job.text, reply, source, stage: lead.stage, attempts: job.attempts + 1 });
  } catch (err) {
    job.attempts += 1;
    if (job.attempts >= 3) deadLetters.push({ ...job, error: err.message });
    else setTimeout(() => queue.push(job), 2 ** job.attempts * 500).unref();
  } finally {
    busy = false;
  }
}
setInterval(tick, 200).unref();

app.get("/messages", requireAdmin, (req, res) => res.json(messages));
app.get("/stats", requireAdmin, (req, res) =>
  res.json({ processed: messages.length, queued: queue.length, failed: deadLetters.length, unique_events: seenEvents.size, leads: leads.size })
);

function start(port = process.env.PORT || 3000) {
  const server = app.listen(port, () => {
    app.locals.port = server.address().port;
    console.log(`Server running on port ${app.locals.port}`);
  });
  return server;
}
if (require.main === module) start();
module.exports = { app, start };