-- Dream journal (梦境日志). Run in Supabase SQL Editor (Database → SQL Editor).
-- The storage bucket "dream-images" (private) is created separately via the
-- Storage API / dashboard.

-- ── dreams ───────────────────────────────────────────────────
create table if not exists dreams (
  id            uuid primary key default gen_random_uuid(),
  author_id     uuid not null default auth.uid() references profiles(id) on delete cascade,
  body          text not null check (char_length(body) between 1 and 2000),
  image_path    text,                -- object path in the private dream-images bucket
  image_prompt  text,                -- English prompt the image was generated from
  visibility    text not null default 'private' check (visibility in ('private', 'public')),
  hidden        boolean not null default false,   -- set by admin moderation
  created_at    timestamptz not null default now()
);

create index if not exists dreams_public_idx on dreams(visibility, created_at desc);
create index if not exists dreams_author_idx on dreams(author_id, created_at desc);

alter table dreams enable row level security;

drop policy if exists "dreams read own or public" on dreams;
create policy "dreams read own or public" on dreams for select
  using (author_id = auth.uid() or (visibility = 'public' and hidden = false));

drop policy if exists "dreams insert own" on dreams;
create policy "dreams insert own" on dreams for insert
  with check (author_id = auth.uid());

drop policy if exists "dreams update own" on dreams;
create policy "dreams update own" on dreams for update
  using (author_id = auth.uid()) with check (author_id = auth.uid());

-- Clients may only write body/visibility on insert and visibility on update;
-- image fields and "hidden" are written by the server (service role) only.
revoke insert, update, delete on dreams from anon, authenticated;
grant insert (body, visibility) on dreams to authenticated;
grant update (visibility) on dreams to authenticated;

-- ── dream_generations: per-user / global daily quota ledger ──
create table if not exists dream_generations (
  id          bigserial primary key,
  user_id     uuid not null,
  created_at  timestamptz not null default now()
);
create index if not exists dream_generations_created_idx on dream_generations(created_at);
alter table dream_generations enable row level security;  -- no policies: server only

-- ── dream images: readable by whoever can read the dream ─────
drop policy if exists "dream images follow dream visibility" on storage.objects;
create policy "dream images follow dream visibility" on storage.objects for select
  to authenticated
  using (
    bucket_id = 'dream-images'
    and exists (
      select 1 from public.dreams d
      where d.image_path = storage.objects.name
        and (d.author_id = auth.uid() or (d.visibility = 'public' and d.hidden = false))
    )
  );

notify pgrst, 'reload schema';
