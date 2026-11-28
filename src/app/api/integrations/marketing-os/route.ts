/**
 * API tích hợp Marketing OS (27/11/2026)
 * Marketing OS (máy cá nhân của Leader) giao việc vào HacoLED Data và kéo trạng thái về.
 *
 * GET  ?kind=reference          → nhân sự marketing, kênh, loại sản phẩm, KPI tháng hiện tại
 * GET  ?kind=tasks[&ids=a,b]    → việc do Marketing OS giao: trạng thái, kết quả, đánh giá
 * GET  ?kind=activity&month=YYYY-MM → toàn bộ hoạt động tháng (mọi việc, không chỉ việc từ Marketing OS):
 *                                 hiệu suất (cùng cách tính với trang Báo cáo), tiến độ KPI, danh sách việc
 * POST {tasks:[...]} (≤ 50)     → tạo việc; cùng external_id gửi lại trả về việc cũ, không tạo trùng
 *
 * Mọi việc đi qua cùng quy tắc kiểm tra với /api/tasks, tự nối KPI theo hạn,
 * kích hoạt thông báo (trigger DB) và web push như việc tạo trên giao diện.
 */
import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { apiError, database, RequestError } from "../../../../lib/auth/server";
import type { Member } from "../../../../lib/auth/types";
import { requireIntegration } from "../../../../lib/integration-auth";
import { currentMonth, SELECTABLE_OUTPUT_TYPES, validMonth, type Kpi } from "../../../../lib/kpis";
import { scopedKpiData } from "../../../../lib/kpi-data";
import { summarizePerformance } from "../../../../lib/performance";
import { performanceTasks } from "../../../../lib/performance-data";
import { schedulePush } from "../../../../lib/push-delivery";
import { fields, validateBrief } from "../../../../lib/task-fields";
import { resolveDeadlineKpi } from "../../../../lib/task-kpi";
import { ensureTaskReviewSchema } from "../../../../lib/task-review-schema";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const SOURCE = "marketing_os";
const MAX_BATCH = 50;
const NO_STORE = { "Cache-Control": "private, no-store" };
const EXTERNAL_ID = /^[A-Za-z0-9._:-]{1,120}$/;
const TASK_KEYS = ["title", "description", "assignee_id", "channel_ids", "due_at", "output_type", "planned_quantity", "brief"];

export async function GET(req: NextRequest) {
  try {
    const actor = await requireIntegration(req);
    const sql = database();
    const kind = req.nextUrl.searchParams.get("kind") ?? "tasks";
    if (kind === "reference") {
      const month = currentMonth();
      const [members, channels, kpis] = await Promise.all([
        sql`SELECT id, name, email, role FROM app_members WHERE active=true AND role IN ('lead_marketing','marketing_manager','marketing_staff','marketing_intern') ORDER BY name, id`,
        sql`SELECT id, name, platform, handle, url FROM app_social_channels WHERE active=true ORDER BY platform, name, id`,
        sql`SELECT k.id, k.assignee_id, k.channel_id, k.output_type, k.target FROM app_kpis k WHERE k.active=true AND k.month=${month + "-01"}::date ORDER BY k.assignee_id, k.channel_id`,
      ]);
      return NextResponse.json(
        {
          month,
          members,
          channels,
          kpis,
          output_types: SELECTABLE_OUTPUT_TYPES.map(([id, v]) => ({ id, label: v.label, unit: v.unit })),
        },
        { headers: NO_STORE },
      );
    }
    if (kind === "activity") return NextResponse.json(await activity(req, actor), { headers: NO_STORE });
    if (kind !== "tasks") throw new RequestError("Loại dữ liệu không hợp lệ.");
    await ensureTaskReviewSchema();
    const idsParam = req.nextUrl.searchParams.get("ids");
    const ids = idsParam ? idsParam.split(",").map((v) => v.trim()).filter(Boolean) : null;
    if (ids && (ids.length > 500 || ids.some((v) => !EXTERNAL_ID.test(v))))
      throw new RequestError("Danh sách mã gốc không hợp lệ (tối đa 500).");
    const tasks = await sql`SELECT t.id, t.external_id, t.title, t.status, t.due_at, t.created_at, t.updated_at, t.completed_at,
        t.result_text, t.evidence_links, t.output_type, t.planned_quantity, t.delivered_quantity, t.kpi_id,
        t.review_status, t.review_comment, t.reviewer_name, t.reviewed_at,
        t.assignee_id, m.name AS assignee_name, c.name AS channel_name, c.platform AS channel_platform
      FROM app_tasks t JOIN app_members m ON m.id=t.assignee_id LEFT JOIN app_social_channels c ON c.id=t.channel_id
      WHERE t.external_source=${SOURCE}
        AND (${ids ? JSON.stringify(ids) : null}::jsonb IS NULL OR t.external_id IN (SELECT jsonb_array_elements_text(${ids ? JSON.stringify(ids) : null}::jsonb)))
      ORDER BY t.created_at DESC LIMIT 1000`;
    const found = new Set(tasks.map((t) => t.external_id));
    return NextResponse.json(
      {
        origin: req.nextUrl.origin,
        tasks,
        missing: ids ? ids.filter((id) => !found.has(id)) : [],
        at: new Date().toISOString(),
      },
      { headers: NO_STORE },
    );
  } catch (error) {
    return apiError(error);
  }
}

