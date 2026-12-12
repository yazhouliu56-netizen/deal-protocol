import { getServiceClient } from "@/lib/supabase-client";

/**
 * 系统交易事件气泡写入助手（13B）：向 contract_messages 写一条 system_event 动态卡。
 * 安全保证：best-effort——任何失败仅告警，绝不阻塞/回滚调用方主业务流程。
 */
export async function writeSystemEvent(
  contractId: string,
  content: string,
  svcOverride?: ReturnType<typeof getServiceClient>,
): Promise<void> {
  try {
    const svc = svcOverride ?? getServiceClient();
    const { error } = await svc.from("contract_messages").insert({
      contract_id: contractId,
      sender_id: null,
      sender_role: "system",
      msg_type: "system_event",
      content: content.slice(0, 200),
    });
    if (error) {
      console.warn("[system-event] insert skipped:", error.message);
    }
  } catch (err) {
    console.warn("[system-event] insert skipped:", err);
  }
}
