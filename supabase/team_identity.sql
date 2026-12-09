-- ============================================================
-- F1 Principal Sim: team identity, sponsorship and branding.
-- Run once in the Supabase SQL Editor after save_slots.sql. Safe to run again.
--
-- The career save (game_saves.game_data) stays the source of truth and keeps
-- working without these tables. After each cloud save the game mirrors its
-- sponsor registry, branding and livery history here through
-- sync_team_identity(), which replaces one save's rows in a single
-- transaction. Partial unique indexes enforce the championship rules in the
-- database: a sponsor backs at most one team per save, a team holds one
-- sponsor per exclusivity category and one contract per slot. A sync that
-- breaks a rule raises and rolls back, leaving the previous rows in place.
-- ============================================================

-- ─── Sponsor catalogue (shared, read-only to players) ───────────────────────
create table if not exists public.sponsors (
  id                text primary key,
  name              text not null,
  industry          text not null,
  exclusivity_group text not null,
  region            text not null,
  prestige          smallint not null check (prestige between 0 and 100),
  max_tier          text not null check (max_tier in ('title','principal','official','technical','associate')),
  fictional         boolean not null default false
);
alter table public.sponsors enable row level security;
drop policy if exists "Anyone signed in reads sponsors" on public.sponsors;
create policy "Anyone signed in reads sponsors" on public.sponsors for select using (auth.role() = 'authenticated');

-- ─── Contracts (the registry: one row per contract, active or ended) ────────
create table if not exists public.sponsor_contracts (
  id                uuid primary key default gen_random_uuid(),
  save_id           uuid not null references public.game_saves(id) on delete cascade,
  user_id           uuid not null default auth.uid() references auth.users(id) on delete cascade,
  contract_id       text not null,
  sponsor_id        text not null references public.sponsors(id),
  team_name         text not null,
  is_player         boolean not null default false,
  tier              text not null check (tier in ('title','principal','official','technical','associate')),
  slot_key          text not null,
  exclusivity_group text not null,
  start_year        int not null,
  end_year          int not null check (end_year >= start_year),
  annual_value      numeric(8,2) not null default 0,
  per_race          numeric(8,3) not null default 0,
  signing_bonus     numeric(8,2) not null default 0,
  bonuses           jsonb not null default '[]'::jsonb,
  status            text not null default 'active' check (status in ('active','ended')),
  end_reason        text,
  updated_at        timestamptz not null default now()
);
-- A sponsor is held by at most one team per career (save).
create unique index if not exists sponsor_contracts_one_team
  on public.sponsor_contracts (save_id, sponsor_id) where status = 'active';
-- One sponsor per exclusivity category per team.
create unique index if not exists sponsor_contracts_one_per_category
  on public.sponsor_contracts (save_id, team_name, exclusivity_group) where status = 'active';
-- One contract per slot per team.
create unique index if not exists sponsor_contracts_one_per_slot
  on public.sponsor_contracts (save_id, team_name, slot_key) where status = 'active';
create index if not exists sponsor_contracts_save_idx on public.sponsor_contracts (save_id, status);

-- Availability: every catalogue brand with the team holding it in a save, if any.
create or replace view public.sponsor_availability with (security_invoker = true) as
  select g.id as save_id, s.id as sponsor_id, s.name, s.industry, s.max_tier,
         c.team_name as held_by, c.tier, c.end_year as held_until,
         (c.id is null) as available
  from public.game_saves g
  cross join public.sponsors s
  left join public.sponsor_contracts c on c.save_id = g.id and c.sponsor_id = s.id and c.status = 'active';

-- ─── Branding, livery history, kit and placements ───────────────────────────
create table if not exists public.team_branding (
  save_id     uuid not null references public.game_saves(id) on delete cascade,
  user_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  team_name   text not null,
  is_player   boolean not null default false,
  colors      jsonb not null default '{}'::jsonb,   -- primary, secondary, accent, tertiary
  livery      jsonb not null default '{}'::jsonb,   -- pattern and per-zone colour roles
  kit         jsonb not null default '{}'::jsonb,   -- kit style
  placements  jsonb not null default '{}'::jsonb,   -- zone -> [slot keys]
  logo        jsonb not null default '{}'::jsonb,   -- crest shape and monogram
  updated_at  timestamptz not null default now(),
  primary key (save_id, team_name)
);

