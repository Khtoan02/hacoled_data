import "server-only";
import { database } from "./auth/server";
import type { Member } from "./auth/types";
import { ROLE_POLICIES } from "./security/rbac";
import type { PerformanceTask } from "./performance";

/** Việc dùng để tính hiệu suất, theo phạm vi quyền của người xem (dùng chung cho /api/performance và tích hợp Marketing OS). */
export async function performanceTasks(member: Member) {
  const scope = ROLE_POLICIES[member.role].taskScope;
  const rows = await database()`SELECT t.id,t.title,t.assignee_id,m.name AS assignee_name,t.channel_id,c.name AS channel_name,t.output_type,t.kpi_id,t.status,t.due_at,t.completed_at,t.created_at,to_char(t.delivered_on,'YYYY-MM-DD') AS delivered_on,t.delivered_quantity,t.brief,t.result_text,jsonb_array_length(t.evidence_links)>0 AS has_evidence,
  (SELECT COUNT(*)::int FROM jsonb_array_elements(t.checklist) item WHERE item->>'done'='true') AS checklist_done,jsonb_array_length(t.checklist) AS checklist_total
  FROM app_tasks t JOIN app_members m ON m.id=t.assignee_id LEFT JOIN app_social_channels c ON c.id=t.channel_id WHERE (${scope}='all' OR t.assignee_id=${member.id} OR (${scope}='marketing_team' AND m.role IN ('marketing_staff','marketing_intern')))`;
  return rows as unknown as PerformanceTask[];
}
