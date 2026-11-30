-- =============================================================================
-- Mellow Chords: SQL Setup & User Sync Script
-- คัดลอกโค้ดทั้งหมดในไฟล์นี้ไปวางใน Supabase -> SQL Editor แล้วกด RUN ได้ทันที
-- =============================================================================

-- 1) สร้าง/อัปเดตตาราง profiles และฟิลด์ RBAC
create table if not exists public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  email       text not null,
  username    text,
  status      text not null default 'pending'
              check (status in ('pending', 'approved', 'rejected')),
  is_admin    boolean not null default false,
  created_at  timestamptz not null default now(),
  approved_at timestamptz,
  approved_by uuid references auth.users(id) on delete set null
);

alter table public.profiles
  add column if not exists role text not null default 'user',
  add column if not exists is_active boolean not null default true,
  add column if not exists updated_at timestamptz not null default now();

do $$
begin
  if not exists (
    select 1
      from pg_constraint
     where conname = 'profiles_role_check'
       and conrelid = 'public.profiles'::regclass
  ) then
    alter table public.profiles
      add constraint profiles_role_check check (role in ('admin', 'user'));
  end if;
end $$;

create index if not exists profiles_status_created_idx
  on public.profiles (status, created_at);

create index if not exists profiles_role_active_idx
  on public.profiles (role, is_active, created_at desc);

alter table public.profiles enable row level security;

-- 2) ดึงรายชื่อคนที่เคยสมัครทั้งหมดจาก auth.users เข้าตาราง profiles ทันที (Backfill)
insert into public.profiles (id, email, username, status, role, is_admin, is_active, created_at, approved_at)
select
  u.id,
  coalesce(u.email, ''),
  coalesce(u.raw_user_meta_data->>'username', u.raw_user_meta_data->>'name', split_part(coalesce(u.email, ''), '@', 1)),
  case when split_part(lower(coalesce(u.email, '')), '@', 1) in ('bierbebad', 'admin') or lower(coalesce(u.email, '')) in ('bierbebad@gmail.com', 'bierbebad@mellowchords.local') then 'approved' else 'pending' end,
  case when split_part(lower(coalesce(u.email, '')), '@', 1) in ('bierbebad', 'admin') or lower(coalesce(u.email, '')) in ('bierbebad@gmail.com', 'bierbebad@mellowchords.local') then 'admin' else 'user' end,
  (split_part(lower(coalesce(u.email, '')), '@', 1) in ('bierbebad', 'admin') or lower(coalesce(u.email, '')) in ('bierbebad@gmail.com', 'bierbebad@mellowchords.local')),
  true,
  coalesce(u.created_at, now()),
  case when split_part(lower(coalesce(u.email, '')), '@', 1) in ('bierbebad', 'admin') or lower(coalesce(u.email, '')) in ('bierbebad@gmail.com', 'bierbebad@mellowchords.local') then now() else null end
from auth.users u
on conflict (id) do update set
  email = excluded.email,
  username = coalesce(public.profiles.username, excluded.username);

-- บังคับให้ผู้ใช้ใหม่ที่ยังไม่มีสถานะ หรือค่าว่าง เป็น 'pending' (รออนุมัติ)
update public.profiles
   set status = coalesce(status, 'pending'),
       role = coalesce(role, 'user'),
       is_admin = coalesce(is_admin, false),
       is_active = coalesce(is_active, true)
 where lower(email) not in ('bierbebad@gmail.com', 'bierbebad@mellowchords.local')
   and split_part(lower(email), '@', 1) not in ('bierbebad', 'admin')
   and status is null;

-- ตั้งสิทธิ์ Admin ให้ bierbebad
update public.profiles
   set role = 'admin',
       is_admin = true,
       is_active = true,
       status = 'approved',
       approved_at = coalesce(approved_at, now())
 where split_part(lower(coalesce(email, '')), '@', 1) in ('bierbebad', 'admin')
    or lower(coalesce(email, '')) in ('bierbebad@gmail.com', 'bierbebad@mellowchords.local');

update public.profiles
   set role = case when is_admin then 'admin' else 'user' end
 where role is distinct from (case when is_admin then 'admin' else 'user' end);

-- 3) Trigger ซิงก์ role <-> is_admin
create or replace function public.sync_profile_rbac_fields()
returns trigger
language plpgsql
security definer
set search_path = public as
$$
begin
  if tg_op = 'INSERT' then
    if new.role = 'admin' then
      new.is_admin := true;
    elsif new.is_admin = true then
      new.role := 'admin';
    else
      new.role := 'user';
      new.is_admin := false;
    end if;
    new.is_active := coalesce(new.is_active, true);
    new.updated_at := coalesce(new.updated_at, now());
    return new;
  end if;

  if auth.uid() is not null and old.id = auth.uid() then
    if old.role = 'admin' and new.role is distinct from 'admin' then
      raise exception 'Cannot demote your own admin role';
    end if;
    if old.is_admin = true and new.is_admin is distinct from true and new.role is not distinct from old.role then
      raise exception 'Cannot demote your own admin role';
    end if;
    if old.is_active = true and new.is_active is distinct from true then
      raise exception 'Cannot deactivate your own account';
    end if;
    if old.status = 'approved' and new.status is distinct from 'approved' then
      raise exception 'Cannot revoke approval on your own account';
    end if;
  end if;

  if new.role is distinct from old.role then
    new.is_admin := (new.role = 'admin');
  elsif new.is_admin is distinct from old.is_admin then
    new.role := case when new.is_admin then 'admin' else 'user' end;
  end if;

  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_profiles_sync_rbac on public.profiles;
