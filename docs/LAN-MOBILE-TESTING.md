# Win 11 局域网 HTTPS 手机预览指南（实时通话 + 看现场真机测试）

> 目的：在同一 Wi-Fi 下用手机打开本机开发服务，真实体验麦克风实时通话、摄像头看现场、交验传图。
> **铁律：测完必须还原**——电脑端日常开发始终用 `npm run dev` + `.env.local` 指向 `127.0.0.1`。本指南的临时改动全部不入库、测完即撤。

## 为什么需要这套配置

1. 麦克风（`getUserMedia`）、摄像头、AudioWorklet 都要求**安全上下文**：HTTPS 页面才行，局域网 HTTP 会被浏览器直接禁用多媒体能力。
2. 页面是 HTTPS 时再去请求 HTTP 的本地 Supabase API（`127.0.0.1:54321`）会撞**混合内容拦截**。
3. 解法：页面走 Next 自签 HTTPS；Supabase 请求走 Next 同源反向代理（`/sb-api` 转发到 `127.0.0.1:54321`），全程同源 HTTPS，无混合内容。

## 准备（一次性）

1. 查电脑局域网 IP：PowerShell 运行 `ipconfig`，看当前网卡（一般是 Wi-Fi）的 IPv4，例如 `192.168.1.23`，下文以 `<LAN-IP>` 代指。
2. 确认电脑与手机连**同一个 Wi-Fi**；Windows 防火墙首次弹窗允许 Node 通过（专用网络勾上）。
3. 本地 Supabase 保持运行（`npm run dev:all` 或平时的方式），不要执行 `supabase db reset`。

## 测试时临时切换（3 处，测完全还原）

### ① 给 `next.config.ts` 临时加一段反向代理（测完删掉这段）

在 `nextConfig` 对象里临时加入（位置：`redirects()` 同级）：

```ts
async rewrites() {
  return [
    { source: "/sb-api/:path*", destination: "http://127.0.0.1:54321/:path*" },
  ];
},
```

### ② 临时改 `.env.local` 的 Supabase 地址（仅测试期间，测完改回）

```ini
NEXT_PUBLIC_SUPABASE_URL=https://<LAN-IP>:3000/sb-api
NEXT_PUBLIC_SUPABASE_ANON_KEY=（保持原值不变）
```

### ③ 临时改 `supabase/config.toml` 认证回调并重启本地栈

```toml
[auth]
site_url = "https://<LAN-IP>:3000"
additional_redirect_urls = ["https://<LAN-IP>:3000/**", "https://127.0.0.1:3000", "http://localhost:3000/**", "http://127.0.0.1:3000/**"]
```

```powershell
npx supabase stop
npx supabase start
```

## 启动并试玩

```powershell
npm run dev:lan
```

等价于 `next dev --experimental-https -H 0.0.0.0`（自签证书，手机首次打开提示「不安全」属正常，选继续访问）。

手机浏览器打开：`https://<LAN-IP>:3000/`

真机动线：

1. 点【一键登录：测试用户 A】（开发快捷登录仅非生产环境）。
2. 点输入框旁【📞 通话】→ 允许麦克风 → 直接说话（「我要找人跑腿取文件给国贸，预算 40」），AI 语音回应；故意抢话验证随时打断。
3. 点【📷 给 AI 看一眼现场】→ 允许摄像头 → 对着水杯/桌子扫几秒，约 20 秒自动关镜头（也可点【看清了，关闭镜头】提前关，看指示灯灭）。
4. 挂断后确认右侧契约草案保留完整，可继续打字编辑或直接发布匹配。
5. 服务方：合同页上传完工图交验、买家点【✨ AI 帮我看一眼凭证】；协商区可点【📞 语音口述微调】口述改价。

## 测完还原（必做，4 步）

1. 停掉 `npm run dev:lan`。
2. 删除 `next.config.ts` 里临时加的 `rewrites()` 段。
3. `.env.local` 的 `NEXT_PUBLIC_SUPABASE_URL` 改回原值。
4. `supabase/config.toml` 的 `site_url` / `additional_redirect_urls` 改回原样，执行 `npx supabase stop` + `npx supabase start`；再 `npm run dev` 打开 `http://localhost:3000/` 验证登录正常即恢复完毕。

## 已知边角

- Storage 图片直链仍指向 `127.0.0.1:54321`：手机上图片可能加载不出（文字、通话、传图提交等 JSON 主流程走同源代理，不受影响）。
- Realtime 订阅走代理的 WebSocket 升级：开发模式一般可通；若铃铛实时推送不达，刷新页面即可（轮询兜底存在）。
- 若登录回跳失败：多半是 `config.toml` 没改全或没重启本地栈。

## 常见问题

- **手机打不开页面**：不在同一 Wi-Fi、防火墙拦截、或 `dev:lan` 没起来；先在电脑浏览器开 `https://<LAN-IP>:3000/` 确认可达。
- **麦克风/摄像头无反应**：页面不是 HTTPS（地址栏须为 `https://<LAN-IP>:3000`）；系统设置里给浏览器麦克风/相机权限。
- **登录后数据空白**：代理段没加、或 `.env.local` 地址没改完、或本地 Supabase 没运行。
