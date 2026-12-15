import { NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { getServiceClient } from "@/lib/supabase-client";
import { checkSmsCodeDb } from "@/lib/sms-code-store";
import { maskPhone } from "@/lib/privacy-guard";
import { createHash } from "node:crypto";

const PHONE_REGEX = /^1[3-9]\d{9}$/;

export async function POST(request: Request) {
  const { phone, code } = await request.json();

  if (!phone || !PHONE_REGEX.test(phone)) {
    return NextResponse.json(
      { success: false, error: "手机号格式不正确" },
      { status: 400 },
    );
  }

  if (!code || code.length !== 6) {
    return NextResponse.json(
      { success: false, error: "验证码格式不正确" },
      { status: 400 },
    );
  }

  // 批11：恒定时间比对 + 连续错 5 次作废锁定（checkSmsCode 内部计数；命中即删码一次性）
  const codeCheck = await checkSmsCodeDb(phone, String(code));
  if (codeCheck === "locked") {
    return NextResponse.json(
      { success: false, error: "验证码错误次数过多，已作废，请重新获取验证码", code: "SMS_CODE_LOCKED" },
      { status: 429 },
    );
  }
  if (codeCheck !== "ok") {
    return NextResponse.json(
      { success: false, error: "验证码错误或已过期" },
      { status: 400 },
    );
  }

  const svc = getServiceClient();
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

  const { data: existingProfile } = await svc
    .from("profiles")
    .select("id, name, phone, email, role, created_at")
    .eq("phone", phone)
    .maybeSingle();

  let userId: string;
  let isNewUser = false;
  let profileData: Record<string, unknown>;

  if (existingProfile) {
    userId = existingProfile.id;
    profileData = existingProfile;
    // 老号回填 users 行（短信建号早期版本未写 users 表，发单外键所需）。
    // 缺席才插：不覆盖既有 role（provider 等身份不受影响）。
    // 批11：users.phone 只存掩码（明文真号只留 profiles 登录检索面），hash 列 best-effort。
    const { error: backfillError } = await svc.from("users").upsert(
      { id: userId, phone: maskPhone(phone), role: "demander" },
      { onConflict: "id", ignoreDuplicates: true },
    );
    if (backfillError) {
      return NextResponse.json({ error: "补齐用户行失败" }, { status: 500 });
    }
    await svc.from("users").update({
      phone_masked: maskPhone(phone),
      phone_hash: createHash("sha256").update(phone).digest("hex"),
    }).eq("id", userId).then(() => {}, () => {});
  } else {
    const name = `用户_${phone.slice(-4)}`;

    const adminRes = await fetch(`${supabaseUrl}/auth/v1/admin/users`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
      },
      body: JSON.stringify({
        phone,
        password: crypto.randomUUID(),
        phone_confirm: true,
        email: `${phone}@sms.local`,
        email_confirm: true,
        user_metadata: { name, phone, role: "demander" },
      }),
    });

    if (!adminRes.ok) {
      const adminErr = await adminRes.text().catch(() => "");
      return NextResponse.json(
        { error: `创建用户失败: ${adminErr.slice(0, 200)}` },
        { status: 500 },
      );
    }

    const adminData = await adminRes.json();
    userId = adminData.id;

    // 线上 profiles 无 roles 列（COLS 实测）：只写真实列，否则整行被拒。
    const { error: profileError } = await svc.from("profiles").insert({
      id: userId,
      name,
      phone,
      role: "demander",
    });

    if (profileError) {
      return NextResponse.json({ error: "创建用户资料失败" }, { status: 500 });
    }

    // protocols.demander_id → users(id) 外键底座：短信号同步补 users 行，
    // 否则后续发单 insert 先过 RLS 再撞外键。role 取 users 表 CHECK 合法值。
    // 批11：users.phone 只存掩码 + phone_hash 检索列（best-effort，迁移前静默跳过）。
    const { error: userRowError } = await svc.from("users").upsert(
      { id: userId, phone: maskPhone(phone), role: "demander" },
      { onConflict: "id" },
    );

    if (userRowError) {
      return NextResponse.json({ error: "创建用户行失败" }, { status: 500 });
    }
    await svc.from("users").update({
      phone_masked: maskPhone(phone),
      phone_hash: createHash("sha256").update(phone).digest("hex"),
    }).eq("id", userId).then(() => {}, () => {});

    isNewUser = true;
    profileData = { id: userId, name, phone, role: "demander" };
  }

  // 签入改走 admin generate_link 魔术链接 + verifyOtp：
  // - 老号（种子/邮箱注册号）按其真实邮箱签入，不再假设 phone@sms.local；
  // - 不轮换密码——邮箱密码登录与短信登录可任意交替（旧 tempPassword 轮换会作废种子密码）。
  const loginEmail =
    (existingProfile as { email?: string | null } | null)?.email ?? `${phone}@sms.local`;
  const genRes = await fetch(`${supabaseUrl}/auth/v1/admin/generate_link`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
    },
    body: JSON.stringify({ type: "magiclink", email: loginEmail }),
  });
  if (!genRes.ok) {
    const genErr = await genRes.text().catch(() => "");
    return NextResponse.json(
      { error: `登录失败: ${genErr.slice(0, 200)}` },
      { status: 500 },
    );
  }
  const genData = (await genRes.json().catch(() => ({}))) as { hashed_token?: string };
  if (!genData.hashed_token) {
    return NextResponse.json({ error: "登录失败: 未取得会话令牌" }, { status: 500 });
  }

  const cookieStore = await cookies();
  const supabase = createServerClient(supabaseUrl, anonKey, {
    cookies: {
      getAll() { return cookieStore.getAll() },
      setAll(cookiesToSet: { name: string; value: string; options?: Record<string, unknown> }[]) {
        cookiesToSet.forEach(({ name, value, options }) =>
          cookieStore.set(name, value, options),
        );
      },
    },
  });

  const { error: verifyError } = await supabase.auth.verifyOtp({
    token_hash: genData.hashed_token,
    type: "magiclink",
  });
  if (verifyError) {
    return NextResponse.json(
      { error: `登录失败: ${verifyError.message}` },
      { status: 500 },
    );
  }

  // P2-b L0 手机戳：SMS 成功即证（best-effort，不阻断登录；
  // 戳失败门禁侧缺件即拦，fail-closed 在门禁）。
  try {
    await svc
      .from("profiles")
      .update({ phone_verified_at: new Date().toISOString() })
      .eq("id", userId);
  } catch {
    /* 戳失败静默（登录已成，门禁兜底） */
  }

  return NextResponse.json({
    success: true,
    // 批11：回包脱敏（本人登录响应同样只回掩码手机号）
    user: { ...profileData, phone: maskPhone(phone) },
    isNewUser,
  });
}