/** Hoạt động một tháng, nhìn bằng quyền của tài khoản đứng tên (Leader/Giám đốc → toàn bộ). */
async function activity(req: NextRequest, actor: Member) {
  const month = req.nextUrl.searchParams.get("month") || currentMonth();
  if (!validMonth(month)) throw new RequestError("Tháng không hợp lệ (YYYY-MM).");
  await ensureTaskReviewSchema();
  const start = `${month}-01`;
  const [data, perfTasks, tasks] = await Promise.all([
    scopedKpiData(actor, "all"),
    performanceTasks(actor),
    database()`SELECT t.id, t.title, t.status, t.priority, t.output_type, t.planned_quantity, t.delivered_quantity,
        t.due_at, t.created_at, t.completed_at, to_char(t.delivered_on,'YYYY-MM-DD') AS delivered_on,
        t.review_status, t.review_comment, t.reviewer_name, t.reviewed_at, t.external_source, t.external_id,
        left(t.result_text, 600) AS result_text, jsonb_array_length(t.evidence_links)::int AS evidence_count,
        COALESCE(t.brief->>'content_pillar','') AS content_pillar, t.kpi_id IS NOT NULL AS in_kpi,
        m.name AS assignee_name, m.role AS assignee_role, cr.name AS created_by_name, c.name AS channel_name, c.platform AS channel_platform
      FROM app_tasks t JOIN app_members m ON m.id=t.assignee_id JOIN app_members cr ON cr.id=t.created_by
        LEFT JOIN app_social_channels c ON c.id=t.channel_id
      WHERE ((t.due_at AT TIME ZONE 'Asia/Ho_Chi_Minh') >= ${start}::date AND (t.due_at AT TIME ZONE 'Asia/Ho_Chi_Minh') < ${start}::date + interval '1 month')
         OR (COALESCE(t.delivered_on,(t.completed_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date) >= ${start}::date AND COALESCE(t.delivered_on,(t.completed_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date) < ${start}::date + interval '1 month' AND t.status='completed')
         OR (t.due_at IS NULL AND (t.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh') >= ${start}::date AND (t.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh') < ${start}::date + interval '1 month')
      ORDER BY t.due_at NULLS LAST, t.created_at LIMIT 1500`,
  ]);
  const kpis = data.kpis as unknown as Kpi[];
  const performance = summarizePerformance(perfTasks, kpis, month);
  return {
    month,
    origin: req.nextUrl.origin,
    performance,
    kpis: kpis
      .filter((k) => k.month === month && k.active)
      .map((k) => ({
        id: k.id, person: k.assignee_name, channel: k.channel_name, output_type: k.output_type,
        target: k.target, planned: k.planned, delivered: k.delivered, task_count: k.task_count, completed_tasks: k.completed_tasks,
      })),
    tasks,
    truncated: tasks.length >= 1500,
    at: new Date().toISOString(),
  };
}

type Outcome = { external_id: string; ok: boolean; created?: boolean; id?: string; error?: string };

