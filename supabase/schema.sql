-- ООО «Газява» CRM — Supabase PostgreSQL schema
-- Run once in Supabase Dashboard -> SQL Editor.
-- Client app uses ONLY the publishable key. Never expose a secret/service_role key.

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
alter extension pgcrypto set schema extensions;
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create table if not exists private.app_settings (
  key text primary key,
  value text,
  updated_at timestamptz not null default now()
);

create table if not exists private.manager_invites (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  token_hash text not null unique,
  created_by uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null unique,
  display_name text not null default '',
  role text not null default 'pending' check (role in ('pending','admin','manager')),
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.leads (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 2 and 100),
  phone text not null check (char_length(btrim(phone)) between 3 and 60),
  service text not null default '' check (char_length(service) <= 160),
  desired_date date,
  details text not null default '' check (char_length(details) <= 3000),
  consent boolean not null default false check (consent = true),
  source text not null default 'Сайт ООО «Газява»' check (char_length(source) <= 120),
  status text not null default 'Новая' check (status in ('Новая','В работе','Ожидает клиента','Подтверждена','Завершена','Отменена')),
  note text not null default '' check (char_length(note) <= 1000),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists leads_created_at_idx on public.leads (created_at desc);
create index if not exists leads_status_idx on public.leads (status);
create index if not exists profiles_role_idx on public.profiles (role, is_active);

create or replace function private.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := pg_catalog.now();
  return new;
end;
$$;

drop trigger if exists leads_touch_updated_at on public.leads;
create trigger leads_touch_updated_at
before update on public.leads
for each row execute function private.touch_updated_at();

create or replace function private.is_active_staff()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid())
      and p.is_active = true
      and p.role in ('admin','manager')
  );
$$;

create or replace function private.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid())
      and p.is_active = true
      and p.role = 'admin'
  );
$$;

grant usage on schema private to authenticated;
grant execute on function private.is_active_staff() to authenticated;
grant execute on function private.is_admin() to authenticated;

-- Anonymous visitors may submit a lead, but cannot read or modify any lead.
-- Only these columns are insertable by anon; IDs/status/notes are database-owned.
alter table public.leads enable row level security;
revoke all on public.leads from anon, authenticated;
grant insert (name, phone, service, desired_date, details, consent, source) on public.leads to anon;
grant select on public.leads to authenticated;
grant insert (name, phone, service, desired_date, details, consent, source, created_by) on public.leads to authenticated;
grant update (status, note) on public.leads to authenticated;
grant delete on public.leads to authenticated;

drop policy if exists leads_public_insert on public.leads;
create policy leads_public_insert on public.leads
for insert to anon
with check (
  consent = true
  and char_length(btrim(name)) between 2 and 100
  and char_length(btrim(phone)) between 3 and 60
  and char_length(details) <= 3000
);

drop policy if exists leads_staff_read on public.leads;
create policy leads_staff_read on public.leads
for select to authenticated
using ((select private.is_active_staff()));

drop policy if exists leads_staff_insert on public.leads;
create policy leads_staff_insert on public.leads
for insert to authenticated
with check (
  (select private.is_active_staff())
  and consent = true
  and (created_by is null or created_by = (select auth.uid()))
);

-- A signed-in visitor with an unclaimed/pending Auth account may still use the public booking form.
-- This policy does not grant reading or staff access to the CRM.
drop policy if exists leads_authenticated_public_insert on public.leads;
create policy leads_authenticated_public_insert on public.leads
for insert to authenticated
with check (
  created_by is null
  and consent = true
  and char_length(btrim(name)) between 2 and 100
  and char_length(btrim(phone)) between 3 and 60
  and char_length(details) <= 3000
);

drop policy if exists leads_staff_update on public.leads;
create policy leads_staff_update on public.leads
for update to authenticated
using ((select private.is_active_staff()))
with check ((select private.is_active_staff()));

drop policy if exists leads_admin_delete on public.leads;
create policy leads_admin_delete on public.leads
for delete to authenticated
using ((select private.is_admin()));

-- Profiles are readable by the owner and by active administrators only.
alter table public.profiles enable row level security;
revoke all on public.profiles from anon, authenticated;
grant select on public.profiles to authenticated;