create trigger trg_profiles_sync_rbac
  before insert or update on public.profiles
  for each row execute function public.sync_profile_rbac_fields();

-- 4) Trigger ดึงข้อมูลคนสมัครใหม่จาก auth.users เข้า profiles อัตโนมัติ
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public as
$$
declare
  adm boolean := split_part(lower(coalesce(new.email, '')), '@', 1) in ('bierbebad', 'admin')
                 or lower(coalesce(new.email, '')) in ('bierbebad@gmail.com', 'bierbebad@mellowchords.local');
  uname text := coalesce(new.raw_user_meta_data->>'username', new.raw_user_meta_data->>'name', split_part(coalesce(new.email, ''), '@', 1));
begin
  insert into public.profiles (id, email, username, status, role, is_admin, is_active, approved_at)
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(uname, ''),
    case when adm then 'approved' else 'pending' end,
    case when adm then 'admin' else 'user' end,
    adm,
    true,
    case when adm then now() else null end
  )
  on conflict (id) do update set
    email = excluded.email,
    username = coalesce(public.profiles.username, excluded.username);
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- 5) ฟังก์ชันเช็กสิทธิ์ Admin & Active
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public as
$$
  select (
    split_part(lower(coalesce(auth.jwt() ->> 'email', '')), '@', 1) in ('bierbebad', 'admin')
    or lower(coalesce(auth.jwt() ->> 'email', '')) in ('bierbebad@gmail.com', 'bierbebad@mellowchords.local')
    or exists (
      select 1 from public.profiles
      where id = auth.uid()
        and (role = 'admin' or is_admin = true)
        and is_active = true
        and status = 'approved'
    )
  );
$$;

create or replace function public.is_user_active()
returns boolean
language sql
stable
security definer
set search_path = public as
$$
  select exists (
    select 1 from public.profiles
    where id = auth.uid()
      and is_active = true
  );
$$;

create or replace function public.is_approved()
returns boolean
language sql
stable
security definer
set search_path = public as
$$
  select exists (
    select 1 from public.profiles
    where id = auth.uid()
      and status = 'approved'
      and is_active = true
  );
$$;

grant execute on function public.is_user_active() to authenticated;
grant execute on function public.is_admin()       to authenticated;
grant execute on function public.is_approved()    to authenticated;
revoke execute on function public.is_user_active() from anon;
revoke execute on function public.is_admin()       from anon;
revoke execute on function public.is_approved()    from anon;

-- 6) RLS Policies สำหรับตาราง profiles (ปิดสิทธิ์ anon ทั้งหมด)
revoke all on public.profiles from anon;

drop policy if exists "profiles read own or admin" on public.profiles;
drop policy if exists "profiles read own or admin or approved peers" on public.profiles;
create policy "profiles read own or admin or approved peers" on public.profiles
  for select to authenticated
  using (
    id = auth.uid()
    or public.is_admin()
    or (public.is_approved() and status = 'approved' and is_active = true)
  );

drop policy if exists "profiles insert own or anon" on public.profiles;

drop policy if exists "profiles admin update" on public.profiles;
create policy "profiles admin update" on public.profiles
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());

revoke insert, delete on public.profiles from authenticated;
grant select on public.profiles to authenticated;
revoke update on public.profiles from authenticated;
grant update (username, status, approved_at, approved_by, role, is_admin, is_active, updated_at)
  on public.profiles to authenticated;

-- 7) ป้องกันการเข้าถึงข้อมูลเพลงสำหรับผู้ใช้ที่ยังไม่ได้รับการอนุมัติ
do $$
begin
  if to_regclass('public.songs') is not null then
    execute 'drop policy if exists "require approved user" on public.songs';
    execute 'create policy "require approved user" on public.songs as restrictive
             for all to authenticated using (public.is_approved()) with check (public.is_approved())';
  end if;
  if to_regclass('public.playlists') is not null then
    execute 'drop policy if exists "require approved user" on public.playlists';
    execute 'create policy "require approved user" on public.playlists as restrictive
             for all to authenticated using (public.is_approved()) with check (public.is_approved())';
  end if;
  if to_regclass('public.playlist_items') is not null then
    execute 'drop policy if exists "require approved user" on public.playlist_items';
    execute 'create policy "require approved user" on public.playlist_items as restrictive
             for all to authenticated using (public.is_approved()) with check (public.is_approved())';
  end if;
end $$;

drop policy if exists "require approved user chord-images" on storage.objects;
create policy "require approved user chord-images" on storage.objects as restrictive
  for all to authenticated
  using (bucket_id <> 'chord-images' or public.is_approved())
  with check (bucket_id <> 'chord-images' or public.is_approved());

-- 8) แสดงผลลัพธ์รายชื่อทั้งหมดในฐานข้อมูลทันที
select email, username, status, role, is_active, created_at from public.profiles order by created_at desc;

