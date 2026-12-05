-- ============================================================
-- Driver development log — run in the Supabase SQL Editor
-- (after schema.sql and save_patch.sql). Safe to run twice.
--
-- The career save (user_game_state.game_data) stays the source of truth:
-- every driver's attributes, OVR history, training and confidence are saved
-- there with the rest of the game. This table is a queryable copy of each
-- rating change (one row per driver per race / training step / season end),
-- for history views, analytics and tooling outside the game.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.driver_development_log (
  id            bigserial PRIMARY KEY,
  user_id       uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  -- One career per user today; kept so a future multi-save setup needs no migration
  career_id     text NOT NULL DEFAULT 'main',
  season        integer NOT NULL,
  round         text NOT NULL,              -- race round number, or 'end' for the season review
  kind          text NOT NULL CHECK (kind IN ('race', 'training', 'season')),
  driver_name   text NOT NULL,
  team_name     text,
  ovr           numeric(5,2) NOT NULL,
  ovr_delta     numeric(5,2) NOT NULL DEFAULT 0,
  rating        numeric(4,1),               -- 1–10 race grade
  confidence    numeric(4,1),
  xp            integer,
  attributes    jsonb NOT NULL DEFAULT '{}'::jsonb,   -- all eight attributes after the change
  changes       jsonb NOT NULL DEFAULT '{}'::jsonb,   -- attribute deltas from this event
  training      jsonb,                                -- programme progress, if any
  notes         text[] NOT NULL DEFAULT '{}',
  created_at    timestamptz NOT NULL DEFAULT timezone('utc', now()),
  -- Re-sending the same race never creates a second row
  UNIQUE (user_id, career_id, season, round, kind, driver_name)
);

CREATE INDEX IF NOT EXISTS driver_development_log_driver_idx
  ON public.driver_development_log (user_id, driver_name, season);

ALTER TABLE public.driver_development_log ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own development log"   ON public.driver_development_log;
DROP POLICY IF EXISTS "Users can insert own development log" ON public.driver_development_log;
DROP POLICY IF EXISTS "Users can update own development log" ON public.driver_development_log;
DROP POLICY IF EXISTS "Users can delete own development log" ON public.driver_development_log;

CREATE POLICY "Users can view own development log"
  ON public.driver_development_log FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users can insert own development log"
  ON public.driver_development_log FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users can update own development log"
  ON public.driver_development_log FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users can delete own development log"
  ON public.driver_development_log FOR DELETE USING (auth.uid() = user_id);
