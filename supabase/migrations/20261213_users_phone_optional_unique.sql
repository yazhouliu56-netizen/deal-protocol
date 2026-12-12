-- 模块1：users.phone 改可空 + 部分唯一（邮箱注册无手机号时落 NULL；
-- 旧 NOT NULL + 全量唯一使第二个邮箱用户必撞 23505 空串重复）。有手机号时仍唯一。
ALTER TABLE public.users ALTER COLUMN phone DROP NOT NULL;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_phone_key' AND conrelid = 'public.users'::regclass) THEN
    ALTER TABLE public.users DROP CONSTRAINT users_phone_key;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS users_phone_key
  ON public.users (phone)
  WHERE phone IS NOT NULL AND phone <> '';
