import Link from "next/link";
import PublicShell from "@/components/shared/PublicShell";

/**
 * 模块1 服务协议与隐私政策（登录/注册同意勾选的落地页）：
 * 静态可读文本，无动态数据；正式运营文本以平台发布版本为准。
 */
export default function LegalPage() {
  return (
    <PublicShell maxWidth="max-w-3xl">
      <Link href="/" className="inline-flex min-h-[44px] items-center text-sm font-bold text-[var(--color-duo-blue-ink)] hover:underline">
        ← 返回首页
      </Link>
      <h1 className="mt-2 text-2xl font-black text-[var(--color-duo-eel)]">平台服务协议与隐私政策</h1>
      <p className="mt-1 text-sm text-[var(--color-duo-wolf)]">本页为注册与登录时的同意文本摘要，正式运营版本以平台公开发布为准。</p>

      <div className="mt-6 space-y-6 text-sm leading-7 text-[var(--color-duo-eel)]">
        <section className="rounded-3xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm">
          <h2 className="text-base font-bold">一、服务说明</h2>
          <p className="mt-2 text-[var(--color-duo-wolf)]">
            平台为下单人与服务方提供同城生活服务撮合、智能协议生成、资金平台保障暂存与分期验收放款。
            发布需求或接单即表示已阅读并同意本协议；平台不直接承保保险、不垫资，
            保险服务由持牌第三方机构提供。
          </p>
        </section>

        <section className="rounded-3xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm">
          <h2 className="text-base font-bold">二、账户与实名</h2>
          <p className="mt-2 text-[var(--color-duo-wolf)]">
            注册需提供真实邮箱或手机号。发布需求、接单服务前须完成实名身份认证
            （手机号验证、身份证件核验、人脸核验）。请妥善保管登录密码与短信验证码，
            因账号保管不善导致的损失由账号持有人承担。
          </p>
        </section>

        <section className="rounded-3xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm">
          <h2 className="text-base font-bold">三、交易与平台保障</h2>
          <p className="mt-2 text-[var(--color-duo-wolf)]">
            订单款项由平台保障暂存，服务方服务后经下单人确认或规则到期自动验收，
            按协议分期放款。双方应通过平台沟通与交易，私下转账脱离平台保障的，
            钱款与售后不受平台保障；平台可能对疑似私下交易的话术作安全提示。
          </p>
        </section>

        <section className="rounded-3xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm">
          <h2 className="text-base font-bold">四、隐私与个人信息</h2>
          <p className="mt-2 text-[var(--color-duo-wolf)]">
            平台只收集服务必需的信息：账号、实名核验材料（加密存储）、订单与评价数据。
            手机号以脱敏形式展示，身份证号加密存储且仅回显脱敏尾号；公开信任名片只展示
            昵称、信用、单数与匿名评价，绝不公开联系方式与证件信息。
            未经您同意，平台不会将个人信息用于本协议之外的目的。
          </p>
        </section>

        <section className="rounded-3xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm">
          <h2 className="text-base font-bold">五、评价与信用</h2>
          <p className="mt-2 text-[var(--color-duo-wolf)]">
            评价采用双盲与延迟揭晓机制，公开时以匿名聚合形式展示。
            信用分增减记录本人可在个人中心查看明细。
          </p>
        </section>
      </div>
    </PublicShell>
  );
}