drop policy if exists profiles_self_or_admin_read on public.profiles;
create policy profiles_self_or_admin_read on public.profiles
for select to authenticated
using (id = (select auth.uid()) or (select private.is_admin()));

-- Public status check: returns true only while no administrator has claimed the system.
create or replace function public.gazjava_setup_status()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select not exists (select 1 from public.profiles where role = 'admin');
$$;
revoke all on function public.gazjava_setup_status() from public;
grant execute on function public.gazjava_setup_status() to anon, authenticated;

-- One-time first-admin claim. The raw bootstrap key is stored only as a SHA-256 hash.
create or replace function public.gazjava_claim_first_admin(p_setup_key text, p_display_name text default '')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_saved_hash text;
begin
  if v_uid is null then raise exception 'Сначала создайте аккаунт и войдите в него.'; end if;
  perform pg_catalog.pg_advisory_xact_lock(731942, 115);
  if exists (select 1 from public.profiles where role = 'admin') then
    raise exception 'Первичный администратор уже создан.';
  end if;
  select value into v_saved_hash from private.app_settings where key = 'bootstrap_key_hash';
  if v_saved_hash is null or p_setup_key is null or
     v_saved_hash <> pg_catalog.encode(extensions.digest(pg_catalog.convert_to(p_setup_key, 'UTF8'), 'sha256'), 'hex') then
    raise exception 'Неверный ключ первичной настройки.';
  end if;
  select email into v_email from auth.users where id = v_uid;
  if v_email is null then raise exception 'У аккаунта не указан email.'; end if;
  insert into public.profiles (id, email, display_name, role, is_active)
  values (v_uid, v_email, coalesce(nullif(btrim(p_display_name),''), v_email), 'admin', true);
  update private.app_settings set value = null, updated_at = pg_catalog.now() where key = 'bootstrap_key_hash';
  return jsonb_build_object('id', v_uid, 'email', v_email, 'display_name', coalesce(nullif(btrim(p_display_name),''),v_email), 'role','admin','is_active',true);
end;
$$;
revoke all on function public.gazjava_claim_first_admin(text,text) from public, anon;
grant execute on function public.gazjava_claim_first_admin(text,text) to authenticated;

-- Admin creates an invitation. The browser sends only a token hash; the raw one-time token
-- is generated client-side and delivered to the invited colleague as a registration link.
create or replace function public.gazjava_create_manager_invite(p_email text, p_token_hash text)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_expiry timestamptz := pg_catalog.now() + interval '7 days';
begin
  if not (select private.is_admin()) then raise exception 'Недостаточно прав.'; end if;
  if p_email is null or p_email !~* '^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$' then raise exception 'Укажите корректный email.'; end if;
  if p_token_hash is null or p_token_hash !~ '^[a-f0-9]{64}$' then raise exception 'Некорректный токен приглашения.'; end if;
  insert into private.manager_invites(email, token_hash, created_by, expires_at)
  values (lower(btrim(p_email)), p_token_hash, auth.uid(), v_expiry);
  return v_expiry;
end;
$$;
revoke all on function public.gazjava_create_manager_invite(text,text) from public, anon;
grant execute on function public.gazjava_create_manager_invite(text,text) to authenticated;

