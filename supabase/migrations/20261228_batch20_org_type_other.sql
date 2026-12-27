-- Batch20 D supplement: allow partner organization type "other" (UI 选型含「其他」).
-- Additive CHECK widening only; mirrors 20261227_batch20_household_partner.sql.
alter table public.partner_organizations
  drop constraint if exists partner_organizations_org_type_check;
alter table public.partner_organizations
  add constraint partner_organizations_org_type_check
  check (org_type in ('community_hub', 'service_team', 'online_creator', 'licensed_partner', 'other'));
