import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import type { NextRequest } from "next/server";
import { database, RequestError } from "./auth/server";
import type { Member } from "./auth/types";

/**
 * Xác thực máy-với-máy cho Marketing OS.
 * - MARKETING_OS_TOKEN: khóa bí mật (tối thiểu 32 ký tự), gửi qua "Authorization: Bearer ...".
 * - MARKETING_OS_ACTOR_EMAIL: tài khoản Leader Marketing/Giám đốc đứng tên các việc được giao.
 * Thiếu cấu hình → API tích hợp tắt (503), không bao giờ mở công khai.
 */
const ACTOR_ROLES = new Set(["lead_marketing", "executive"]);
const hash = (v: string) => createHash("sha256").update(v).digest();

export async function requireIntegration(req: NextRequest): Promise<Member> {
  const expected = process.env.MARKETING_OS_TOKEN ?? "";
  const email = (process.env.MARKETING_OS_ACTOR_EMAIL ?? "").trim().toLowerCase();
  if (expected.length < 32 || !email)
    throw new RequestError("Kết nối Marketing OS chưa được cấu hình trên máy chủ.", 503);
  const header = req.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token || !timingSafeEqual(hash(token), hash(expected)))
    throw new RequestError("Khóa kết nối Marketing OS không đúng.", 401);
  const rows = await database()`SELECT id, name, email, role, active, created_at FROM app_members WHERE lower(email)=${email} AND active=true`;
  const actor = rows[0] as Member | undefined;
  if (!actor || !ACTOR_ROLES.has(actor.role))
    throw new RequestError("Tài khoản đứng tên cho Marketing OS phải là Leader Marketing hoặc Giám đốc đang hoạt động.", 503);
  return actor;
}
