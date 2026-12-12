-- ============================================================
-- F1 Principal Sim: race numbers, champion's #1 decisions, weekend
-- substitutes and rookie FP1 outings.
-- Run once in the Supabase SQL Editor after save_slots.sql. Safe to run again.
--
-- The career save (game_saves.game_data) stays the source of truth: every
-- number, decision, absence and rookie outing is saved there with the rest
-- of the career (state.driverNumbers, state.driverAvailability,
-- state.rookieFp1), so existing saves keep working without these tables.
-- After each cloud save the game mirrors them here through
-- sync_driver_registry(), which replaces one save's number board in a single
-- transaction. Unique indexes enforce the rules in the database too: one
-- driver per number and one number per active driver in a save, one #1
-- decision per season, one substitute per team per round, and one rookie
-- outing per seat per round.
-- ============================================================

-- ─── Number board: one row per number in use (assigned, reserved, retired) ──
create table if not exists public.driver_number_assignments (
  id            uuid primary key default gen_random_uuid(),
  save_id       uuid not null references public.game_saves(id) on delete cascade,
  user_id       uuid not null default auth.uid() references auth.users(id) on delete cascade,
  number        smallint not null check (number between 1 and 99),
  driver_name   text not null,
  team_name     text,
  status        text not null check (status in ('assigned', 'reserved', 'retired', 'champion')),
  provisional   boolean not null default false,
  since_season  integer,
  until_season  integer,
  reason        text,
  updated_at    timestamptz not null default now()
);
create unique index if not exists driver_number_unique_number on public.driver_number_assignments (save_id, number);
create unique index if not exists driver_number_unique_active_driver on public.driver_number_assignments (save_id, driver_name) where status = 'assigned';
create index if not exists driver_number_save_idx on public.driver_number_assignments (save_id);

-- ─── World Champion's number 1 decisions ────────────────────────────────────
create table if not exists public.champion_number_decisions (
  id            uuid primary key default gen_random_uuid(),
  save_id       uuid not null references public.game_saves(id) on delete cascade,
  user_id       uuid not null default auth.uid() references auth.users(id) on delete cascade,
  season        integer not null,
  driver_name   text not null,
  team_name     text,
  decision      text not null check (decision in ('claim', 'keep')),
  decided_by    text not null check (decided_by in ('player', 'ai', 'default')),
  reason        text,
  created_at    timestamptz not null default now(),
  unique (save_id, season)
);

-- ─── Weekend absences and their substitutes ─────────────────────────────────
create table if not exists public.driver_substitutions (
  id              uuid primary key default gen_random_uuid(),
  save_id         uuid not null references public.game_saves(id) on delete cascade,
  user_id         uuid not null default auth.uid() references auth.users(id) on delete cascade,
  season          integer not null,
  round           integer not null,
  team_name       text not null,
  is_player       boolean not null default false,
  absent_driver   text not null,
  substitute      text,
  reason          text not null check (reason in ('family', 'personal')),
  status          text not null check (status in ('pending', 'confirmed', 'unfilled')),
  decided_by      text,
  created_at      timestamptz not null default now(),
  unique (save_id, season, round, team_name)
);

-- ─── Rookie FP1 outings ─────────────────────────────────────────────────────
create table if not exists public.rookie_fp1_appearances (
  id              uuid primary key default gen_random_uuid(),
  save_id         uuid not null references public.game_saves(id) on delete cascade,
  user_id         uuid not null default auth.uid() references auth.users(id) on delete cascade,
  season          integer not null,
  round           integer not null,
  team_name       text not null,
  seat            smallint not null check (seat in (0, 1)),
  rookie          text not null,
  replaced_driver text,
  is_player       boolean not null default false,
  created_at      timestamptz not null default now(),
  unique (save_id, season, round, team_name, seat)
);

-- ─── Row level security: a player sees and writes only their own saves ──────
do $$
declare t text;
begin
  foreach t in array array['driver_number_assignments', 'champion_number_decisions', 'driver_substitutions', 'rookie_fp1_appearances'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "Own rows" on public.%I', t);
    execute format('create policy "Own rows" on public.%I for all using (auth.uid() = user_id) with check (auth.uid() = user_id)', t);
  end loop;
end $$;

-- ─── Mirror one save (called by the game after a cloud save) ────────────────
create or replace function public.sync_driver_registry(p_save_id uuid, payload jsonb)
returns jsonb language plpgsql security invoker set search_path = public as $$
declare n_numbers int; n_decisions int; n_subs int; n_rookies int;
begin
  perform 1 from public.game_saves where id = p_save_id and user_id = auth.uid() for update;
  if not found then raise exception 'Save not found'; end if;

  -- The number board is replaced as a whole (a duplicate raises and rolls back)
  delete from public.driver_number_assignments where save_id = p_save_id;
  insert into public.driver_number_assignments (save_id, number, driver_name, team_name, status, provisional, since_season, until_season, reason)
  select p_save_id, (n->>'number')::smallint, n->>'driver', n->>'team', n->>'status', coalesce((n->>'provisional')::boolean, false),
         (n->>'since')::int, (n->>'until')::int, n->>'reason'
  from jsonb_array_elements(coalesce(payload->'numbers', '[]'::jsonb)) n;
  get diagnostics n_numbers = row_count;

  -- Decisions, absences and outings are history: insert, or update the open ones
  insert into public.champion_number_decisions (save_id, season, driver_name, team_name, decision, decided_by, reason)
  select p_save_id, (d->>'season')::int, d->>'driver', d->>'team', d->>'decision', d->>'decidedBy', d->>'reason'
  from jsonb_array_elements(coalesce(payload->'decisions', '[]'::jsonb)) d
  on conflict (save_id, season) do nothing;
  get diagnostics n_decisions = row_count;

  insert into public.driver_substitutions (save_id, season, round, team_name, is_player, absent_driver, substitute, reason, status, decided_by)
  select p_save_id, (e->>'season')::int, (e->>'round')::int, e->>'team', coalesce((e->>'isPlayer')::boolean, false), e->>'driver',
         e->>'substitute', e->>'reason', e->>'status', e->>'decidedBy'
  from jsonb_array_elements(coalesce(payload->'substitutions', '[]'::jsonb)) e
  on conflict (save_id, season, round, team_name) do update
    set substitute = excluded.substitute, status = excluded.status, decided_by = excluded.decided_by
    where public.driver_substitutions.status = 'pending';
  get diagnostics n_subs = row_count;

  insert into public.rookie_fp1_appearances (save_id, season, round, team_name, seat, rookie, replaced_driver, is_player)
  select p_save_id, (a->>'season')::int, (a->>'round')::int, a->>'team', (a->>'seat')::smallint, a->>'rookie', a->>'replaced',
         coalesce((a->>'isPlayer')::boolean, false)
  from jsonb_array_elements(coalesce(payload->'rookies', '[]'::jsonb)) a
  on conflict (save_id, season, round, team_name, seat) do nothing;
  get diagnostics n_rookies = row_count;

  return jsonb_build_object('numbers', n_numbers, 'decisions', n_decisions, 'substitutions', n_subs, 'rookies', n_rookies);
end;
$$;
