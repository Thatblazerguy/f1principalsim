-- ============================================================
-- Race strategy log — run in the Supabase SQL Editor
-- (after schema.sql and save_patch.sql). Safe to run twice.
--
-- The career save (user_game_state.game_data) stays the source of truth:
-- each weekend's locked strategy (weekendProgress.selectedStrategies), its
-- prediction (weekendProgress.strategyPredictions) and the post-race review
-- are saved there with the rest of the game. This table is a queryable copy:
-- one row per player driver per race with the strategy, what the generator
-- predicted and what happened, for history views and offline calibration.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.race_strategy_log (
  id              bigserial PRIMARY KEY,
  user_id         uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  career_id       text NOT NULL DEFAULT 'main',
  season          integer NOT NULL,
  round           text NOT NULL,
  circuit         text,
  driver_name     text NOT NULL,
  team_name       text,
  strategy_label  text NOT NULL,          -- what the race engine read, e.g. "M -> H (Custom: pit L24)"
  strategy_name   text,                   -- generator name, null for a hand-edited plan
  strategy_type   text,                   -- aggressive / balanced / conservative / alternative
  source          text NOT NULL CHECK (source IN ('generated', 'edited')),
  conditions      text NOT NULL CHECK (conditions IN ('dry', 'wet')),
  predicted       jsonb NOT NULL DEFAULT '{}'::jsonb,  -- finish distribution, clean-air time, pit loss, wear loss, slopes
  actual          jsonb NOT NULL DEFAULT '{}'::jsonb,  -- finish, pit laps, time breakdown, per-stint degradation
  finish_error    numeric(5,2),           -- actual − predicted average finish (places)
  followed_plan   boolean,
  verdict         text,                   -- beat / met / below / dnf / no-prediction
  created_at      timestamptz NOT NULL DEFAULT timezone('utc', now()),
  UNIQUE (user_id, career_id, season, round, driver_name)
);

CREATE INDEX IF NOT EXISTS race_strategy_log_user_idx
  ON public.race_strategy_log (user_id, season, round);

ALTER TABLE public.race_strategy_log ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own strategy log"   ON public.race_strategy_log;
DROP POLICY IF EXISTS "Users can insert own strategy log" ON public.race_strategy_log;
DROP POLICY IF EXISTS "Users can update own strategy log" ON public.race_strategy_log;
DROP POLICY IF EXISTS "Users can delete own strategy log" ON public.race_strategy_log;

CREATE POLICY "Users can view own strategy log"
  ON public.race_strategy_log FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users can insert own strategy log"
  ON public.race_strategy_log FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users can update own strategy log"
  ON public.race_strategy_log FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users can delete own strategy log"
  ON public.race_strategy_log FOR DELETE USING (auth.uid() = user_id);