create table if not exists public.team_livery_history (
  save_id     uuid not null references public.game_saves(id) on delete cascade,
  user_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  team_name   text not null,
  season      int not null,
  snapshot    jsonb not null,                       -- colours, livery and sponsors as raced
  primary key (save_id, team_name, season)          -- one immutable entry per season
);

alter table public.sponsor_contracts   enable row level security;
alter table public.team_branding       enable row level security;
alter table public.team_livery_history enable row level security;

do $$
declare t text;
begin
  foreach t in array array['sponsor_contracts','team_branding','team_livery_history'] loop
    execute format('drop policy if exists "Owners read" on public.%I', t);
    execute format('drop policy if exists "Owners write" on public.%I', t);
    execute format($p$create policy "Owners read" on public.%I for select
      using (exists (select 1 from public.game_saves g where g.id = save_id and g.user_id = auth.uid()))$p$, t);
    execute format($p$create policy "Owners write" on public.%I for all
      using (exists (select 1 from public.game_saves g where g.id = save_id and g.user_id = auth.uid()))
      with check (user_id = auth.uid() and exists (select 1 from public.game_saves g where g.id = save_id and g.user_id = auth.uid()))$p$, t);
  end loop;
end $$;

-- ─── Transactional sync: replace one save's registry and branding ───────────
-- payload: { contracts: [...], branding: [...], history: [...] }
-- Locks the save row so two syncs of one career never interleave.
create or replace function public.sync_team_identity(p_save_id uuid, payload jsonb)
returns jsonb language plpgsql security invoker set search_path = public as $$
declare n_contracts int; n_branding int;
begin
  perform 1 from public.game_saves where id = p_save_id and user_id = auth.uid() for update;
  if not found then raise exception 'Save not found'; end if;

  delete from public.sponsor_contracts where save_id = p_save_id and status = 'active';
  insert into public.sponsor_contracts (save_id, contract_id, sponsor_id, team_name, is_player, tier, slot_key,
      exclusivity_group, start_year, end_year, annual_value, per_race, signing_bonus, bonuses, status, end_reason)
  select p_save_id, c->>'contractId', c->>'sponsorId', c->>'team', coalesce((c->>'isPlayer')::boolean, false),
         c->>'tier', c->>'slotKey', s.exclusivity_group, (c->>'startYear')::int, (c->>'endYear')::int,
         coalesce((c->>'annualValue')::numeric, 0), coalesce((c->>'perRace')::numeric, 0),
         coalesce((c->>'signingBonus')::numeric, 0), coalesce(c->'bonuses', '[]'::jsonb), 'active', null
  from jsonb_array_elements(coalesce(payload->'contracts', '[]'::jsonb)) c
  join public.sponsors s on s.id = c->>'sponsorId';
  get diagnostics n_contracts = row_count;

  -- Ended contracts are history: insert new ones, never rewrite old ones.
  insert into public.sponsor_contracts (save_id, contract_id, sponsor_id, team_name, is_player, tier, slot_key,
      exclusivity_group, start_year, end_year, annual_value, status, end_reason)
  select p_save_id, h->>'contractId', h->>'sponsorId', h->>'team', false, h->>'tier', coalesce(h->>'slotKey', ''),
         s.exclusivity_group, coalesce((h->>'startYear')::int, (h->>'endedYear')::int),
         greatest(coalesce((h->>'endYear')::int, (h->>'endedYear')::int), coalesce((h->>'startYear')::int, (h->>'endedYear')::int)),
         coalesce((h->>'annualValue')::numeric, 0), 'ended', h->>'reason'
  from jsonb_array_elements(coalesce(payload->'ended', '[]'::jsonb)) h
  join public.sponsors s on s.id = h->>'sponsorId'
  where not exists (select 1 from public.sponsor_contracts x
                    where x.save_id = p_save_id and x.status = 'ended' and x.contract_id = h->>'contractId');

  insert into public.team_branding (save_id, team_name, is_player, colors, livery, kit, placements, logo, updated_at)
  select p_save_id, b->>'team', coalesce((b->>'isPlayer')::boolean, false), coalesce(b->'colors', '{}'), coalesce(b->'livery', '{}'),
         coalesce(b->'kit', '{}'), coalesce(b->'placements', '{}'), coalesce(b->'logo', '{}'), now()
  from jsonb_array_elements(coalesce(payload->'branding', '[]'::jsonb)) b
  on conflict (save_id, team_name) do update set is_player = excluded.is_player, colors = excluded.colors, livery = excluded.livery,
    kit = excluded.kit, placements = excluded.placements, logo = excluded.logo, updated_at = now();
  get diagnostics n_branding = row_count;

  insert into public.team_livery_history (save_id, team_name, season, snapshot)
  select p_save_id, h->>'team', (h->>'season')::int, h->'snapshot'
  from jsonb_array_elements(coalesce(payload->'liveries', '[]'::jsonb)) h
  on conflict (save_id, team_name, season) do nothing;

  return jsonb_build_object('contracts', n_contracts, 'branding', n_branding);
