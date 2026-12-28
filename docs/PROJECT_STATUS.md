# 项目状态档案 — deal-protocol（单一真相源 · 快照卡）

<!-- STATUS-AUTO:BEGIN -->
> 自动刷新头（sync-status-header.mjs 生成，勿手改）：日期 2026-12-28 ｜ HEAD `5d97f08`（feat(governance): five physical defenses - migration ledger, copy guards, master guard, size ratchet, three-layer isolation）｜ 分支 feat/core-realignment ｜ 声明用例 vitest 1120 条（212 文件）+ node:test 1495 条（160 文件）
<!-- STATUS-AUTO:END -->

> 管辖范围：`deal-protocol/` 单体仓库。技术债唯一事实源 → [`docs/DEBT_CLEANUP_REGISTER.md`](DEBT_CLEANUP_REGISTER.md)。
> 本文件仅保留当前快照（<8KB）。历史流水已归档 → [`docs/archive/PROJECT_STATUS_2026_ARCHIVE.md`](archive/PROJECT_STATUS_2026_ARCHIVE.md)。
> 纪律：日常 commit 零触碰本文件；`LAST_SYNC` 仅发版 / Tag / 阶段收官时刷新（AGENTS.md project-status-sync）。

## Current Phase

**第 22 批收官（2026-12-27）：全站 UI/UX 终极重构（22A P0–P3 + 22B P4–P6）。** 22A：单层 60px 顶栏与头像菜单、独立 `/workspace/orders`、欢迎态对话舱合体草案卡、大厅吸顶筛选与三级需求卡、生产支付未配置文案与调试路由门禁；22B：合同页四页签 + 吸顶状态条 + 当前情境主卡、争议发起统一进 DisputeCenter、PublicShell 收编全部公开页、165 处象形 Emoji 清零并增守护考卷。此前主线：Batch20 核心架构升级（老板签署《FINAL_CONSENSUS》全案落地）→ Batch21 双边活水回馈引擎 + 纯线上防盗 + 经典微机制；第 12 批元审视整改（旧宇宙退休、三级合规、wild-tables RLS 门禁、第一性原理入本地 check）。详细收官摘要见下方 LAST_SYNC 首条。

此前主线（批 3–11，2026-12）：3A 底座（双身份/技能预审/LLM 网关/模板落库）→ 3B 交易闭环 → 3C 工作台 UI 与登录统一 → 4A/4B 首页收敛大一统（浅色工作台唯一门面、单 Tailwind/单字体、Duo Token 收编、水合铁律）→ 5A/5B interpret 升维与对话舱首页 → 6 批契约人话化 → 7A/7B Gemini Live 实时语音引擎 → 8A 系统根治 + 8B/8C 验收网与切换根治 → 9 批纠偏（防重三件套、引导保留、复杂度门禁）→ 10 批五步引导与条件定价 → 11 批槽位去重/全因子定价/合规 v1。

下一步（债务台账为准）：云端迁移待办全部未执行——`20261210`–`20261229` 共 44 份仅本地已应用，云端须在解冻窗口按文件名顺序经 SQL Editor 手工执行（或合并 master 后走 `db-migration.yml`），清单见 `DEBT_CLEANUP_REGISTER.md`「云端迁移待办清单」节，严禁裸 `db push`；84 份历史迁移合并基线（发版窗口）；zod→v4、vitest→v4 卫生升级。

## Test Baseline

以当次门禁输出为准（自动头声明计数见文首 STATUS-AUTO 块）。最近实跑（Batch22B 收官，2026-12-27）：`npm run check` PASS（node:test 1493/0）、`npm run build` PASS、check:quick PASS、convergence --full PASS、first-principle PASS、cabin 全量 83/0、journey 全量 293/0、双套 CLEANUP residue=0（细数见 LAST_SYNC，不在此手抄以免腐烂）。

## Architecture Baseline

单体：`src/base/` 纯核（ESLint 物理门禁；三层隔离：禁 UI/DB/框架面 import，IO 经 adapters 注入） + `src/ammo/` 弹药表 + `src/adapters/` 六边形外联 + `src/app/api/` 账本主链（demands/protocols/contracts/milestone_schedules）+ `src/components/workspace/` 现役工作台 + `src/components/shared/` 共享零件。
Next.js 16 App Router · React 19 · TS strict。AI 四层运行时（会话理解/实时语音/规则纯核/交易托管）见 DESIGN_CONSTITUTION §7。

## LAST_SYNC

