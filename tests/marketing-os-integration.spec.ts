import { test, expect } from "@playwright/test";
const baseURL = "http://127.0.0.1:3100";
const ownerPassword = "Test-only-password-2026!";
const token = "isolated-marketing-os-token-0123456789abcdef";

test("Marketing OS assigns tasks idempotently and pulls status back", async ({ playwright }) => {
  const owner = await playwright.request.newContext({ baseURL, extraHTTPHeaders: { Origin: baseURL, "x-real-ip": "198.51.100.160" } });
  const status = await (await owner.get("/api/auth/status")).json();
  if (status.needsSetup)
    expect((await owner.post("/api/auth/setup", { data: { name: "Khánh Toàn", email: "owner@example.test", password: ownerPassword, setupToken: "isolated-test-setup-token" } })).status()).toBe(200);
  else expect((await owner.post("/api/auth/login", { data: { password: ownerPassword } })).status()).toBe(200);
  await owner.post("/api/members", { data: { name: "Nhân viên MOS", email: "mos-staff@mos.test", role: "marketing_staff", password: "Mos-staff-password-2026!" } });
  const channel = await owner.post("/api/social-channels", { data: { name: "Kênh MOS TikTok", platform: "tiktok", url: "https://www.tiktok.com/@mos-test", handle: "@mos-test", notes: "", active: true, access: [] } });
  expect([201, 409]).toContain(channel.status());

  const bot = await playwright.request.newContext({ baseURL, extraHTTPHeaders: { Authorization: `Bearer ${token}` } });
  const anon = await playwright.request.newContext({ baseURL });
  expect((await anon.get("/api/integrations/marketing-os?kind=reference")).status()).toBe(401);
  const wrong = await playwright.request.newContext({ baseURL, extraHTTPHeaders: { Authorization: "Bearer wrong-token-wrong-token-wrong-token" } });
  expect((await wrong.post("/api/integrations/marketing-os", { data: { tasks: [] } })).status()).toBe(401);

  const ref = await (await bot.get("/api/integrations/marketing-os?kind=reference")).json();
  const staff = ref.members.find((m: { email: string }) => m.email === "mos-staff@mos.test");
  const tiktok = ref.channels.find((c: { url: string }) => c.url === "https://www.tiktok.com/@mos-test");
  expect(staff && tiktok).toBeTruthy();
  expect(JSON.stringify(ref)).not.toContain("password");

  const task = {
    external_id: "CNT-TEST-001",
    title: "Dựng video Flamingo P2 165 inch",
    assignee_id: staff.id,
    channel_ids: [tiktok.id],
    due_at: new Date(Date.now() + 3 * 86400000).toISOString(),
    output_type: "short_video",
    planned_quantity: 1,
    brief: { content_direction: "Hook phòng họp VIP, bố cục #01", notes: "Nguồn: Marketing OS · CNT-TEST-001" },
  };
  const bad = { ...task, external_id: "CNT-TEST-BAD", brief: {} };
  const first = await bot.post("/api/integrations/marketing-os", { data: { tasks: [task, bad] } });
  expect(first.status()).toBe(201);
  const firstBody = await first.json();
  expect(firstBody.results[0]).toMatchObject({ ok: true, created: true });
  expect(firstBody.results[1].ok).toBe(false);
  const again = await (await bot.post("/api/integrations/marketing-os", { data: { tasks: [task] } })).json();
  expect(again.results[0]).toMatchObject({ ok: true, created: false, id: firstBody.results[0].id });

  // Nhân sự nhận được việc như việc giao trên giao diện
  const staffApi = await playwright.request.newContext({ baseURL, extraHTTPHeaders: { Origin: baseURL, "x-real-ip": "198.51.100.161" } });
  expect((await staffApi.post("/api/auth/login", { data: { email: "mos-staff@mos.test", password: "Mos-staff-password-2026!" } })).status()).toBe(200);
  const mine = (await (await staffApi.get("/api/tasks")).json()).tasks;
  expect(mine.some((t: { id: string }) => t.id === firstBody.results[0].id)).toBe(true);

  expect((await owner.patch("/api/tasks", { data: { id: firstBody.results[0].id, status: "completed" } })).status()).toBe(200);
  const pulled = await (await bot.get("/api/integrations/marketing-os?kind=tasks&ids=CNT-TEST-001,CNT-GONE")).json();
  expect(pulled.tasks[0]).toMatchObject({ external_id: "CNT-TEST-001", status: "completed", assignee_name: "Nhân viên MOS" });
  expect(pulled.missing).toEqual(["CNT-GONE"]);
});

test("Marketing OS pulls the whole month's activity, not only its own tasks", async ({ playwright }) => {
  const owner = await playwright.request.newContext({ baseURL, extraHTTPHeaders: { Origin: baseURL, "x-real-ip": "198.51.100.162" } });
  const status = await (await owner.get("/api/auth/status")).json();
  if (status.needsSetup)
    expect((await owner.post("/api/auth/setup", { data: { name: "Khánh Toàn", email: "owner@example.test", password: ownerPassword, setupToken: "isolated-test-setup-token" } })).status()).toBe(200);
  else expect((await owner.post("/api/auth/login", { data: { password: ownerPassword } })).status()).toBe(200);
  await owner.post("/api/members", { data: { name: "Nhân viên MOS", email: "mos-staff@mos.test", role: "marketing_staff", password: "Mos-staff-password-2026!" } });
  const bot = await playwright.request.newContext({ baseURL, extraHTTPHeaders: { Authorization: `Bearer ${token}` } });
  const ref = await (await bot.get("/api/integrations/marketing-os?kind=reference")).json();
  const staff = ref.members.find((m: { email: string }) => m.email === "mos-staff@mos.test");

  // Việc giao trực tiếp trên web (không qua Marketing OS), hoàn thành ngay trong tháng
  const created = await owner.post("/api/tasks", { data: { title: "Việc giao trên web cho báo cáo tháng", assignee_id: staff.id, due_at: new Date(Date.now() + 3600000).toISOString(), output_type: "other", planned_quantity: 1, brief: { content_direction: "Tổng hợp số liệu tháng", notes: "Giao trên web" } } });
  expect(created.status()).toBe(201);
  const webId = (await created.json()).id;
  expect((await owner.patch("/api/tasks", { data: { id: webId, status: "completed" } })).status()).toBe(200);

  const month = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit" }).format(new Date());
  const res = await bot.get(`/api/integrations/marketing-os?kind=activity&month=${month}`);
  expect(res.status()).toBe(200);
  const body = await res.json();
  expect(body.month).toBe(month);
  const row = body.tasks.find((t: { id: string }) => t.id === webId);
  expect(row).toMatchObject({ status: "completed", assignee_name: "Nhân viên MOS", external_source: null });
  expect(body.performance.summary.completed).toBeGreaterThanOrEqual(1);
  expect(body.performance.people.some((p: { name: string }) => p.name === "Nhân viên MOS")).toBe(true);
  expect(Array.isArray(body.kpis)).toBe(true);
  const raw = JSON.stringify(body);
  expect(raw).not.toContain("password");
  expect(raw).not.toContain("mos-staff@mos.test");

  expect((await bot.get("/api/integrations/marketing-os?kind=activity&month=2026-13")).status()).toBe(400);
  const anon = await playwright.request.newContext({ baseURL });
  expect((await anon.get(`/api/integrations/marketing-os?kind=activity&month=${month}`)).status()).toBe(401);
});