end;
$$;

-- ─── Single signing, for server-side or multiplayer use ─────────────────────
-- Locks the save, checks the sponsor is free and the category open, inserts.
-- The unique indexes back this up if two calls race.
create or replace function public.sign_sponsor_contract(
  p_save_id uuid, p_contract_id text, p_sponsor_id text, p_team_name text, p_tier text, p_slot_key text,
  p_start_year int, p_end_year int, p_annual_value numeric, p_per_race numeric, p_signing_bonus numeric,
  p_bonuses jsonb default '[]'::jsonb, p_is_player boolean default true)
returns uuid language plpgsql security invoker set search_path = public as $$
declare v_group text; v_holder text; v_id uuid;
begin
  perform 1 from public.game_saves where id = p_save_id and user_id = auth.uid() for update;
  if not found then raise exception 'Save not found'; end if;
  select exclusivity_group into v_group from public.sponsors where id = p_sponsor_id;
  if v_group is null then raise exception 'Unknown sponsor %', p_sponsor_id; end if;
  select team_name into v_holder from public.sponsor_contracts
    where save_id = p_save_id and sponsor_id = p_sponsor_id and status = 'active';
  if v_holder is not null then raise exception '% is already contracted to %', p_sponsor_id, v_holder using errcode = 'unique_violation'; end if;
  if exists (select 1 from public.sponsor_contracts where save_id = p_save_id and team_name = p_team_name
             and exclusivity_group = v_group and status = 'active') then
    raise exception '% already has a % sponsor', p_team_name, v_group using errcode = 'unique_violation';
  end if;
  insert into public.sponsor_contracts (save_id, contract_id, sponsor_id, team_name, is_player, tier, slot_key, exclusivity_group,
      start_year, end_year, annual_value, per_race, signing_bonus, bonuses)
  values (p_save_id, p_contract_id, p_sponsor_id, p_team_name, p_is_player, p_tier, p_slot_key, v_group,
      p_start_year, p_end_year, p_annual_value, p_per_race, p_signing_bonus, p_bonuses)
  returning id into v_id;
  return v_id;
end;
$$;

grant execute on function public.sync_team_identity(uuid, jsonb) to authenticated;
grant execute on function public.sign_sponsor_contract(uuid, text, text, text, text, text, int, int, numeric, numeric, numeric, jsonb, boolean) to authenticated;

