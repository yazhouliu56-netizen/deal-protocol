import { NextResponse } from "next/server";
import { createIsolatedServiceClient } from "@/lib/supabase-client";

export async function POST(request: Request) {
  try {
    const { name, email, password, phone, role } = await request.json();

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
    if ((authError && authError.message?.includes?.("rate limit")) || !userId) {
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
            email_confirm: true,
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

    // profiles 线上实测列：无 email/roles，role 取白名单值。
    const { data: user, error: profileError } = await provisionClient
      .from('profiles')
      .insert({
        id: userId,
        name,
        phone: phone || null,
        role: selectedRole,
      })
      .select('id, name, phone, role, created_at')
      .single();

    if (profileError) throw profileError;

    // users 外键底座（protocols.demander_id → users(id)）：无条件写行，
    // 无手机号记 NULL（users.phone 已放空，见 20260906_users_phone_nullable）。
    // 否则邮箱号发单撞外键 500。短信号后续绑定时由 sms 回填覆盖 phone。
    {
      const { error: userRowError } = await provisionClient
        .from('users')
        // users.phone 可空（20261213 部分唯一迁移）：无手机号落 NULL，短信绑定时回填覆盖。
        .upsert({ id: userId, phone: phone || null, role: selectedRole }, { onConflict: 'id', ignoreDuplicates: true });
      if (userRowError) throw userRowError;
    }

    // 邮箱确认开启时 signUp 无 session（needs confirmation）；本地确认关闭则前端可直接签入。
    const emailConfirmationRequired = !authData?.session;
    return NextResponse.json(
      { message: "Registration successful", user, emailConfirmationRequired },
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
