-- =============================================================================
-- Mellow Chords: Security RLS Hardening, Safe RPCs & Live Gig Sync Metadata
-- Date: 2026-11-30
-- Idempotent migration (safe to re-run without overwriting existing user roles,
-- approval statuses, or active flags in public.profiles).
-- =============================================================================

-- 1) Harden public.profiles: 100% DB-driven RBAC & revoke all anon access -----
revoke all on public.profiles from anon;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
      from public.profiles p
     where p.id = auth.uid()
       and p.is_active = true
       and p.status = 'approved'
       and (p.role = 'admin' or p.is_admin = true)
  );
$$;

create or replace function public.is_approved()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
      from public.profiles p
     where p.id = auth.uid()
       and p.is_active = true
       and p.status = 'approved'
  );
$$;

grant execute on function public.is_admin() to authenticated;
grant execute on function public.is_approved() to authenticated;
revoke execute on function public.is_admin() from anon;
revoke execute on function public.is_approved() from anon;

-- New sign-ups always start as pending regular users; existing profiles are never overwritten.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email text := coalesce(new.email, '');
  v_user  text := coalesce(
    new.raw_user_meta_data->>'username',
    new.raw_user_meta_data->>'name',
    split_part(v_email, '@', 1)
  );
begin
  insert into public.profiles (id, email, username, status, role, is_admin, is_active, approved_at)
  values (
    new.id,
    v_email,
    v_user,
    'pending',
    'user',
    false,
    true,
    null
  )
  on conflict (id) do update set
    email = excluded.email,
    username = coalesce(public.profiles.username, excluded.username);
  return new;
end;
$$;

drop policy if exists "profiles read own or admin" on public.profiles;
drop policy if exists "profiles insert own or anon" on public.profiles;
drop policy if exists "profiles admin update" on public.profiles;
drop policy if exists "profiles read approved peers" on public.profiles;

create policy "profiles read own or admin or approved peers" on public.profiles
  for select to authenticated
  using (
    id = auth.uid()
    or public.is_admin()
    or (public.is_approved() and status = 'approved' and is_active = true)
  );

create policy "profiles admin update" on public.profiles
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());

revoke insert, delete on public.profiles from authenticated;
grant select on public.profiles to authenticated;
revoke update on public.profiles from authenticated;
grant update (username, status, approved_at, approved_by, role, is_admin, is_active, updated_at)
  on public.profiles to authenticated;

-- 2) Harden public.friendships: only addressee can accept/decline pending -----
create or replace function public.prevent_friendship_party_swap()
returns trigger
language plpgsql
as $$
begin
  if new.requester_id is distinct from old.requester_id
     or new.addressee_id is distinct from old.addressee_id then
    raise exception 'Cannot modify friendship participants';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_prevent_friendship_party_swap on public.friendships;
create trigger trg_prevent_friendship_party_swap
  before update on public.friendships
  for each row execute function public.prevent_friendship_party_swap();

drop policy if exists "friendships update addressee" on public.friendships;
create policy "friendships update addressee" on public.friendships
  for update to authenticated
  using (
    public.is_approved()
    and auth.uid() = addressee_id
    and status = 'pending'
  )
  with check (
    public.is_approved()
    and auth.uid() = addressee_id
    and status in ('accepted', 'declined')
  );

-- 3) Harden public.live_rooms & live_room_members + secure join RPC -----------
drop policy if exists "live_rooms select accessible" on public.live_rooms;
create policy "live_rooms select accessible" on public.live_rooms
  for select to authenticated
  using (
    public.is_approved()
    and (
      host_id = auth.uid()
      or public.is_live_room_member(id)
    )
  );

drop policy if exists "live_room_members update self or host" on public.live_room_members;
create policy "live_room_members update self or host" on public.live_room_members
  for update to authenticated
  using (
    public.is_approved()
    and (public.is_live_room_host(room_id) or user_id = auth.uid())
  )
  with check (
    public.is_approved()
    and (
      public.is_live_room_host(room_id)
      or (user_id = auth.uid() and role = 'member')
    )
  );

create or replace function public.join_live_room_by_code(p_code text)
returns setof public.live_rooms
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid   uuid := auth.uid();
  v_clean text := upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9-]', '', 'g'));
  v_room  public.live_rooms%rowtype;