create or replace function public.gazjava_invite_status(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare v_invite private.manager_invites;
begin
  if p_token is null or char_length(p_token) < 32 then raise exception 'Приглашение недействительно.'; end if;
  select * into v_invite from private.manager_invites
  where token_hash = pg_catalog.encode(extensions.digest(pg_catalog.convert_to(p_token,'UTF8'),'sha256'),'hex')
    and used_at is null and expires_at > pg_catalog.now()
  limit 1;
  if not found then raise exception 'Приглашение недействительно или истекло.'; end if;
  return jsonb_build_object('email',v_invite.email,'expires_at',v_invite.expires_at);
end;
$$;
revoke all on function public.gazjava_invite_status(text) from public;
grant execute on function public.gazjava_invite_status(text) to anon, authenticated;

create or replace function public.gazjava_claim_manager_invite(p_token text, p_display_name text default '')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_auth_email text;
  v_invite_email text;
begin
  if v_uid is null then raise exception 'Сначала создайте аккаунт и войдите в него.'; end if;
  select lower(email) into v_auth_email from auth.users where id = v_uid;
  update private.manager_invites
  set used_at = pg_catalog.now()
  where token_hash = pg_catalog.encode(extensions.digest(pg_catalog.convert_to(p_token,'UTF8'),'sha256'),'hex')
    and lower(email) = v_auth_email and used_at is null and expires_at > pg_catalog.now()
  returning email into v_invite_email;
  if v_invite_email is null then raise exception 'Приглашение не найдено, истекло или предназначено для другого email.'; end if;
  if exists (select 1 from public.profiles where id = v_uid and role = 'admin') then raise exception 'Администратору не требуется приглашение.'; end if;
  insert into public.profiles(id,email,display_name,role,is_active)
  values(v_uid,v_auth_email,coalesce(nullif(btrim(p_display_name),''),v_auth_email),'manager',true)
  on conflict (id) do update set email = excluded.email, display_name = excluded.display_name, role = 'manager', is_active = true
  where public.profiles.role = 'pending';
  if not exists (select 1 from public.profiles where id=v_uid and role='manager') then raise exception 'У этого аккаунта уже назначена другая роль.'; end if;
  return jsonb_build_object('id',v_uid,'email',v_auth_email,'display_name',coalesce(nullif(btrim(p_display_name),''),v_auth_email),'role','manager','is_active',true);
end;
$$;
revoke all on function public.gazjava_claim_manager_invite(text,text) from public, anon;
grant execute on function public.gazjava_claim_manager_invite(text,text) to authenticated;

create or replace function public.gazjava_set_user_active(p_user_id uuid, p_active boolean)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not (select private.is_admin()) then raise exception 'Недостаточно прав.'; end if;
  update public.profiles set is_active = p_active
  where id = p_user_id and role = 'manager';
  if not found then raise exception 'Менеджер не найден.'; end if;
  return true;
end;
$$;
revoke all on function public.gazjava_set_user_active(uuid,boolean) from public, anon;
grant execute on function public.gazjava_set_user_active(uuid,boolean) to authenticated;

create or replace function public.gazjava_import_leads(p_leads jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare v_count integer;
begin
  if not (select private.is_admin()) then raise exception 'Импорт доступен только администратору.'; end if;
  if pg_catalog.jsonb_typeof(p_leads) <> 'array' then raise exception 'Ожидается массив заявок.'; end if;
  if pg_catalog.jsonb_array_length(p_leads) > 500 then raise exception 'За один импорт можно добавить не более 500 заявок.'; end if;
  insert into public.leads (name, phone, service, desired_date, details, consent, source, status, note, created_by)
  select
    pg_catalog.left(pg_catalog.btrim(x.name),100),
    pg_catalog.left(pg_catalog.btrim(x.phone),60),
    pg_catalog.left(coalesce(x.service,''),160),
    x.desired_date,
    pg_catalog.left(coalesce(x.details,''),3000),
    true,
    pg_catalog.left(coalesce(x.source,'Импорт CRM'),120),
    case when x.status in ('Новая','В работе','Ожидает клиента','Подтверждена','Завершена','Отменена') then x.status else 'Новая' end,
    pg_catalog.left(coalesce(x.note,''),1000),
    auth.uid()
  from pg_catalog.jsonb_to_recordset(p_leads) as x(
    name text, phone text, service text, desired_date date, details text,
    source text, status text, note text
  )
  where x.name is not null and pg_catalog.char_length(pg_catalog.btrim(x.name)) between 2 and 100
    and x.phone is not null and pg_catalog.char_length(pg_catalog.btrim(x.phone)) between 3 and 60;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke all on function public.gazjava_import_leads(jsonb) from public, anon;
grant execute on function public.gazjava_import_leads(jsonb) to authenticated;

-- Add tables to Supabase Realtime publication for live CRM updates.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='leads') then
      execute 'alter publication supabase_realtime add table public.leads';
    end if;
    if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='profiles') then
      execute 'alter publication supabase_realtime add table public.profiles';
    end if;
  end if;
end;
$$;

-- Setup key hash is intentionally NOT populated by this file. Generate a random key in SQL Editor
-- and store only its hash using the separate instructions in README-SUPABASE.md.