-- ─── Catalogue seed (generated from data/sponsors.js) ───────────────────────
insert into public.sponsors (id, name, industry, exclusivity_group, region, prestige, max_tier, fictional) values
  ('emirates', 'Emirates', 'Aviation', 'airline', 'Middle East', 94, 'title', false),
  ('qatar-airways', 'Qatar Airways', 'Aviation', 'airline', 'Middle East', 92, 'title', false),
  ('etihad', 'Etihad Airways', 'Aviation', 'airline', 'Middle East', 88, 'title', false),
  ('singapore-airlines', 'Singapore Airlines', 'Aviation', 'airline', 'Asia', 90, 'principal', false),
  ('turkish-airlines', 'Turkish Airlines', 'Aviation', 'airline', 'Europe', 84, 'principal', false),
  ('lufthansa', 'Lufthansa', 'Aviation', 'airline', 'Europe', 85, 'principal', false),
  ('british-airways', 'British Airways', 'Aviation', 'airline', 'Europe', 86, 'principal', false),
  ('air-india', 'Air India', 'Aviation', 'airline', 'Asia', 74, 'principal', false),
  ('ana', 'ANA', 'Aviation', 'airline', 'Asia', 80, 'official', false),
  ('cathay-pacific', 'Cathay Pacific', 'Aviation', 'airline', 'Asia', 82, 'official', false),
  ('delta', 'Delta Air Lines', 'Aviation', 'airline', 'North America', 84, 'principal', false),
  ('hsbc', 'HSBC', 'Banking', 'bank', 'Europe', 88, 'title', false),
  ('standard-chartered', 'Standard Chartered', 'Banking', 'bank', 'Asia', 84, 'principal', false),
  ('barclays', 'Barclays', 'Banking', 'bank', 'Europe', 84, 'principal', false),
  ('santander', 'Santander', 'Banking', 'bank', 'Europe', 85, 'title', false),
  ('american-express', 'American Express', 'Payments', 'payments', 'North America', 90, 'title', false),
  ('visa', 'Visa', 'Payments', 'payments', 'North America', 93, 'title', false),
  ('mastercard', 'Mastercard', 'Payments', 'payments', 'North America', 92, 'title', false),
  ('revolut', 'Revolut', 'Fintech', 'fintech', 'Europe', 76, 'principal', false),
  ('wise', 'Wise', 'Fintech', 'fintech', 'Europe', 70, 'official', false),
  ('klarna', 'Klarna', 'Fintech', 'fintech', 'Europe', 72, 'official', false),
  ('nubank', 'Nubank', 'Fintech', 'fintech', 'South America', 70, 'official', false),
  ('microsoft', 'Microsoft', 'Software', 'cloud', 'North America', 97, 'title', false),
  ('google', 'Google', 'Technology', 'search', 'North America', 97, 'title', false),
  ('ibm', 'IBM', 'Technology', 'consulting-tech', 'North America', 86, 'principal', false),
  ('oracle', 'Oracle', 'Software', 'database', 'North America', 90, 'title', false),
  ('sap', 'SAP', 'Software', 'enterprise', 'Europe', 87, 'title', false),
  ('adobe', 'Adobe', 'Software', 'creative', 'North America', 85, 'principal', false),
  ('lenovo', 'Lenovo', 'Hardware', 'pc', 'Asia', 82, 'principal', false),
  ('asus', 'Asus', 'Hardware', 'pc', 'Asia', 76, 'official', false),
  ('dell', 'Dell', 'Hardware', 'pc', 'North America', 84, 'principal', false),
  ('hp', 'HP', 'Hardware', 'pc', 'North America', 84, 'title', false),
  ('cisco', 'Cisco', 'Technology', 'networking', 'North America', 85, 'principal', false),
  ('salesforce', 'Salesforce', 'Software', 'crm', 'North America', 86, 'principal', false),
  ('aws', 'AWS', 'Software', 'cloud', 'North America', 93, 'title', false),
  ('atlassian', 'Atlassian', 'Software', 'collab', 'Asia-Pacific', 74, 'principal', false),
  ('meta', 'Meta', 'Technology', 'social', 'North America', 88, 'principal', false),
  ('snapdragon', 'Snapdragon', 'Hardware', 'chips', 'North America', 80, 'principal', false),
  ('perplexity', 'Perplexity', 'Technology', 'ai', 'North America', 66, 'official', false),
  ('infosys', 'Infosys', 'Professional Services', 'it-services', 'Asia', 74, 'official', false),
  ('tcs', 'Tata Consultancy Services', 'Professional Services', 'it-services', 'Asia', 78, 'principal', false),
  ('rakuten', 'Rakuten', 'Technology', 'ecommerce', 'Asia', 72, 'official', false),
  ('shell', 'Shell', 'Energy', 'fuel', 'Europe', 92, 'title', false),
  ('castrol', 'Castrol', 'Lubricants', 'lubricant', 'Europe', 84, 'principal', false),
  ('mobil-1', 'Mobil 1', 'Lubricants', 'lubricant', 'North America', 85, 'principal', false),
  ('petronas', 'Petronas', 'Energy', 'fuel', 'Asia', 90, 'title', false),
  ('aramco', 'Aramco', 'Energy', 'fuel', 'Middle East', 94, 'title', false),
  ('totalenergies', 'TotalEnergies', 'Energy', 'fuel', 'Europe', 86, 'title', false),
  ('bp', 'BP', 'Energy', 'fuel', 'Europe', 86, 'title', false),
  ('bosch', 'Bosch', 'Automotive Components', 'components', 'Europe', 82, 'official', false),
  ('brembo', 'Brembo', 'Automotive Components', 'brakes', 'Europe', 78, 'technical', false),
  ('pirelli', 'Pirelli', 'Automotive Components', 'tyres', 'Europe', 82, 'official', false),
  ('rolex', 'Rolex', 'Luxury', 'watch', 'Europe', 98, 'principal', false),
  ('tag-heuer', 'TAG Heuer', 'Luxury', 'watch', 'Europe', 88, 'principal', false),
  ('hugo-boss', 'Hugo Boss', 'Fashion', 'apparel-premium', 'Europe', 84, 'official', false),
  ('tommy-hilfiger', 'Tommy Hilfiger', 'Fashion', 'apparel-premium', 'North America', 82, 'principal', false),
  ('puma', 'Puma', 'Fashion', 'sportswear', 'Europe', 84, 'official', false),
  ('adidas', 'Adidas', 'Fashion', 'sportswear', 'Europe', 90, 'principal', false),
  ('nike', 'Nike', 'Fashion', 'sportswear', 'North America', 93, 'principal', false),
  ('under-armour', 'Under Armour', 'Fashion', 'sportswear', 'North America', 74, 'official', false),
  ('castore', 'Castore', 'Fashion', 'sportswear', 'Europe', 64, 'official', false),
  ('ray-ban', 'Ray-Ban', 'Luxury', 'eyewear', 'Europe', 82, 'official', false),
  ('montblanc', 'Montblanc', 'Luxury', 'writing', 'Europe', 86, 'official', false),
  ('vodafone', 'Vodafone', 'Telecommunications', 'telecom', 'Europe', 84, 'title', false),
  ('deutsche-telekom', 'Deutsche Telekom', 'Telecommunications', 'telecom', 'Europe', 84, 'principal', false),
  ('airtel', 'Airtel', 'Telecommunications', 'telecom', 'Asia', 74, 'principal', false),
  ('jio', 'Jio', 'Telecommunications', 'telecom', 'Asia', 76, 'principal', false),
  ('verizon', 'Verizon', 'Telecommunications', 'telecom', 'North America', 86, 'title', false),
  ('att', 'AT&T', 'Telecommunications', 'telecom', 'North America', 86, 'title', false),
  ('orange', 'Orange', 'Telecommunications', 'telecom', 'Europe', 78, 'principal', false),
  ('zain', 'Zain', 'Telecommunications', 'telecom', 'Middle East', 66, 'official', false),
  ('coca-cola', 'Coca-Cola', 'Beverages', 'soft-drink', 'North America', 95, 'principal', false),
  ('pepsi', 'Pepsi', 'Beverages', 'soft-drink', 'North America', 90, 'principal', false),
  ('red-bull', 'Red Bull', 'Beverages', 'energy-drink', 'Europe', 92, 'title', false),
  ('monster-energy', 'Monster Energy', 'Beverages', 'energy-drink', 'North America', 84, 'principal', false),
  ('heineken', 'Heineken', 'Beverages', 'beer', 'Europe', 88, 'principal', false),
  ('nescafe', 'Nescafé', 'Beverages', 'coffee', 'Europe', 82, 'official', false),
  ('mcdonalds', 'McDonald''s', 'Food', 'fast-food', 'North America', 88, 'official', false),
  ('dhl', 'DHL', 'Logistics', 'logistics', 'Europe', 88, 'principal', false),
  ('fedex', 'FedEx', 'Logistics', 'logistics', 'North America', 86, 'principal', false),
  ('ups', 'UPS', 'Logistics', 'logistics', 'North America', 84, 'principal', false),
  ('maersk', 'Maersk', 'Logistics', 'shipping', 'Europe', 80, 'official', false),
  ('booking', 'Booking.com', 'Travel', 'travel-booking', 'Europe', 82, 'principal', false),
  ('uber', 'Uber', 'Travel', 'mobility', 'North America', 84, 'principal', false),
  ('grab', 'Grab', 'Travel', 'mobility', 'Asia', 68, 'official', false),
  ('allianz', 'Allianz', 'Insurance', 'insurance', 'Europe', 86, 'principal', false),
  ('axa', 'AXA', 'Insurance', 'insurance', 'Europe', 84, 'principal', false),
  ('deloitte', 'Deloitte', 'Professional Services', 'advisory', 'Global', 84, 'official', false),
  ('pwc', 'PwC', 'Professional Services', 'advisory', 'Global', 84, 'official', false),
  ('accenture', 'Accenture', 'Professional Services', 'advisory', 'Global', 86, 'principal', false),
  ('ey', 'EY', 'Professional Services', 'advisory', 'Global', 82, 'official', false),
  ('bybit', 'Bybit', 'Crypto', 'crypto-exchange', 'Asia', 66, 'principal', false),
  ('northwind-freight', 'Northwind Freight', 'Logistics', 'logistics', 'Europe', 62, 'official', true),
  ('halcyon-cloud', 'Halcyon Cloud', 'Software', 'cloud', 'North America', 70, 'principal', true),
  ('vantor-energy', 'Vantor Energy', 'Energy', 'fuel', 'South America', 68, 'principal', true),
  ('corsa-timepieces', 'Corsa Timepieces', 'Luxury', 'watch', 'Europe', 72, 'official', true),
  ('meridian-bank', 'Meridian Bank', 'Banking', 'bank', 'Europe', 66, 'principal', true),
  ('polar-logic', 'Polar Logic AI', 'Technology', 'ai', 'Europe', 60, 'official', true),
  ('kestrel-aero', 'Kestrel Aerospace', 'Aviation', 'aerospace', 'Europe', 70, 'official', true),
  ('solace-insurance', 'Solace Insurance', 'Insurance', 'insurance', 'North America', 58, 'official', true),
  ('lumen-grid', 'Lumen Grid', 'Energy', 'power-grid', 'Asia', 63, 'official', true),
  ('aurelia-coffee', 'Aurelia Coffee', 'Beverages', 'coffee', 'South America', 55, 'associate', true),
  ('ferro-composites', 'Ferro Composites', 'Automotive Components', 'composites', 'Europe', 64, 'technical', true),
  ('quanta-labs', 'Quanta Labs', 'Technology', 'quantum', 'North America', 67, 'official', true),
  ('bluepeak-water', 'Bluepeak Water', 'Beverages', 'water', 'Europe', 54, 'associate', true),
  ('oryx-telecom', 'Oryx Telecom', 'Telecommunications', 'telecom', 'Africa', 60, 'official', true),
  ('sable-mobility', 'Sable Mobility', 'Travel', 'mobility', 'Europe', 57, 'official', true),
  ('arcwell-robotics', 'Arcwell Robotics', 'Hardware', 'robotics', 'Asia', 69, 'technical', true),
  ('voltaic-cells', 'Voltaic Cells', 'Automotive Components', 'batteries', 'Asia', 66, 'technical', true),
  ('nimbus-fibre', 'Nimbus Fibre', 'Telecommunications', 'broadband', 'Europe', 56, 'associate', true),
  ('tessera-security', 'Tessera Security', 'Software', 'cyber', 'Europe', 65, 'official', true),
  ('ridgeline-apparel', 'Ridgeline Apparel', 'Fashion', 'outdoor', 'North America', 58, 'official', true),
  ('calder-optics', 'Calder Optics', 'Luxury', 'eyewear', 'Europe', 61, 'associate', true),
  ('ember-energy', 'Ember Energy Drink', 'Beverages', 'energy-drink', 'Australia', 59, 'official', true),
  ('cobalt-pay', 'Cobalt Pay', 'Payments', 'payments', 'Asia', 63, 'official', true),
  ('strata-data', 'Strata Data', 'Software', 'analytics', 'North America', 64, 'official', true),
  ('kairo-air', 'Kairo Air', 'Aviation', 'airline', 'Africa', 58, 'official', true),
  ('atlas-rail', 'Atlas Rail', 'Travel', 'rail', 'Europe', 55, 'associate', true),
  ('juniper-health', 'Juniper Health', 'Health', 'health', 'North America', 57, 'official', true),
  ('pioneer-tools', 'Pioneer Tools', 'Automotive Components', 'tools', 'North America', 60, 'technical', true),
  ('halden-ales', 'Halden Ales', 'Beverages', 'beer', 'Europe', 53, 'associate', true),
  ('orbit-games', 'Orbit Games', 'Gaming', 'gaming', 'Asia', 62, 'official', true),
  ('silverline-capital', 'Silverline Capital', 'Banking', 'asset-mgmt', 'Asia', 67, 'official', true),
  ('tidewater-shipping', 'Tidewater Shipping', 'Logistics', 'shipping', 'Asia', 59, 'associate', true),
  ('helix-pharma', 'Helix Pharma', 'Health', 'pharma', 'Europe', 63, 'official', true),
  ('granite-insure', 'Granite Mutual', 'Insurance', 'insurance-mutual', 'Europe', 55, 'associate', true),
  ('nova-semis', 'Nova Semiconductors', 'Hardware', 'chips', 'Asia', 71, 'principal', true),
  ('sunfield-solar', 'Sunfield Solar', 'Energy', 'renewables', 'Middle East', 64, 'official', true),
  ('velocity-vpn', 'Velocity VPN', 'Software', 'privacy', 'Europe', 52, 'associate', true),
  ('marlow-co', 'Marlow & Co', 'Fashion', 'tailoring', 'Europe', 60, 'associate', true),
  ('paddock-pass', 'Paddock Pass', 'Travel', 'hospitality', 'Europe', 54, 'associate', true),
  ('keystone-lube', 'Keystone Lubricants', 'Lubricants', 'lubricant', 'North America', 58, 'technical', true),
  ('aurora-mobile', 'Aurora Mobile', 'Telecommunications', 'handsets', 'Asia', 65, 'official', true),
  ('cinder-forge', 'Cinder Forge', 'Automotive Components', 'metals', 'Europe', 57, 'technical', true)
on conflict (id) do update set name = excluded.name, industry = excluded.industry, exclusivity_group = excluded.exclusivity_group,
  region = excluded.region, prestige = excluded.prestige, max_tier = excluded.max_tier, fictional = excluded.fictional;