async function createOne(actorId: string, raw: Record<string, unknown>): Promise<Outcome> {
  const externalId = typeof raw.external_id === "string" ? raw.external_id.trim() : "";
  if (!EXTERNAL_ID.test(externalId))
    return { external_id: externalId, ok: false, error: "Mã gốc (external_id) không hợp lệ." };
  const sql = database();
  const existing = await sql`SELECT id FROM app_tasks WHERE external_source=${SOURCE} AND external_id=${externalId}`;
  if (existing.length) return { external_id: externalId, ok: true, created: false, id: existing[0].id };
  try {
    const body: Record<string, unknown> = {};
    for (const key of TASK_KEYS) if (key in raw) body[key] = raw[key];
    if (!body.assignee_id && typeof raw.assignee_email === "string") {
      const found = await sql`SELECT id FROM app_members WHERE lower(email)=${raw.assignee_email.trim().toLowerCase()} AND active=true`;
      if (found.length) body.assignee_id = found[0].id;
    }
    const data = fields(body);
    await validateBrief(data);
    if (data.due_at)
      data.kpi_id = await resolveDeadlineKpi({ assignee_id: data.assignee_id!, channel_id: data.channel_id, output_type: data.output_type, due_at: data.due_at });
    const taskId = randomUUID();
    const channelIds = data.channel_ids ?? [];
    const rows = await sql`WITH input AS (SELECT ${JSON.stringify(channelIds)}::jsonb AS channel_ids),
      saved AS (INSERT INTO app_tasks (id, title, description, brief, assignee_id, created_by, due_at, status, priority, checklist, channel_id, kpi_id, output_type, planned_quantity, delivered_quantity, external_source, external_id)
      SELECT ${taskId}, ${data.title!}, ${data.description ?? ""}, ${JSON.stringify(data.brief ?? {})}::jsonb, m.id, ${actorId}, ${data.due_at ?? null}, 'pending', 'normal', '[]'::jsonb, ${data.channel_id ?? null}::uuid, ${data.kpi_id ?? null}::uuid, ${data.output_type ?? "other"}, ${data.planned_quantity ?? 1}, 0, ${SOURCE}, ${externalId}
      FROM app_members m CROSS JOIN input i WHERE m.id=${data.assignee_id!} AND m.active=true
      AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements_text(i.channel_ids) x WHERE NOT EXISTS(SELECT 1 FROM app_social_channels c WHERE c.id=x::uuid AND c.active=true))
      ON CONFLICT (external_source, external_id) WHERE external_source IS NOT NULL AND external_id IS NOT NULL DO NOTHING
      RETURNING id),
      linked AS (INSERT INTO app_task_channels(task_id,channel_id) SELECT s.id,x::uuid FROM saved s CROSS JOIN input i CROSS JOIN jsonb_array_elements_text(i.channel_ids) x RETURNING task_id)
      SELECT id FROM saved`;
    if (!rows.length) {
      const raced = await sql`SELECT id FROM app_tasks WHERE external_source=${SOURCE} AND external_id=${externalId}`;
      if (raced.length) return { external_id: externalId, ok: true, created: false, id: raced[0].id };
      return { external_id: externalId, ok: false, error: "Nhân sự hoặc kênh không còn hoạt động." };
    }
    return { external_id: externalId, ok: true, created: true, id: rows[0].id };
  } catch (error) {
    if (error instanceof RequestError) return { external_id: externalId, ok: false, error: error.message };
    throw error;
  }
}

export async function POST(req: NextRequest) {
  try {
    const actor = await requireIntegration(req);
    const body = await req.json().catch(() => null);
    const list = body && Array.isArray(body.tasks) ? (body.tasks as unknown[]) : null;
    if (!list || !list.length || list.length > MAX_BATCH)
      throw new RequestError(`Gửi từ 1 đến ${MAX_BATCH} công việc mỗi lần.`);
    const results: Outcome[] = [];
    for (const item of list) {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        results.push({ external_id: "", ok: false, error: "Công việc không hợp lệ." });
        continue;
      }
      results.push(await createOne(actor.id, item as Record<string, unknown>));
    }
    if (results.some((r) => r.created)) schedulePush();
    const origin = req.nextUrl.origin;
    return NextResponse.json(
      { ok: results.every((r) => r.ok), results: results.map((r) => (r.id ? { ...r, url: `${origin}/admin/tasks?task=${r.id}` } : r)) },
      { status: results.some((r) => r.created) ? 201 : 200, headers: NO_STORE },
    );
  } catch (error) {
    return apiError(error);
  }
}
