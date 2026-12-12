-- 模块1：profiles 安全增量列（只增列，不动表级 RLS；wild-tables 门禁覆盖新表，本迁移无新表）
-- 1) avatar_preset：系统预设头像白名单枚举（零内容审核；前端只在白名单内选值）
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS avatar_preset text NOT NULL DEFAULT 'mint'
    CHECK (avatar_preset IN ('mint','sky','lemon','coral','lilac','sand','ocean','grape'));

-- 2) password_set_at：用户是否自主设过登录密码（短信建号随机密码用户为 NULL，
--    仅此类 @sms.local 合成邮箱账号允许经服务端核验后免原密码首次设密）
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS password_set_at timestamptz;

-- 3) verification_id_masked：提交时由明文同步生成的脱敏证件串（如 1101********002X），
--    替代\"对加密密文切片\"的伪脱敏（密文尾巴无意义且不可比对）
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS verification_id_masked text;
