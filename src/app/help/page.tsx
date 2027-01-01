import type { Metadata } from "next";
import Link from "next/link";
import { BadgePercent, HeartHandshake, Landmark, ShieldCheck, Siren, Wallet } from "lucide-react";
import PublicShell from "@/components/shared/PublicShell";
import { DEFAULT_COMMISSION_POLICY } from "@/base/pricing/commission";

/**
 * 批14 帮助中心（平台规则与使用指南）：白底清爽、免登录可读。
 * 五段：全款保障怎么保安全 / ¥1 防刷诚意金何时退 / 退回整改与争议和解 /
 * 抽佣与提现 / SOS 安全守护。文案与现行产品规则逐项对齐（无新承诺）。
 */
export const metadata: Metadata = {
  title: "帮助中心 | Deal Protocol",
  description: "全款保障怎么保安全、¥1 防刷诚意金何时退、退回整改与争议和解、抽佣与提现、SOS 安全守护——Deal Protocol 平台规则与使用指南。",
};

const SECTIONS = [
  {
    icon: ShieldCheck,
    title: "全款保障怎么保安全",
    body: "合同金额与实付金额始终一致：你在收银台看到多少，合同里就是多少，不会临时加收。付款后全款进入平台保障暂存，服务方开始服务；验收通过后逐期放款给服务方，未验收的部分不会提前到账。付款通道支持均为持牌第三方支付机构，平台不承保、不垫资。",
    points: ["合同价 = 实付价，抽佣只在结算分配时扣除", "逐期验收逐期放款，最后一期确认后才全量结清", "每笔平台暂存都有电子凭证流水，可在钱包账单中心核对"],
  },
  {
    icon: Landmark,
    title: "¥1 防刷诚意金何时退",
    body: "每周有 3 次免费发单额度，第 4 单起需要预付独立的 ¥1 诚意发布金（独立于合同款）。成交并完成付款到平台暂存后自动原路退回；无人接单过期或主动撤单则没收，用于防止免费刷广告占坑。极速直签（接单即自动平台保障）是另一独立开关，发布时暂不扣款，成交付款到平台暂存后同样退回诚意金。",
    points: ["成交付款到平台暂存后退回", "无人接单过期或主动撤单不退", "与合同款完全分开记账"],
  },
  {
    icon: HeartHandshake,
    title: "退回整改与争议和解",
    body: "对交付小瑕疵不用升级争议：点「退回补充 / 要求整改」写清意见，本期回到待重交，师傅修改后重新提交验收。协商不拢时可在合同页发起争议：款项即时冻结，双方举证、互提和解方案；争议开启时系统会给出 AI 参考比例供双方点选采纳。未决期间款项不会被任何一侧单方拿走。",
    points: ["小问题走整改回路，不冻结整单", "争议后款项冻结，按证据比例结算", "和解方案可一键采纳走快速结算"],
  },
  {
    icon: Wallet,
    title: "抽佣与提现",
    body: `平台服务费按行业与风险分档在结算时统一计算（纯线上低风险 ${Math.round(DEFAULT_COMMISSION_POLICY.onlineRate * 100)}%、常规功能上门 ${Math.round(DEFAULT_COMMISSION_POLICY.functionalRate * 100)}%、高保障复杂 ${Math.round(DEFAULT_COMMISSION_POLICY.experientialRate * 100)}%，金额边际递减，常规单笔封顶 ¥${DEFAULT_COMMISSION_POLICY.capYuanPerOrder}），接单前确认弹窗会先算清预计到手。提现最低 ¥10、单笔上限 ¥5 万，只能提到已绑定的校验收款账号；审核通过后回传打款流水号，驳回会写明理由，全部可在钱包账单中心追溯。`,
    points: ["接单前预计到手先算清，不偷偷扣", "提现只进已绑定校验账号", "手续费与流水逐笔可查"],
  },
  {
    icon: Siren,
    title: "SOS 安全守护",
    body: "线下服务时合同页有守护条：到场需定位测距并通过到场确认码、客户确认或近距定位任意一种，轨迹与报平安全程留痕。遇到紧急情况按 SOS：一键带上真实定位、轨迹与当期录音摘要报警并同步平台。误触 SOS 不会直接扣服务方信用，定责交人工复核；情况解除可在合同页解除警报。",
    points: ["SOS 带定位、轨迹与录音摘要", "误触不自动扣分，复核定责", "可随时解除警报"],
  },
] as const;

export default function HelpPage() {
  return (
    <PublicShell maxWidth="max-w-3xl" testId="help-page">
      <header>
        <p className="text-sm font-bold text-[var(--color-duo-blue-ink)]">帮助中心</p>
        <h1 className="mt-1 text-2xl font-black text-[var(--color-duo-eel)]">平台规则与使用指南</h1>
        <p className="mt-2 text-sm leading-6 text-[var(--color-duo-wolf)]">
          五分钟读完这页，就能安心发单、接单和处分争议。有问题先看这里，再通过合同页的争议中心或钱包账单找我们。
        </p>
      </header>
      <div className="mt-6 space-y-4">
        {SECTIONS.map((s) => (
          <section key={s.title} className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm" data-testid="help-section">
            <h2 className="flex items-center gap-2 text-base font-bold text-[var(--color-duo-eel)]">
              <s.icon className="size-5 text-[var(--color-duo-blue-ink)]" aria-hidden="true" />
              {s.title}
            </h2>
            <p className="mt-2 text-sm leading-7 text-[var(--color-duo-wolf)]">{s.body}</p>
            <ul className="mt-3 space-y-1">
              {s.points.map((p) => (
                <li key={p} className="flex gap-2 text-sm leading-6 text-[var(--color-duo-eel)]">
                  <BadgePercent className="mt-1 size-4 shrink-0 text-[var(--color-duo-green-ink)]" aria-hidden="true" />
                  {p}
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      <div className="mt-6 flex flex-wrap gap-2">
        <Link href="/" className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] px-5 text-sm font-bold text-neutral-900 shadow-sm active:scale-[0.98]">
          回到工作台开始发单
        </Link>
        <Link href="/legal" className="inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-swan)] bg-white px-5 text-sm font-bold text-[var(--color-duo-blue-ink)] shadow-sm active:scale-[0.98]">
          查看平台服务协议
        </Link>
      </div>
    </PublicShell>
  );
}
