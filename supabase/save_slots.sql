-- ============================================================
-- F1 Manager: multiple cloud saves. Run once in the Supabase SQL Editor.
-- Safe to run again. Leaves the old single save (user_game_state) in place;
-- the game copies it into game_saves the first time you open your saves.
-- ============================================================

create table if not exists public.game_saves (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name        text not null default 'New career' check (char_length(name) between 1 and 60),
  summary     jsonb not null default '{}'::jsonb,   -- team, season, round, points: shown on the save card
  game_data   jsonb not null default '{}'::jsonb,   -- the whole career
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists game_saves_user_updated_idx on public.game_saves (user_id, updated_at desc);

alter table public.game_saves enable row level security;

drop policy if exists "Users read own saves"   on public.game_saves;
drop policy if exists "Users create own saves" on public.game_saves;
drop policy if exists "Users update own saves" on public.game_saves;
drop policy if exists "Users delete own saves" on public.game_saves;

create policy "Users read own saves"   on public.game_saves for select using (auth.uid() = user_id);
create policy "Users create own saves" on public.game_saves for insert with check (auth.uid() = user_id);
create policy "Users update own saves" on public.game_saves for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "Users delete own saves" on public.game_saves for delete using (auth.uid() = user_id);

-- At most 20 cloud saves per account (the game enforces this too).
create or replace function public.limit_game_saves()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if (select count(*) from public.game_saves where user_id = new.user_id) >= 20 then
    raise exception 'You can keep up to 20 cloud saves.';
  end if;
  return new;
end;
$$;

drop trigger if exists game_saves_limit on public.game_saves;
create trigger game_saves_limit before insert on public.game_saves
  for each row execute function public.limit_game_saves();
