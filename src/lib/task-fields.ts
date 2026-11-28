import "server-only";
import { database, RequestError } from "./auth/server";
import { outputFields, type OutputFields } from "./kpi-fields";
import {
  TASK_STATUSES,
  TASK_PRIORITIES,
  type ChecklistItem,
  type TaskBrief,
} from "./tasks";

// Kiểm tra dữ liệu công việc dùng chung cho /api/tasks và API tích hợp Marketing OS.
export const isId = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
export interface Fields extends OutputFields {
  channel_id?: string | null;
  channel_ids?: string[];
  title?: string;
  description?: string;
  assignee_id?: string;
  due_at?: string | null;
  status?: string;
  priority?: string;
  checklist?: ChecklistItem[];
  brief?: TaskBrief;
}
export const BRIEF_FIELDS = ["content_pillar","content_format","cta","website_url","primary_keyword","slug","outbound_links","content_direction","notes"] as const;
export function fields(body: unknown, partial = false): Fields {
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw new RequestError("Thông tin công việc không hợp lệ.");
  const input = body as Record<string, unknown>,
    output: Fields = {};
  if (
    Object.keys(input).some(
      (key) =>
        ![
          "id",
          "kpi_id",
          "output_type",
          "planned_quantity",
          "delivered_quantity",
          "delivered_on",
          "channel_id",
          "channel_ids",
          "title",
          "description",
          "assignee_id",
          "due_at",
          "status",
          "priority",
          "checklist",
          "brief",
        ].includes(key),
    )
  )
    throw new RequestError("Có trường dữ liệu không được hỗ trợ.");
  if ("channel_id" in input) {
    if (input.channel_id !== null && !isId(input.channel_id))
      throw new RequestError("Kênh không hợp lệ.");
    output.channel_id = input.channel_id as string | null;
  }
  if ("channel_ids" in input) {
    if (
      !Array.isArray(input.channel_ids) ||
      input.channel_ids.length > 20 ||
      input.channel_ids.some((id) => !isId(id)) ||
      new Set(input.channel_ids).size !== input.channel_ids.length
    )
      throw new RequestError("Danh sách kênh không hợp lệ (tối đa 20 kênh).");
    output.channel_ids = input.channel_ids as string[];
    output.channel_id = output.channel_ids[0] ?? null;
  }
  if (!partial || "title" in input) {
    if (
      typeof input.title !== "string" ||
      !input.title.trim() ||
      input.title.trim().length > 200
    )
      throw new RequestError("Tên công việc cần từ 1 đến 200 ký tự.");
    output.title = input.title.trim();
  }
  if (!partial || "assignee_id" in input) {
    if (!isId(input.assignee_id))
      throw new RequestError("Chọn người thực hiện hợp lệ.");
    output.assignee_id = input.assignee_id;
  }
  if ("description" in input) {
    if (
      typeof input.description !== "string" ||
      input.description.length > 10000
    )
      throw new RequestError("Mô tả tối đa 10.000 ký tự.");
    output.description = input.description.trim();
  }
  if ("status" in input) {
    if (
      typeof input.status !== "string" ||
      !Object.hasOwn(TASK_STATUSES, input.status)
    )
      throw new RequestError("Trạng thái không hợp lệ.");
    output.status = input.status;
  }
  if ("priority" in input) {
    if (
      typeof input.priority !== "string" ||
      !Object.hasOwn(TASK_PRIORITIES, input.priority)
    )
      throw new RequestError("Độ ưu tiên không hợp lệ.");
    output.priority = input.priority;
  }
  if ("due_at" in input) {
    if (input.due_at === null || input.due_at === "") output.due_at = null;
    else {
      if (
        typeof input.due_at !== "string" ||
        !Number.isFinite(Date.parse(input.due_at))
      )
        throw new RequestError("Hạn hoàn thành không hợp lệ.");
      output.due_at = new Date(input.due_at).toISOString();
    }
  }
  if ("checklist" in input) {
    if (!Array.isArray(input.checklist) || input.checklist.length > 30)
      throw new RequestError("Tối đa 30 mục checklist.");
    output.checklist = input.checklist.map((item) => {
      if (
        !item ||
        !isId(item.id) ||
        typeof item.title !== "string" ||
        !item.title.trim() ||
        item.title.length > 200 ||
        typeof item.done !== "boolean"
      )
        throw new RequestError("Mục checklist không hợp lệ.");
      return { id: item.id, title: item.title.trim(), done: item.done };
    });
    if (
      new Set(output.checklist.map((item) => item.id)).size !==
      output.checklist.length
    )
      throw new RequestError("Checklist chứa mã mục bị trùng.");
  }
  if ("brief" in input) {
    if (!input.brief || typeof input.brief !== "object" || Array.isArray(input.brief))
      throw new RequestError("Yêu cầu công việc không hợp lệ.");
    const briefInput = input.brief as Record<string, unknown>;
    if (Object.keys(briefInput).some((key) => !BRIEF_FIELDS.includes(key as (typeof BRIEF_FIELDS)[number])))
      throw new RequestError("Yêu cầu công việc có trường không được hỗ trợ.");
    const brief: TaskBrief = {};
    for (const key of BRIEF_FIELDS) {
      const value = briefInput[key];
      if (value === undefined) continue;
      if (typeof value !== "string" || value.length > (key === "slug" ? 200 : 3000))
        throw new RequestError("Mỗi yêu cầu công việc tối đa 3.000 ký tự; slug tối đa 200 ký tự.");
      const clean = value.trim();
      if (clean) brief[key] = clean;
    }
    output.brief = brief;
  }
  Object.assign(output, outputFields(input));
  if (partial && !Object.keys(output).length)
    throw new RequestError("Chưa có thay đổi cần lưu.");
  return output;
}
export async function validateBrief(data: Fields) {
  if (!data.output_type || !data.brief) return;
  const brief = data.brief;
  if (["video","short_video","story"].includes(data.output_type) && !brief.content_direction)
    throw new RequestError("Video cần có định hướng nội dung.");
  if (data.output_type === "other" && !brief.notes)
    throw new RequestError("Công việc khác cần ghi chú rõ việc phải làm.");
  if (data.output_type !== "post" || !data.channel_ids?.length) return;
  const rows = await database()`SELECT c.platform FROM app_social_channels c JOIN jsonb_array_elements_text(${JSON.stringify(data.channel_ids)}::jsonb) x(id) ON c.id=x.id::uuid`;
  const platforms = new Set(rows.map((row) => row.platform));
  if (platforms.has("facebook") && (!brief.content_pillar || !brief.content_format))
    throw new RequestError("Bài Facebook cần tuyến nội dung và định dạng nội dung.");
  if (platforms.has("website") && (!brief.primary_keyword || !brief.slug))
    throw new RequestError("Bài Website cần từ khóa chính và slug.");
}
