import { NextRequest, NextResponse } from "next/server";
import {
  apiError,
  getMember,
  RequestError,
} from "../../../lib/auth/server";
import { ROLE_POLICIES } from "../../../lib/security/rbac";
import { currentMonth, validMonth, type Kpi } from "../../../lib/kpis";
import { scopedKpiData } from "../../../lib/kpi-data";
import { summarizePerformance } from "../../../lib/performance";
import { performanceTasks } from "../../../lib/performance-data";
export const dynamic = "force-dynamic";
export async function GET(req: NextRequest) {
  try {
    const member = await getMember();
    if (!member) throw new RequestError("Vui lòng đăng nhập.", 401);
    const scope = ROLE_POLICIES[member.role].taskScope;
    if (scope === "none")
      throw new RequestError("Chưa được cấp quyền báo cáo.", 403);
    const month = req.nextUrl.searchParams.get("month") || currentMonth();
    if (!validMonth(month))
      throw new RequestError("Tháng đánh giá không hợp lệ.");
    const [data, tasks] = await Promise.all([
      scopedKpiData(member, "all"),
      performanceTasks(member),
    ]);
    return NextResponse.json(
      summarizePerformance(
        tasks,
        data.kpis as unknown as Kpi[],
        month,
      ),
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (e) {
    return apiError(e);
  }
}
