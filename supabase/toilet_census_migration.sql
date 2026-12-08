-- Перепись унитазов: публичная карта публикаций с фотографиями и координатами.
-- Выполнить один раз в Supabase SQL Editor после основной schema.sql.

create table if not exists public.toilet_census_reports (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  nickname text not null check (char_length(btrim(nickname)) between 2 and 32),
  description text not null check (char_length(btrim(description)) between 5 and 700),
  access_type text not null default 'public' check (access_type in ('public', 'by_agreement', 'private')),
  latitude double precision not null check (latitude between -90 and 90),
  longitude double precision not null check (longitude between -180 and 180),
  photo_path text not null,
  created_at timestamptz not null default now(),
  constraint toilet_census_photo_path_matches_user check (split_part(photo_path, '/', 1) = user_id::text)
);

create index if not exists toilet_census_reports_created_idx
  on public.toilet_census_reports(created_at desc);
create index if not exists toilet_census_reports_coordinates_idx
  on public.toilet_census_reports(latitude, longitude);
create index if not exists toilet_census_reports_user_created_idx
  on public.toilet_census_reports(user_id, created_at desc);

alter table public.toilet_census_reports enable row level security;
revoke all on table public.toilet_census_reports from anon, authenticated;
grant select on table public.toilet_census_reports to anon, authenticated;
-- Anonymous Supabase Auth sessions use the authenticated database role.
grant insert (user_id, nickname, description, access_type, latitude, longitude, photo_path)
  on table public.toilet_census_reports to authenticated;

drop policy if exists toilet_census_public_read on public.toilet_census_reports;
create policy toilet_census_public_read
  on public.toilet_census_reports for select to anon, authenticated
  using (true);

drop policy if exists toilet_census_guest_insert on public.toilet_census_reports;
create policy toilet_census_guest_insert
  on public.toilet_census_reports for insert to authenticated
  with check (auth.uid() = user_id and split_part(photo_path, '/', 1) = auth.uid()::text);

-- Ограничение количества записей с одной гостевой сессии: не более 6 за 24 часа.
create or replace function public.toilet_census_limit_submissions()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  if auth.uid() is null or new.user_id <> auth.uid() then
    raise exception 'Не удалось подтвердить гостевую сессию.';
  end if;
  select count(*) into v_count
  from public.toilet_census_reports r
  where r.user_id = auth.uid()
    and r.created_at > now() - interval '24 hours';
  if v_count >= 6 then
    raise exception 'Достигнут лимит публикаций: не более 6 за 24 часа с одной гостевой сессии.';
  end if;
  return new;
end;
$$;
revoke all on function public.toilet_census_limit_submissions() from public, anon, authenticated;
drop trigger if exists toilet_census_limit_submissions on public.toilet_census_reports;
create trigger toilet_census_limit_submissions
  before insert on public.toilet_census_reports
  for each row execute function public.toilet_census_limit_submissions();

-- Публичное хранилище изображений; загрузка доступна только в собственную папку user_id.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('toilet-census-photos', 'toilet-census-photos', true, 8388608, array['image/jpeg','image/png','image/webp'])
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists toilet_census_photo_public_read on storage.objects;
create policy toilet_census_photo_public_read
  on storage.objects for select to anon, authenticated
  using (bucket_id = 'toilet-census-photos');

drop policy if exists toilet_census_photo_guest_upload on storage.objects;
create policy toilet_census_photo_guest_upload
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'toilet-census-photos'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists toilet_census_photo_guest_delete on storage.objects;
create policy toilet_census_photo_guest_delete
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'toilet-census-photos'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

comment on table public.toilet_census_reports is
  'Public community map of user-submitted toilet locations, photos and descriptions.';


-- Синхронизация новых публикаций между посетителями сайта в реальном времени.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'toilet_census_reports'
    ) then
      alter publication supabase_realtime add table public.toilet_census_reports;
    end if;
  end if;
end $$;
