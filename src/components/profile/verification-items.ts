/**
 * 4A 诚实化：个人页认证状态只认真实 verification_status，禁止写死徽章。
 * 数据源：GET /api/profile 返回的 profiles.verification_status。
 */
export interface VerificationItem {
  key: string;
  label: string;
  done: boolean;
  hint: string;
}

export function isVerificationApproved(status: string | null | undefined): boolean {
  return status === "approved";
}

export function buildVerificationItems(status: string | null | undefined): VerificationItem[] {
  if (status === "approved") {
    return [{ key: "identity", label: "实名认证", done: true, hint: "已认证" }];
  }
  if (status === "pending") {
    return [{ key: "identity", label: "实名认证", done: false, hint: "审核中，请耐心等待" }];
  }
  if (status === "rejected") {
    return [{ key: "identity", label: "实名认证", done: false, hint: "认证未通过，请重新提交" }];
  }
  return [{ key: "identity", label: "实名认证", done: false, hint: "未认证" }];
}
