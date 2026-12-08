-- ООО «Газява»: динамическое редактирование блоков питбайков, собак и пакетов.
-- Выполнить один раз ПОСЛЕ schema.sql и specialists_migration.sql в Supabase SQL Editor.
-- Публично доступны только чтение контента и фотографии; запись разрешена только администратору CRM.

create table if not exists public.site_content (
  content_key text primary key check (content_key in ('pitbike','dogs','packages')),
  content jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles(id) on delete set null,
  constraint site_content_json_object check (jsonb_typeof(content) = 'object')
);

create index if not exists site_content_updated_at_idx on public.site_content(updated_at desc);

alter table public.site_content enable row level security;
revoke all on table public.site_content from anon, authenticated;
grant select on table public.site_content to anon, authenticated;
grant insert, update, delete on table public.site_content to authenticated;

drop policy if exists site_content_public_read on public.site_content;
create policy site_content_public_read on public.site_content
  for select to anon, authenticated using (true);

drop policy if exists site_content_admin_insert on public.site_content;
create policy site_content_admin_insert on public.site_content
  for insert to authenticated with check ((select private.is_admin()));

drop policy if exists site_content_admin_update on public.site_content;
create policy site_content_admin_update on public.site_content
  for update to authenticated
  using ((select private.is_admin()))
  with check ((select private.is_admin()));

drop policy if exists site_content_admin_delete on public.site_content;
create policy site_content_admin_delete on public.site_content
  for delete to authenticated using ((select private.is_admin()));

drop trigger if exists site_content_touch_updated_at on public.site_content;
create trigger site_content_touch_updated_at
  before update on public.site_content
  for each row execute function private.touch_updated_at();

-- Публичный бакет для изображений редактируемых блоков сайта.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('site-content-media','site-content-media',true,8388608,array['image/jpeg','image/png','image/webp']::text[])
on conflict (id) do update set
  public = true,
  file_size_limit = 8388608,
  allowed_mime_types = array['image/jpeg','image/png','image/webp']::text[];

drop policy if exists gazjava_site_media_public_read on storage.objects;
create policy gazjava_site_media_public_read on storage.objects
  for select to anon, authenticated using (bucket_id = 'site-content-media');

drop policy if exists gazjava_site_media_admin_insert on storage.objects;
create policy gazjava_site_media_admin_insert on storage.objects
  for insert to authenticated
  with check (bucket_id = 'site-content-media' and (select private.is_admin()));

drop policy if exists gazjava_site_media_admin_update on storage.objects;
create policy gazjava_site_media_admin_update on storage.objects
  for update to authenticated
  using (bucket_id = 'site-content-media' and (select private.is_admin()))
  with check (bucket_id = 'site-content-media' and (select private.is_admin()));

drop policy if exists gazjava_site_media_admin_delete on storage.objects;
create policy gazjava_site_media_admin_delete on storage.objects
  for delete to authenticated using (bucket_id = 'site-content-media' and (select private.is_admin()));

