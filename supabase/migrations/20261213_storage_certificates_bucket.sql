-- 模块1：验证上传存储桶缺席修复（certificates 桶从未建迁移，本地 storage.buckets 为空，
-- 人脸/证书照片经 uploadPhotoWithRetry 上传必失败）。建公开读桶 + 已登录可上传策略。
INSERT INTO storage.buckets (id, name, public)
VALUES ('certificates', 'certificates', true)
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS certificates_authenticated_insert ON storage.objects;
CREATE POLICY certificates_authenticated_insert
  ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'certificates');

DROP POLICY IF EXISTS certificates_public_read ON storage.objects;
CREATE POLICY certificates_public_read
  ON storage.objects
  FOR SELECT
  USING (bucket_id = 'certificates');
