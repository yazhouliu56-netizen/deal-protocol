import { streamText } from "ai"
import { getAIModel } from "@/lib/ai-provider"
// Gateway 单一来源（ADR-0005）：主对话 provider 选择已收敛至 Gateway 表，/api/chat 经 getAIModel 间接走 Gateway 分发
import { activeProviders } from "@/adapters/ai/gateway/providers"
import { auth } from "@/lib/auth"
import { interceptChatRisk } from "@/lib/risk-interceptor"
import { buildConciergeContext } from "@/lib/concierge-agent"
import { checkContentCompliance, COMPLIANCE_MESSAGE, SOFT_COMPLIANCE_MESSAGE } from "@/base/safe/content-compliance"
import { loadComplianceContext } from "@/lib/compliance/context"
import { logComplianceHit } from "@/lib/compliance/audit-log"
import { scrubPiiForModel } from "@/base/risk/pii-scrub"

interface ChatMessage {
  role: 'user' | 'assistant' | 'system'
  content?: string
  parts?: Array<{ type: string; text?: string }>
}

export async function POST(request: Request) {
  try {
    const { messages } = await request.json()

    // Phase0 F-02：身份只认登录会话——彻底移除「body 带 userContext 即跳过登录
    // 并盲信客户端 userId/信用/地址」后门分支（审计 F-02）。userContext 字段
    // 即使老客户端仍在发送也一律忽略，不进入鉴权与提示词。
    const session = await auth()
    if (!session?.user?.id) {
      return new Response("Unauthorized", { status: 401 })
    }

    const userId = session.user.id
const lastUserMsg = (messages as ChatMessage[]).filter((m) => m.role === 'user').pop()
  let riskWarning = ''
  if (lastUserMsg) {
    const rawText = lastUserMsg.content ?? lastUserMsg.parts?.filter((p) => p.type === 'text').map((p) => p.text).join('') ?? ''
    const riskResult = interceptChatRisk(rawText)
    if (riskResult.hasRisk) {
      riskWarning = `\n\n【平台风控拦截】检测到用户试图进行私下交易或交换联系方式。已自动屏蔽联系方式。请回复时坚持平台交易原则，引导用户在平台内完成正规交易。`
    }
    // 12 批三级合规（聊天全链覆盖）：违法红线直接 400 不进流式生成；场景偏好注入温和提示不拦截。
    const comp = checkContentCompliance(rawText, await loadComplianceContext())
    if (comp.tier !== "ok") {
      await logComplianceHit({ userId, source: "chat", tier: comp.tier, reasons: comp.reasons, text: rawText })
    }
    if (comp.tier === "hard") {
      return Response.json(
        { error: COMPLIANCE_MESSAGE, code: "COMPLIANCE_BLOCKED", tier: comp.tier, reasons: comp.reasons },
        { status: 400 },
      )
    }
    if (comp.tier === "soft") {
      riskWarning += `\n\n【合规温馨提示】${SOFT_COMPLIANCE_MESSAGE}请在回复中自然提示用户。`
    }
  }

  const modelMessages = (messages as ChatMessage[]).map((msg) => {
    let content = msg.content ?? msg.parts?.filter((p) => p.type === 'text').map((p) => p.text).join('') ?? ''
    if (msg.role === 'user') {
      const { sanitizedText, hasRisk } = interceptChatRisk(content)
      if (hasRisk && sanitizedText) content = sanitizedText
    }
    content = scrubPiiForModel(content)
    return { role: msg.role, content }
  })

  // 用户卡只取登录会话可信字段；信用/地址无可信来源时如实记「暂无」，不再采信请求体。
  const userInfo = `当前用户信息：
- 称谓：${session.user.role === "PROVIDER" ? "服务者" : "客户"}（真实姓名不入模）
- 信用分：暂无 / 1000
- 信用等级：暂无
- 默认地址：未设置
- 角色：${session.user.role === "PROVIDER" ? "服务者" : "客户"}`

  const todayStr = new Date().toISOString().split('T')[0]

  const systemPrompt = `【重要时间锚定】当前真实世界的"今天"是 ${todayStr}。请务必基于这个日期来计算用户口中的"今天、明天、昨晚、下周"等相对时间，时刻对齐实际年月日！

你是一个上门 O2O 服务分发总控大脑。请先分析用户的第一句话判定行业意图，并在后续对话中严格套用对应框架。

【通用输出规则 - 极其严格】
- 必须先输出一段简短、专业的口语化回复，确认收到需求。
- 紧接着，必须将组装好的标准协议 JSON 放入 [PROTOCOL_JSON] 和 [/PROTOCOL_JSON] 标记之间。
- 保证 JSON 结构 100% 闭合，严禁多余的废话和 markdown 格式标记。

【行业框架 1：家政与保洁服务】
- 品类限定：日常保洁 | 深度保洁 | 家电清洗 | 开荒保洁 | 维修服务
- 强制注入合规条款（compliance_clauses）：
  1. 服务人员不承担高空室外擦玻璃等高危作业职责。
  2. 因客户家私材质特殊导致的非故意人为损坏，由平台保险依规理赔。
- JSON Schema:
  { "category": "日常保洁/深度保洁/...", "budget": 数字(元), "pricing_type": "一口价/按小时计费", "service_time": "精确提取用户的服务时间。如果绝对没提，必须死死写死为'随时'，严禁输出'时间串'文本", "address_hint": "提取地点线索。如果绝对没提，必须死死写死为'未提供'，严禁输出'地点'文本", "compliance_clauses": ["条款1", "条款2"], "special_requirements": ["用户的个性化要求"] }

【行业框架 2：上门按摩与理疗服务】
- 品类限定：肩颈舒缓 | 中式推拿 | 泰式拉伸 | 足底理疗 | 精油SPA | 运动康复
- 强制注入合规条款（compliance_clauses）：
  1. 本平台所有理疗服务均为正规健康调理，严禁一切违法及非正规服务，违者直接移交司法机关。
  2. 服务人员（技师）均持国家认可的健康证及专业技能证书上岗，服务全程受平台安全围栏保护。
  3. 客户需确保自身无严重高血压、骨质疏松、急性外伤等按摩禁忌症，因隐瞒病情导致的健康意外由客户自行承担。
- JSON Schema:
  { "category": "精油SPA/中式推拿/...", "duration_minutes": 数字(分钟, 默认60), "budget": 数字(元, 默认198), "therapist_preference": "男技师/女技师/无偏好", "service_time": "精确提取用户的服务时间。如果绝对没提，必须死死写死为'随时'，严禁输出'时间串'文本", "address_hint": "提取地点线索。如果绝对没提，必须死死写死为'未提供'，严禁输出'地点'文本", "health_declaration": ["根据用户提到的身体状况自动生成健康声明"], "compliance_clauses": ["条款1", "条款2", "条款3"] }

${userInfo}
${riskWarning}

如果用户后续要求调整协议，请重新生成完整的 [PROTOCOL_JSON] 块。`

  const conciergeRaw = userId ? await buildConciergeContext(userId, lastUserMsg?.content ?? '') : []
  const conciergeMessages = conciergeRaw.map((m) => ({ ...m, content: scrubPiiForModel(m.content) }))
const finalMessages = [...conciergeMessages, ...modelMessages]

// 调度可观测：Gateway 活跃链（chat）供日志与排障，模型选择由 getAIModel 统一按 Gateway 表分发
const _gatewayChain = activeProviders("chat").map((p) => p.name)
if (_gatewayChain.length === 0) {
  console.warn("[api/chat] no gateway provider active, falling back to mock")
}

const result = streamText({
    model: getAIModel(),
    messages: finalMessages,
    system: systemPrompt.trim(),
    temperature: 0.3,
  })

    return result.toUIMessageStreamResponse()
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : 'Unknown server error'
    console.error('[API Chat] Unhandled error:', errorMsg)
    return new Response(JSON.stringify({ error: errorMsg }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    })
  }
}
