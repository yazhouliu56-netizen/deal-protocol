import { NextResponse } from "next/server";
import { createHash } from "crypto";
import { createIsolatedServiceClient } from "@/lib/supabase-client";
import { checkRateLimitDb, rateLimitResponse } from "@/lib/rate-limit";
import { maskPhone } from "@/lib/privacy-guard";

// 批11 注册频控：IP 每小时 30 次 + 邮箱每小时 5 次（双维）。本地 confirmations 关闭的
// 正常 signUp 路径不受 admin 兜底收紧影响，E2E 批量建号窗口内（进程重启即重置）可畅通。
const REGISTER_IP_RULE = { windowMs: 3_600_000, maxRequests: 30 };
const REGISTER_EMAIL_RULE = { windowMs: 3_600_000, maxRequests: 5 };

export async function POST(request: Request) {
  try {
    const { name, email, password, phone, role, referrerId, partnerPromoCode } = await request.json();

    if (!name || !email || !password) {
      return NextResponse.json(
        { error: "Name, email and password are required" },
        { status: 400 }
      );
    }

    // 模块1 隔离：signUp 会把新用户会话灌进客户端，若用全局 service 单例会毒化其后所有
    // service 写入（按新用户身份撞 RLS）。signUp 只用一次性客户端；provisioning 用独立新客户端。
    const signUpClient = createIsolatedServiceClient();
    const provisionClient = createIsolatedServiceClient();

    // 批11 双维限流（IP + 邮箱）——必须在任何建号路径（signUp 与 admin 兜底共用）之前。
    const clientIp = (request.headers.get("x-forwarded-for") ?? "").split(",")[0]?.trim() || request.headers.get("x-real-ip") || "unknown";
    const ipLim = await checkRateLimitDb(`register:ip:${clientIp}`, REGISTER_IP_RULE);
    if (!ipLim.allowed) return rateLimitResponse(ipLim.resetAt);
    const emailLim = await checkRateLimitDb(`register:email:${String(email).trim().toLowerCase()}`, REGISTER_EMAIL_RULE);
    if (!emailLim.allowed) return rateLimitResponse(emailLim.resetAt);

    // role 白名单（users 表 CHECK 合法）：CUSTOMER/user/client 一律拒绝。
    const selectedRole = role === "provider" ? "provider" : role === "demander" ? "demander" : null;
    if (!selectedRole) {
      return NextResponse.json(
        { error: "INVALID_ROLE", message: "role 仅支持 demander / provider" },
        { status: 400 },
      );
    }

    // Try standard Supabase Auth signUp first
    const { data: authData, error: authError } = await signUpClient.auth.signUp({
      email,
      password,
      options: {
        data: { name, phone, role: selectedRole },
      },
    });

    if (authError && /already registered|already exists/i.test(authError.message ?? "")) {
      return NextResponse.json({ error: "Email already registered" }, { status: 409 });
    }

    let userId: string | undefined = authData?.user?.id;

    // If rate-limited, try admin API with service_role key.
    // 注意：admin 兜底同样落到下方统一 provisioning（profiles + users 必写），
    // 严禁提前 return 半 provisioning 账号（无 profile/users → 发单撞外键 500）。
    // 批11 收紧：仅 GoTrue 真限流时才走兜底（不再因 !userId 的任意失败降级为免确认建号），
    // 且本端点上方 IP+邮箱双限流对兜底路径同等生效；email_confirm 仅生产置 true——
    // 本地 confirmations 关闭时省略该字段走服务端默认（自动确认），测试畅通不回退。
    if (authError && /rate limit/i.test(authError.message ?? "")) {
      const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY
      if (serviceRoleKey) {
        const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
        const adminRes = await fetch(
          `${supabaseUrl}/auth/v1/admin/users`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              apikey: serviceRoleKey,
              Authorization: `Bearer ${serviceRoleKey}`,
            },
          body: JSON.stringify({
            email,
            password,
            ...(process.env.NODE_ENV === "production" ? { email_confirm: true } : {}),
            user_metadata: {
              name,
              phone: phone || null,
              role: selectedRole,
            },
          }),
          }
        )

        if (!adminRes.ok) {
          const adminErr = await adminRes.text().catch(() => "")
          return NextResponse.json(
            { error: `Admin create failed: ${adminErr.slice(0, 200)}` },
            { status: 500 }
          )
        }

        const adminData = await adminRes.json()
        userId = adminData.id
      } else {
        return NextResponse.json(
          { error: authError?.message || "Registration failed (rate limited)" },
          { status: 429 }
        )
      }
    } else if (authError) {
      return NextResponse.json(
        { error: authError.message },
        { status: 400 }
      );
    }

    if (!userId) {
      return NextResponse.json(
        { error: "Registration failed" },
        { status: 500 }
      );
    }

    // 批14 邀请归因：?ref=<邀请人id> 经 body.referrerId 上行；UUID 形状 + 存在性 + 非本人三重校验后才落 referrer_id
    let validatedReferrerId: string | null = null;
    const refRaw = typeof referrerId === "string" ? referrerId : null;
    if (
      refRaw &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(refRaw) &&
      refRaw !== userId
    ) {
      const { data: refProfile } = await provisionClient.from('profiles').select('id').eq('id', refRaw).maybeSingle();
      if (refProfile) validatedReferrerId = refRaw;
    }

    // profiles 线上实测列：无 email/roles，role 取白名单值。
    const { data: user, error: profileError } = await provisionClient
      .from('profiles')
      .insert({
        id: userId,
        name,
        phone: phone || null,
        role: selectedRole,
        ...(validatedReferrerId ? { referrer_id: validatedReferrerId } : {}),
      })
      .select('id, name, phone, role, created_at')
      .single();

    if (profileError) throw profileError;

    // users 外键底座（protocols.demander_id → users(id)）：无条件写行，
    // 无手机号记 NULL（users.phone 已放空，见 20260906_users_phone_nullable）。
    // 否则邮箱号发单撞外键 500。短信号后续绑定时由 sms 回填覆盖 phone。
    // 批11：遗留 users 表不裸存手机号明文——phone 列只落掩码，检索走 phone_hash（迁移后列）；
    // 掩码撞唯一索引时回落 NULL 建行（外键底座是硬需求，手机号在 users 表只是冗余列）。
    {
      const maskedPhone = phone ? maskPhone(String(phone)) : null;
      let { error: userRowError } = await provisionClient
        .from('users')
        .upsert({ id: userId, phone: maskedPhone, role: selectedRole }, { onConflict: 'id', ignoreDuplicates: true });
      if (userRowError) {
        const retry = await provisionClient
          .from('users')
          .upsert({ id: userId, phone: null, role: selectedRole }, { onConflict: 'id', ignoreDuplicates: true });
        userRowError = retry.error;
      }
      if (userRowError) throw userRowError;
      if (phone) {
        // phone_masked/phone_hash 为批11 迁移增列，未迁移环境静默跳过（best-effort 检索列）
        await provisionClient
          .from('users')
          .update({
            phone_masked: maskedPhone,
            phone_hash: createHash("sha256").update(String(phone)).digest("hex"),
          })
          .eq('id', userId)
          .then(() => {}, () => {});
      }
    }

    // 批20：合作组织推广码归因（?partner_promo= 透传；码有效且非本人组织主时入团，成为非现金安心升级礼受众。
    // best-effort：失败不阻断注册主链；入团后仍须在合作生态页电子确认比例才拆账。）
    let partnerOrgJoined = false;
    const promoRaw = typeof partnerPromoCode === "string" ? partnerPromoCode.trim().toUpperCase() : "";
    if (promoRaw && /^[A-Z0-9]{4,16}$/.test(promoRaw)) {
      try {
        const { joinOrganizationByPromoCode } = await import("@/lib/partner/service");
        const joined = await joinOrganizationByPromoCode(provisionClient, userId, promoRaw);
        partnerOrgJoined = true;
        void joined;
      } catch { /* 推广码无效/组织停用按无归因注册 */ }
    }

    // 邮箱确认开启时 signUp 无 session（needs confirmation）；本地确认关闭则前端可直接签入。
    // 批11：回包脱敏——user 对象只回掩码手机号，不外泄刚写入的明文（与列表口径一致）。
    const emailConfirmationRequired = !authData?.session;
    const safeUser = user ? { ...user, phone: user.phone ? maskPhone(String(user.phone)) : user.phone } : user;
    return NextResponse.json(
      { message: "Registration successful", user: safeUser, emailConfirmationRequired, partnerOrgJoined },
      { status: 201 }
    );
  } catch (error) {
    console.error("Registration error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}
