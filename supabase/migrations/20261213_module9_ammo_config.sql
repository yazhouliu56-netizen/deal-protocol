-- 模块9（原创模块2）：ammo_templates 结构化配置列（全站规则/引导/定价唯一权威源）
ALTER TABLE public.ammo_templates ADD COLUMN IF NOT EXISTS value_type text NOT NULL DEFAULT 'functional';
ALTER TABLE public.ammo_templates ADD COLUMN IF NOT EXISTS pricing_config jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.ammo_templates ADD COLUMN IF NOT EXISTS guide_questions jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE public.ammo_templates ADD COLUMN IF NOT EXISTS aliases text[] NOT NULL DEFAULT '{}';
ALTER TABLE public.ammo_templates ADD COLUMN IF NOT EXISTS lifecycle_status text NOT NULL DEFAULT 'official';
ALTER TABLE public.ammo_templates ADD COLUMN IF NOT EXISTS merged_into_ammo_id text;

ALTER TABLE public.ammo_templates DROP CONSTRAINT IF EXISTS ammo_templates_value_type_check;
ALTER TABLE public.ammo_templates ADD CONSTRAINT ammo_templates_value_type_check
  CHECK (value_type IN ('functional', 'experiential', 'hybrid'));
ALTER TABLE public.ammo_templates DROP CONSTRAINT IF EXISTS ammo_templates_lifecycle_check;
ALTER TABLE public.ammo_templates ADD CONSTRAINT ammo_templates_lifecycle_check
  CHECK (lifecycle_status IN ('official', 'trial', 'merged', 'disabled'));

-- 存量回填：价值类型按类目口径；动态来源行落 trial；别名从 definition.aliases 抽取
UPDATE public.ammo_templates
SET value_type = CASE
      WHEN category ~ '按摩|推拿|理疗|陪伴|约会|组局|社交' THEN 'experiential'
      WHEN category ~ '看护|陪诊|照护' THEN 'hybrid'
      ELSE 'functional'
    END
WHERE value_type = 'functional' AND category ~ '按摩|推拿|理疗|陪伴|约会|组局|社交|看护|陪诊|照护';

UPDATE public.ammo_templates SET lifecycle_status = 'trial' WHERE source = 'dynamic' AND lifecycle_status = 'official';

UPDATE public.ammo_templates t
SET aliases = COALESCE((
  SELECT array_agg(x) FROM jsonb_array_elements_text(NULLIF(t.definition->'aliases', 'null'::jsonb)) AS x
), '{}')
WHERE cardinality(t.aliases) = 0 AND t.definition->'aliases' IS NOT NULL;

-- 存量定价配置由 definition.pricingModel 折算（种子脚本随后写入精确值覆盖）
UPDATE public.ammo_templates t
SET pricing_config = CASE
  WHEN t.definition->'pricingModel'->>'kind' = 'FIXED' THEN jsonb_build_object(
    'minYuan', round((t.definition->'pricingModel'->>'amountYuan')::numeric * 0.8),
    'maxYuan', round((t.definition->'pricingModel'->>'amountYuan')::numeric * 1.3),
    'recYuan', (t.definition->'pricingModel'->>'amountYuan')::numeric,
    'floorYuan', round((t.definition->'pricingModel'->>'amountYuan')::numeric * 0.5),
    'kind', 'FIXED')
  WHEN t.definition->'pricingModel'->>'kind' = 'HOURLY' THEN jsonb_build_object(
    'minYuan', (t.definition->'pricingModel'->>'rateYuan')::numeric * COALESCE((t.definition->'pricingModel'->>'minHours')::numeric, 1),
    'maxYuan', (t.definition->'pricingModel'->>'rateYuan')::numeric * COALESCE((t.definition->'pricingModel'->>'minHours')::numeric, 1) * 2,
    'recYuan', (t.definition->'pricingModel'->>'rateYuan')::numeric * COALESCE((t.definition->'pricingModel'->>'minHours')::numeric, 1) * 1.5,
    'floorYuan', (t.definition->'pricingModel'->>'rateYuan')::numeric * 0.5,
    'unitMinutes', 60,
    'kind', 'HOURLY')
  ELSE '{}'::jsonb
END
WHERE t.pricing_config = '{}'::jsonb
  AND t.definition->'pricingModel'->>'kind' IN ('FIXED', 'HOURLY')
  AND COALESCE(t.definition->'pricingModel'->>'amountYuan', t.definition->'pricingModel'->>'rateYuan') IS NOT NULL;

CREATE INDEX IF NOT EXISTS ammo_templates_lifecycle_idx ON public.ammo_templates (lifecycle_status, enabled);
