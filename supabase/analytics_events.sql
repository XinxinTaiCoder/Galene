-- Run this in Supabase SQL Editor (Database → SQL Editor), or:
--   supabase db query --linked -f supabase/analytics_events.sql
-- First-party analytics: page/screen views, clicks and visits (sessions).
-- Rows are written only by /api/track with the service role key.

create table if not exists analytics_events (
  id          bigserial primary key,
  type        text not null check (type in ('visit', 'view', 'click')),
  visitor_id  text not null,           -- random id kept in localStorage per browser
  session_id  text not null,           -- new after 30 min of inactivity
  user_id     uuid,                    -- Supabase auth user, if known
  path        text,                    -- URL path, or "/#<tab>" for in-app screens
  target      text,                    -- clicked element label (clicks only)
  created_at  timestamptz not null default now()
);

create index if not exists analytics_events_type_created_idx on analytics_events(type, created_at);

-- RLS on with no policies: anon/authenticated clients can't read or write.
alter table analytics_events enable row level security;
