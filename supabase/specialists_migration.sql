-- ООО «Газява»: динамический каталог женщин-специалистов.
-- Выполнить один раз в Supabase Dashboard -> SQL Editor ПОСЛЕ schema.sql.
-- Идемпотентно: повторный запуск не перезаписывает карточки, которые уже отредактированы.

create table if not exists public.specialists (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  name text not null check (char_length(btrim(name)) between 2 and 100),
  description text not null default '' check (char_length(description) <= 600),
  classic_price numeric(12,2) not null default 0 check (classic_price >= 0),
  extras_note text not null default 'По допам — по договорённости' check (char_length(extras_note) <= 240),
  photo_path text,
  legacy_photo_path text,
  display_order integer not null default 100,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists specialists_public_order_idx
  on public.specialists (is_active, display_order, name);

create index if not exists specialists_updated_at_idx
  on public.specialists (updated_at desc);

alter table public.specialists enable row level security;
revoke all on table public.specialists from anon, authenticated;
grant select (id, slug, name, description, classic_price, extras_note, photo_path, legacy_photo_path, display_order, is_active, created_at, updated_at)
  on table public.specialists to anon, authenticated;
grant insert (slug, name, description, classic_price, extras_note, photo_path, legacy_photo_path, display_order, is_active)
  on table public.specialists to authenticated;
grant update (name, description, classic_price, extras_note, photo_path, legacy_photo_path, display_order, is_active)
  on table public.specialists to authenticated;
grant delete on table public.specialists to authenticated;

drop policy if exists specialists_public_read_active on public.specialists;
create policy specialists_public_read_active on public.specialists
  for select to anon, authenticated
  using (is_active = true);

drop policy if exists specialists_staff_read_all on public.specialists;
create policy specialists_staff_read_all on public.specialists
  for select to authenticated
  using ((select private.is_active_staff()));

drop policy if exists specialists_admin_insert on public.specialists;
create policy specialists_admin_insert on public.specialists
  for insert to authenticated
  with check ((select private.is_admin()));

drop policy if exists specialists_admin_update on public.specialists;
create policy specialists_admin_update on public.specialists
  for update to authenticated
  using ((select private.is_admin()))
  with check ((select private.is_admin()));

drop policy if exists specialists_admin_delete on public.specialists;
create policy specialists_admin_delete on public.specialists
  for delete to authenticated
  using ((select private.is_admin()));

drop trigger if exists specialists_touch_updated_at on public.specialists;
create trigger specialists_touch_updated_at
  before update on public.specialists
  for each row execute function private.touch_updated_at();

-- Публичный бакет: посетители могут загружать фотографии карточек с сайта,
-- но загружать, заменять и удалять файлы может только администратор CRM.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'specialist-photos',
  'specialist-photos',
  true,
  5242880,
  array['image/jpeg','image/png','image/webp']::text[]
)
on conflict (id) do update set
  public = true,
  file_size_limit = 5242880,
  allowed_mime_types = array['image/jpeg','image/png','image/webp']::text[];

drop policy if exists gazjava_specialist_photos_public_read on storage.objects;
create policy gazjava_specialist_photos_public_read on storage.objects
  for select to anon, authenticated
  using (bucket_id = 'specialist-photos');

drop policy if exists gazjava_specialist_photos_admin_insert on storage.objects;
create policy gazjava_specialist_photos_admin_insert on storage.objects
  for insert to authenticated
  with check (bucket_id = 'specialist-photos' and (select private.is_admin()));

drop policy if exists gazjava_specialist_photos_admin_update on storage.objects;
create policy gazjava_specialist_photos_admin_update on storage.objects
  for update to authenticated
  using (bucket_id = 'specialist-photos' and (select private.is_admin()))
  with check (bucket_id = 'specialist-photos' and (select private.is_admin()));

drop policy if exists gazjava_specialist_photos_admin_delete on storage.objects;
create policy gazjava_specialist_photos_admin_delete on storage.objects
  for delete to authenticated
  using (bucket_id = 'specialist-photos' and (select private.is_admin()));

-- Начальные девять карточек. Фото пока обслуживаются из assets/;
-- администратор может перенести их в Supabase Storage одной кнопкой в CRM.
insert into public.specialists
  (slug, name, classic_price, extras_note, display_order, is_active, legacy_photo_path)
values
  ('alina-vais',      'Алина Вайс',      10000, 'По допам — по договорённости', 1, true, 'women-specialist-01.webp'),
  ('milana-star',     'Милана Стар',      6000, 'По допам — по договорённости', 2, true, 'women-specialist-02.webp'),
  ('viktoria-blek',   'Виктория Блэк',    6000, 'По допам — по договорённости', 3, true, 'women-specialist-03.webp'),
  ('diana-foks',      'Диана Фокс',       6000, 'По допам — по договорённости', 4, true, 'women-specialist-04.webp'),
  ('karina-mun',      'Карина Мун',      10000, 'По допам — по договорённости', 5, true, 'women-specialist-05.webp'),
  ('lola-vegas',      'Лола Вегас',       3000, 'По допам — по договорённости', 6, true, 'women-specialist-06.webp'),
  ('eva-nait',        'Ева Найт',         3000, 'По допам — по договорённости', 7, true, 'women-specialist-07.webp'),
  ('nikol-rouz',      'Николь Роуз',      3000, 'По допам — по договорённости', 8, true, 'women-specialist-08.webp'),
  ('sabrina-gold',    'Сабрина Голд',     2500, 'По допам — по договорённости', 9, true, 'women-specialist-09.webp')
on conflict (slug) do nothing;

-- Добавить таблицу в realtime-публикацию, чтобы карточки обновлялись без нового Deploy GitHub Pages.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'specialists'
    ) then
      execute 'alter publication supabase_realtime add table public.specialists';
    end if;
  end if;
end;
$$;
