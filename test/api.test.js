const test = require("node:test");
const assert = require("node:assert");
const { start } = require("../server");

const H = { "Content-Type": "application/json", "x-webhook-secret": "demo-secret" };
let server, base;
test.before(async () => {
  server = start(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://localhost:${server.address().port}`;
});
test.after(() => server.close());

const post = (p, body, h = H) => fetch(base + p, { method: "POST", headers: h, body: JSON.stringify(body) });

test("health works", async () => {
  assert.strictEqual((await fetch(base + "/health")).status, 200);
});
test("create lead returns 201, bad input returns 400", async () => {
  assert.strictEqual((await post("/leads", { name: "Asha", phone: "9876543210" })).status, 201);
  assert.strictEqual((await post("/leads", { name: "No phone" })).status, 400);
});
test("webhook rejects wrong secret", async () => {
  assert.strictEqual((await post("/webhook", {}, { ...H, "x-webhook-secret": "bad" })).status, 401);
});
test("duplicate event is ignored, message is processed and synced to CRM", async () => {
  const ev = { eventId: "t1", from: "9000000001", text: "What time are you open?" };
  assert.strictEqual((await post("/webhook", ev)).status, 202);
  assert.strictEqual((await (await post("/webhook", ev)).json()).status, "duplicate_ignored");
  await new Promise((r) => setTimeout(r, 1200));
  const msgs = await (await fetch(base + "/messages", { headers: { "x-api-key": "demo-admin-key" } })).json();
  assert.strictEqual(msgs.filter((m) => m.eventId === "t1").length, 1);
  const crm = await (await fetch(base + "/mock-crm/contacts")).json();
  assert.ok(crm.some((c) => c.phone === "9000000001"));
});

test("admin endpoints require x-api-key", async () => {
  assert.strictEqual((await fetch(base + "/stats")).status, 401);
  assert.strictEqual((await fetch(base + "/stats", { headers: { "x-api-key": "wrong" } })).status, 401);
  assert.strictEqual((await fetch(base + "/stats", { headers: { "x-api-key": "demo-admin-key" } })).status, 200);
});