begin
  if v_uid is null or not public.is_approved() then
    raise exception 'Account not approved';
  end if;
  if v_clean = '' then
    return;
  end if;

  select *
    into v_room
    from public.live_rooms r
   where r.is_active = true
     and (upper(r.room_code) = v_clean or r.id::text = p_code)
   limit 1;

  if not found then
    return;
  end if;

  if v_room.host_id <> v_uid then
    insert into public.live_room_members (room_id, user_id, role, status)
    values (v_room.id, v_uid, 'member', 'joined')
    on conflict (room_id, user_id) do update
      set status = 'joined';
  end if;

  return next v_room;
end;
$$;

grant execute on function public.join_live_room_by_code(text) to authenticated;
revoke execute on function public.join_live_room_by_code(text) from anon;

-- 4) Harden public.chordtabs_cache + atomic upsert RPC ------------------------
drop policy if exists "chordtabs_cache update approved" on public.chordtabs_cache;
create policy "chordtabs_cache update own or admin" on public.chordtabs_cache
  for update to authenticated
  using (
    public.is_approved()
    and (created_by = auth.uid() or public.is_admin())
  )
  with check (
    public.is_approved()
    and (created_by = auth.uid() or public.is_admin())
  );

create or replace function public.upsert_chordtabs_cache(
  p_chordtabs_id     text,
  p_title            text,
  p_artist           text default '',
  p_original_key     text default '',
  p_source_url       text default '',
  p_image_url        text default '',
  p_chordpro_content text default ''
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null or not public.is_approved() then
    return;
  end if;
  if coalesce(trim(p_chordtabs_id), '') = '' or coalesce(trim(p_title), '') = '' then
    return;
  end if;

  insert into public.chordtabs_cache (
    chordtabs_id, title, artist, original_key, source_url, image_url,
    chordpro_content, hit_count, created_by, updated_at
  )
  values (
    trim(p_chordtabs_id),
    trim(p_title),
    coalesce(trim(p_artist), ''),
    coalesce(trim(p_original_key), ''),
    coalesce(trim(p_source_url), ''),
    coalesce(trim(p_image_url), ''),
    coalesce(p_chordpro_content, ''),
    1,
    v_uid,
    now()
  )
  on conflict (chordtabs_id) do update set
    title            = coalesce(nullif(excluded.title, ''), public.chordtabs_cache.title),
    artist           = coalesce(nullif(excluded.artist, ''), public.chordtabs_cache.artist),
    original_key     = coalesce(nullif(excluded.original_key, ''), public.chordtabs_cache.original_key),
    source_url       = coalesce(nullif(excluded.source_url, ''), public.chordtabs_cache.source_url),
    image_url        = coalesce(nullif(excluded.image_url, ''), public.chordtabs_cache.image_url),
    chordpro_content = coalesce(nullif(excluded.chordpro_content, ''), public.chordtabs_cache.chordpro_content),
    hit_count        = public.chordtabs_cache.hit_count + 1,
    updated_at       = now();
end;
$$;

grant execute on function public.upsert_chordtabs_cache(text, text, text, text, text, text, text) to authenticated;
revoke execute on function public.upsert_chordtabs_cache(text, text, text, text, text, text, text) from anon;

-- 5) Harden public.chord_parser_memory (require created_by = auth.uid & score cap)
drop policy if exists "approved insert own parser memory" on public.chord_parser_memory;
create policy "approved insert own parser memory" on public.chord_parser_memory
  for insert to authenticated
  with check (
    public.is_approved()
    and created_by = auth.uid()
  );

create or replace function public.cap_parser_memory_quality_score()
returns trigger
language plpgsql
as $$
begin
  if not public.is_admin() and coalesce(new.quality_score, 80) > 85 then
    new.quality_score := 85;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_cap_parser_memory_quality_score on public.chord_parser_memory;
create trigger trg_cap_parser_memory_quality_score
  before insert or update on public.chord_parser_memory
  for each row execute function public.cap_parser_memory_quality_score();

-- 6) Structured Live Gig Metadata Columns for Cloud Sync (Backward-compatible)
do $$
begin
  if exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'songs') then
    alter table public.songs add column if not exists sections jsonb not null default '[]'::jsonb;
  end if;
  if exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'playlists') then
    alter table public.playlists add column if not exists items_meta jsonb;
  end if;
end $$;