> **纪律（Step1 ③a）**：日常 commit 零触碰本文件；`LAST_SYNC` 仅发版 / Tag / 阶段收官时刷新。独立 `docs: sync` 提交已被 `scripts/hooks/commit-msg` 门禁拦截。

> 日期：2026-12-28 ｜ HEAD：见文首自动头（5d97f08）｜ 摘要：工程治理与全自动免疫系统固化收官（老板 A–F 裁决 P0–P7，feat `5d97f08`）——三层隔离：eslint base 块补禁 react/next 与 lib/components/hooks/app import（@/ammo+@/types 合法保留，src/base 全量 lint 零破、探针反证 exit 1）；迁移台账门禁 check-migrations-registered（日期前缀 ≥20261214 必须在册，check:quick+pre-commit）+ DEBT 台账补登 12 份并裁定云端事实：20261210–20261229 共 44 份全部未上云待执行（云端自会话初期冻结，解冻后 SQL Editor 按序或 db-migration.yml，禁裸 db push，db:migrate 脚枪已移除）；拷贝守卫 check-copy-guards 与 emoji/敏感词双考卷同口径接入 quick+pre-commit；master 禁直提交（MERGE_HEAD 豁免，worktree 实测拦截+放行）；体积守卫新文件 800 行硬顶 + 10 存量巨文件棘轮（Node 分行口径锁定只许缩减）；sync-status-header --check warn 接入 pre-push，PROJECT_STATUS 过期正文已刷新至 Batch22B 实况；opencode.json 增 instructions 双指针与 read/edit 对 .env* 的 deny 规则（官方 V2 文档核实），新增 /xray（agent: plan 只读盘点）//gate-quick//finish 斜杠命令。四项反证探针（801 行/未登记迁移/Emoji+禁用词/base 引 react）均 exit 1 验证后删除。门禁实测：check:quick PASS 28.2s（新增三静态门禁合计 0.9s）、check PASS（node:test 1493/0）、build PASS、convergence --full PASS、first-principle PASS、pre-commit 全链实跑通过。云端待办更新：44 份 202612* 未上云（清单见 DEBT 台账云端待办节）。
>
> 日期：2026-12-27 ｜ HEAD：见文首自动头（c925e86）｜ 摘要：Batch22 全站 UI/UX 终极重构收官（22A P0–P3 + 22B P4–P6）——22A：单层 60px 顶栏（角色分段+三主 Tab+头像菜单，testid 全保留）、订单剥离独立 /workspace/orders（发布 highlight 直达）、欢迎态对话舱→双栏唯一合体卡（地点同源、高级约定抽屉、成功三合一）、大厅吸顶筛选栏+三级需求卡、生产支付未配置文案门禁与调试路由门禁；22B：合同页四页签（履约与验收/协议与增项质保/双方沟通/安全与售后）+吸顶状态条（状态徽/金额/下一步/唯一主操作/聊天未读角标）+当前情境主卡、重复争议小卡删除且发起统一进 DisputeCenter、Batch21 面板按履约/售后双槽自隐（买家自赔双钮仅 pending 时渲染，纯加法 GET）、GuardStrip 紧凑工具箱折叠；PublicShell 统一公开页外壳并收编 profile/verification 页眉、/rights 改 Duo+Lucide、admin 侧栏 lg:fixed 修复与品牌图标统一、verification 高度误扣修复、城市链接 44px、钱包绩效紧凑细条、孤儿 HomeTrustBar 删除；165 处象形 Emoji 清零（关键钮回装 Lucide）并新增 emoji-scan 守护考卷锁定零回潮。门禁实测：check PASS（node:test 1493/0）、build PASS、check:quick PASS、convergence --full PASS、first-principle PASS、cabin 全量 83/0、journey 全量 293/0、双套 residue=0、种子已恢复。云端待办不变（SQL Editor 按序手工，严禁裸 db push）：20261227、20261228、20261229_batch21_feedback_remote.sql。
>
> 日期：2026-12-27 ｜ HEAD：见文首自动头（1d87662）｜ 摘要：Batch21 双边活水回馈引擎+纯线上防盗+经典微机制收官——供给侧绩效周结（完美单=五星/无责申诉保护、闭环互刷剔除留痕、动态 GMV 占比分配无封顶、钱包预期加奖率+全优匿名榜、perf_incentive 入账、cron weekly+管理员触发）；需求侧 72h 助力（冷静窗+评价+守信确认开窗、水位阀见底暂停、衰减同家庭减半、新手前3单、双倍/极稀有全单封顶¥4,999、预锁周结入买家钱包、/boost/[token]）；纯线上四项（水印预览锁放款解锁、免费修改3次递减超限引导增项、NDA/IP 与协同时长边界进全文）；MIT 私密问卷仅风控可见+批次快照超越徽章、安灯暂停顺延时钟、主动自赔¥10~50免扣分、合成城市行情仅透明参考、理赔证据包脱敏+SHA-256；敏感词 src 零命中考卷锁定（TAXONOMY 一处措辞已替换，禁词清单行与历史日志原文保留不改）。门禁实测：check PASS（vitest 1133 + node:test 1493/0）、build PASS、convergence --full PASS、cabin 83/0、journey 293/0（含 m21 切片）、双套 residue=0、种子已恢复。云端待办（SQL Editor 按序手工，严禁裸 db push）：20261227、20261228、20261229_batch21_feedback_remote.sql。
>
> 日期：2026-12-27 ｜ HEAD：见文首自动头（2b346ad）｜ 摘要：Batch20 核心架构升级收官（老板签署《FINAL_CONSENSUS》全案落地）——四维低佣+直签4%通道正式替代旧高佣口径（保底钳制5%/R3 7%、三本账50/25/25、直签禁补贴仅底座落账、素材款与搭子0佣）；家庭空间插件（≤5人、共享白名单、严选固定师傅大厅置顶、户主待代付队列、质保+30快照）；家庭护航会员一人开通全家继承（4张豁免卡双路径、比例免服务费券当月100%/后续50%、2.5%减免保底钳制）；热插拔合作组织（推广码归因、培育期推广费、≤15%电子签约拆账、随时退团、自撮合屏蔽）；收银台免服务费券勾选真实落 terms.feeWaiverOptOut 三落点同源执行；顺带治本 SOP 懒回写覆盖 terms.startsAt 并发竞态（重读合并+terms原文CAS，新增回归考卷）。门禁实测：build PASS、check 全绿（node:test 1493/0）、convergence --full PASS、first-principle PASS、cabin 全量 83/0、journey 全量 272/0（含新 m20 切片全链）、双套 CLEANUP residue=0、db:seed:local 已恢复初始态。云端待办（SQL Editor手工按序执行，严禁裸 db push）：20261227_batch20_household_partner.sql、20261228_batch20_org_type_other.sql。
>
> 日期：2026-12-13 ｜ HEAD：见文首自动头 ｜ 摘要：Batch 12 元审视整改收官——旧宇宙（/demo、waves、/dp、oto-ui 残部、orderSlice/useWaveStore 系）彻底退休删除，现役零件抽离 src/components/shared/；16 套旧 E2E 删除、cabin/journey 扶正 CI 主线、feat/** 纳入 CI 触发、第一性原理入本地 check；内容合规重塑三级体系（违法硬拦/场景偏好分级/地区可配置 compliance_profiles + compliance_audit_logs 双表建表启用 RLS 并本地执行）；wild-tables 新增 RLS 检查且存量 6 表补锁零存量债；verifier 插件/.cursorrules/open-mem 块清除；根目录与 docs/ 过期报告归档 docs/archive/；README、宪法 §7/§8、债务台账、STATUS 自动头脚本同步刷新。门禁以收官汇报实测为准（check/build/e2e/双门禁全绿、left=0、种子已恢复）。
>
> 日期：2026-09-26 ｜ HEAD：C 全功能收官 ｜ 摘要：B 梯子诚实降级（本地翻转＋虚假文案下线）＋M1 行级提交/放款 API（幂等＋崩溃重放不双付）＋M2 座舱接线（读行＋乐观＋真二次确认）＋Type1 双入口互斥（skippedMilestone）＋M3 逐期费用分摊（佣金/通道＋P3 守恒硬锁）＋M4 兜底扫描（auto_confirm/终局收敛）＋争议冻结（OPEN/PENDING_REVIEW 409）＋e2e-milestone 真链路（seed→交验→放款→对账→幂等→越权）＋M5 主观三勾（未释勾 QUALITY_FORFEIT，非退客户已裁决）＋M6 版本化双边改期（自批禁止＋重切）＋云端缺列收编（contracts 5 列＋status 五态 CHECK＋amendments 表，SQL Editor 手工应用）；基线 **2369/2369**（vitest 984＋node:test 1385，0 fail）｜ 门禁 tsc 0 + 全量 lint 0 + build exit 0 + verify-prod 16/16（含 milestone）+ convergence 0。
>
> 日期：2026-09-18 ｜ HEAD：v5.0.0（结算重构收官）｜ 摘要：P0 费率配置中心（佣金 0＋通道／发布／取消基准／护栏／份额表／sunset）＋P1 跨模型互斥锁＋P2 demands 放款路退役（净删 527 行）＋P3 Type1 五项方程（佣金先切＋份额可配）＋P4 双钟表（base 即释＋15% 批量 N=10/T=7d，评价随批量解密）＋P5a 定制模型（事实固定／情绪百分比）＋P5b 发布费应收实收＋P6 取消补偿（ETA 快照＋3 分钟冷静＋未到×1／已到×2）＋P7 阶段模板 LLM（护栏＋实测）＋P8 通道费落地（3 通道记账＋提现从到账扣）＋P9 免费口径统一（仲裁／组队／BI 归零＋冻结门禁）＋P10 广播挂载快照（e2e-trust flake 根治）；门禁每 Phase T2 FULL PASS＋verify-prod 15/15。

> 日期：2026-09-12 ｜ HEAD：v4.6.2（Batch③ UX 治本收官）｜ 摘要：③-0 立规矩（motion token＋屏幕预算＋mutation 范式＋入口 in/out）＋③-1 首页减法（ticker 砍＋4 门折叠＋AR 降级＋§3 裁决 C：SOS 有单隐藏）＋③-2 行程三卡合一＋③-3 空卡 CTA 去向诚实化（goHomeTab）＋③-4 抢单乐观化＋③-5 ux-budget 门禁（SUITE_ORDER 第 15 席）；基线 **2120/2120**（851+1269，0 fail）｜ 门禁 tsc 0 + 全量 lint 0 + build 101 + verify-prod 15/15 + convergence 0。
>
> 日期：2026-09-12 ｜ HEAD：v4.6.1（Batch①② Duo 化＋发版收官）｜ 摘要：Batch① 8 岛收官（ArbitrationSheet/DynamicDraftCard/MilestoneLadder/Companion/Housekeeping/Meetup/DynamicAmmoSlot/FulfillmentCockpit/FulfillmentCenter）+ Batch②（根级 404/error/global-error＋demands 骨架＋admin 轨深黑壳出清＋杂项核销零代码）+ verify-prod 改吃 SUITE_ORDER 单一源（13→14 套）；基线 **2117/2117**（848+1269，0 fail）｜ 门禁 tsc 0 + 全量 lint 0 + build 101 + verify-prod 14/14（含 dual-role/dyn-slot，09-05 掉线链路恢复）+ convergence 0。
>
> 日期：2026-09-10 ｜ HEAD：9406a9d（P2/P3/P4 本地施工收官）｜ 摘要：P2（干预区/资金五态条/锁卡头/服务者预览/到点横幅/走廊三图齐＋协商结案终局态修复）+ P3（磋商桌三档/确认卡发射闭环/副驾复制版；顺路参谋政策问答延期）+ P4（/admin/factory＋沙盒＋门禁走廊；T3上架随上线）+ 补丁B/C（Undo/目录/画像记忆口/C3关闭）+ panel.open补发射；基线 **2095/2095**（836+1259，0 fail）｜ 门禁 tsc 0 + 全量lint 0/0 + pre-push T2 全绿 + 真机走廊（haggle/panel/dispute/factory-gate）
>
> 日期：2026-09-10 ｜ HEAD：5c8c12c（P1 意图卡＋补丁A阶段收官）｜ 摘要：IntentCard 四态（组装stagger/ready锁价/AI三级标/勾选发射/重算冻结/locked章戳/stale/长辈态＋切换）+ 双载体统一（TalkPublish确认区/PublishSheet预览，DynamicDraftCard退守营销预览）+ 埋点intent四事件进P15 + 补丁A（speak播报/长辈发射播报/traceId随单bizParams/子女分享键/网断草稿箱幂等续发）+ 手册§9补丁ABC（蓝图100%对齐）；基线 **2060/2060**（819+1241，0 fail）｜ 门禁 tsc 0 + 全量lint 0/0 + pre-push T1/T2 全绿 + 真机走廊（稳定版Chrome＋dev子进程说明：start-server系自家dev子进程，误杀教训记ParentProcessId核对）
>
> 日期：2026-09-10 ｜ HEAD：35f40b5（会话发单三模态收官）｜ 摘要：TalkPublishSheet（文字/语音/照片→interpret多轮→确认卡→同链发射）+ POST /api/publish/interpret（文本走gateway/照片走vision/200降级/6次分限流）+ publish-draft纯层 + 极光层死代码出清（150行）+ lint 0/0 + pre-push残留服务终结器；基线 **2047/2047**（810+1237，0 fail）｜ 门禁 tsc 0 + 全量lint 0/0 + pre-push T2（scoped 2 e2e PASS）+ 线上 visions/vision 实探 200（水豚/保洁）
>
> 日期：2026-09-10 ｜ HEAD：0a4d410（P15 漏斗遥测 + P16-①信任三事实收官）｜ 摘要：POST /api/metrics（metric_events 迁移，恒200）+ GET /api/admin/growth/roi（ADMIN，source×campaign 聚合）+ 接单人信任三事实可展开（信用/纠纷/在线+派单范围行）；基线 **2036/2036**（806+1230，0 fail）｜ 门禁 tsc 0 + pre-push T2 全绿 + convergence 0（verify-prod 沿用 v4.6.0 基线 13/13，P15/① 纯加法未动既有链路）
>
> 日期：2026-09-10 ｜ HEAD：e17bb3f（P14 首单：manifest 单源归一 + landing 开闸）｜ 摘要：删 manifest.json 双胞胎（双 layout 同指 webmanifest，浅色主题 polar/green）+ proxy 放行 /landing（robots 早放行，截图实证诊断舱渲染）；基线 **2016/2016**（沿用，无新增用例）｜ 门禁 tsc 0 + convergence 0 + pre-push T2（npm test + build + scoped 2 e2e PASS）
>
> 日期：2026-09-10 ｜ HEAD：5b07b86（P13 视觉冻结线收官）｜ 摘要：D2 量表立宪（字8档/圆角正典/19色归表+契约入 globals）/D1 纯浅 381 死 dark/D4 敏感用户空白 CSS 兜底/D3 单轨确认零删（dp 现役）+mobile 44 删（PWA 单轨）/D5 走廊 hare 禁入/D6 转场 0.3 单档；基线 **2016/2016**（786+1230，P13 无新增用例）｜ 门禁 tsc 0 + lint 0 errors（全量沿用 P12，P13 changed 全绿）+ build 101 + verify-prod 13/13 + first-principle 沿用 P12（base 未动）+ convergence 0
>
> 日期：2026-09-10 ｜ HEAD：927a59f（P12 发版审计收官）｜ 摘要：P11 暗底收敛封账（P11-1 三白卡入壳/P11-2 DuoPill 多态/P11-3 暗hex转palette/P11-4 暗style转palette+2层叠漂移回滚）+ 发版门禁 lint 2 errors 出清；基线 **2016/2016**（786+1230）｜ 门禁 tsc 0 + 全量lint 0 errors（4 warnings 沿用）+ build 101 + verify-prod 13/13 + first-principle ALL PASS + convergence 0（four-ammos/roam 沿用 09-05 基线，本轮未重跑）
>
> 日期：2026-09-07 ｜ HEAD：dcbf64e（真机 15/20 收官 + THROTTLED 考卷）｜ 摘要：五池回血复跑 15/20 达标（#02 预期拦截/#03 8s 熔断/回空转 THROTTLED 双锁）；基线 **1984/1984**（763+1221）｜ 门禁 tsc 0 + lint 0 + npm test 全绿 + convergence 0
>
> 日期：2026-09-06 ｜ HEAD：da81d78（UI 视觉单轨制与 Feather 体系收官）｜ 摘要：Batch 1~3 + glow 死定义补刀全链贯通（glass/btn-primary/4 预设/主题切换全出清）；基线 **1974/1974**（759+1215）｜ 门禁 tsc 0 + lint 0/0 + build 101 + verify-scoped 6/6 + convergence 0
>
> 日期：2026-09-05 ｜ HEAD：P4 收官提交（docs: finalize Microkernel 3.1）｜ 摘要：增长特区 P0~P3 全链贯通（真题库/编译器/量产链+lab/双盘单页）；基线 **1938/1938**（724+1214）｜ 门禁 tsc 0 + lint 0/0 + first-principle ALL PASS + build 101 + verify-prod 13/13 + four-ammos 6/6 + roam 5/5 + convergence 0 + Base0（R=0 零rename，条文 #1 #3 #9 #10）

<!-- Historical logs moved to docs/archive/PROJECT_STATUS_2026_ARCHIVE.md -->