-- Начальное наполнение. ON CONFLICT DO NOTHING сохраняет контент, который уже редактировали через CRM.
insert into public.site_content(content_key, content) values
('pitbike', $json$
{
  "kicker":"Новый сюжет летних каникул",
  "title":"Питбайк-драйв:",
  "accent":"газ в пол, голову — на месте",
  "intro":"Добавили в дачный сценарий немного мотокроссовой энергии. Школьники, питбайки и летняя трасса — но без гонок по дорогам общего пользования и без компромиссов с безопасностью.",
  "stamp_number":"01",
  "stamp_label":"МОТО\nСЕЗОН",
  "cards":[
    {"icon":"🪖","title":"Экипировка — путь к следующему заезду","text":"Шлем, защита и подходящая по размеру экипировка обязательны. Вальгалла подождёт — сегодня планируем вернуться домой."},
    {"icon":"🏁","title":"Газява, кирики и свобода","text":"Гоняем по специально подготовленной закрытой площадке. Дороги общего пользования оставляем для обычного транспорта."},
    {"icon":"👨‍👩‍👧","title":"Степаныч на посту","text":"Степаныч встречает школьников и присматривает за порядком весь заезд — не только первые пять минут. Для участия нужно согласие родителей и присутствие ответственных взрослых."}
  ],
  "footnote":"Формат, возрастные ограничения, наличие техники и условия участия уточняются заранее. Не обещаем старт без инструктажа и проверки экипировки.",
  "button_text":"Узнать о программе"
}
$json$::jsonb),
('dogs', $json$
{
  "kicker":"Хвостатая сторона дачи",
  "title":"Немного лап,",
  "accent":"характера и настроения",
  "intro":"Добавили в оформление «Газявы» пять хвостатых кадров. Пусть загородный отдых начинается с улыбки.",
  "badge_title":"Хвостатая галерея",
  "badge_subtitle":"фотографий",
  "footnote":"Фотографии добавлены как декоративная часть дизайна сайта.",
  "items":[
    {"id":"dog-03","title":"Зимний кадр","caption":"№ 03","alt":"Рыжая собака на снегу","image":"assets/gazjava-dog-03.webp","active":true,"display_order":1},
    {"id":"dog-01","title":"Цветной портрет","caption":"№ 01","alt":"Крупный план собаки в яркой цветной обработке","image":"assets/gazjava-dog-01.webp","active":true,"display_order":2},
    {"id":"dog-02","title":"Чёрно-белый кадр","caption":"№ 02","alt":"Чёрно-белый стилизованный портрет собаки","image":"assets/gazjava-dog-02.webp","active":true,"display_order":3},
    {"id":"dog-04","title":"Яркий характер","caption":"№ 04","alt":"Контрастный портрет собаки","image":"assets/gazjava-dog-04.webp","active":true,"display_order":4},
    {"id":"dog-05","title":"Взгляд в камеру","caption":"№ 05","alt":"Крупный план морды собаки","image":"assets/gazjava-dog-05.webp","active":true,"display_order":5}
  ]
}
$json$::jsonb),
('packages', $json$
{
  "kicker":"Три варианта для своей компании",
  "title":"Пакеты отдыха",
  "intro":"Выбирайте формат по настроению: от выезда на речку до полноценного загородного уикенда с баней, чаном и развлечениями.",
  "legal":"Алкогольная продукция предоставляется только совершеннолетним гостям и при соблюдении применимого законодательства. Итоговые детали, доступность и условия предоставления услуг согласуются при бронировании.",
  "items":[
    {"id":"patsanski","tag":"На природе","title":"«Пацанский»","description":"Небольшой выезд к воде без лишних церемоний.","price":6000,"discount_type":"none","discount_value":0,"items":["Поездка на речку на автомобиле ВАЗ-2107","1 ящик пива «Охота Крепкое»","Вобла — 2 шт."],"featured":false,"active":true,"display_order":1},
    {"id":"baldezh","tag":"Баня и компания","title":"«Балдёж с пацанами»","description":"Домик с баней, горячий шашлык и всё для хорошего вечера.","price":20000,"discount_type":"none","discount_value":0,"items":["Домик с баней","Дубовый веник для парения","3 ящика «Балтики 7»","1 бутылка водки","Куриный шашлык — 1 кг","3 соуса","1 салат на выбор"],"featured":false,"active":true,"display_order":2},
    {"id":"mohnatyi","tag":"Максимальный размах","title":"«Мохнатый движ»","description":"Дом повышенного комфорта и насыщенная программа отдыха.","price":140000,"discount_type":"none","discount_value":0,"items":["Дом повышенного комфорта","Услуги банщика","Шашлык на выбор — 4 кг","3 вида салатов","Безлимит соусов","3 компьютера с установленной игрой STALZONE","Чан","4 ящика импортного пива на выбор","4 бутылки алкоголя на выбор","Скидка 60% на беседы с женщинами-специалистами"],"featured":true,"active":true,"display_order":3}
  ]
}
$json$::jsonb)
on conflict (content_key) do nothing;

-- Добавить динамический контент в Supabase Realtime.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_publication_tables
      where pubname='supabase_realtime' and schemaname='public' and tablename='site_content'
    ) then
      execute 'alter publication supabase_realtime add table public.site_content';
    end if;
  end if;
end;
$$;
