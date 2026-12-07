# ООО «Газява» — сайт и CRM на GitHub Pages + Supabase

Полная инструкция по настройке бесплатного облачного проекта находится в [README-SUPABASE.md](README-SUPABASE.md).

## Основные файлы

- `index.html` — лендинг; карточки женщин-специалистов загружаются из Supabase.
- `crm.html` — CRM с редактором каталога специалистов.
- `assets/config.js` — публичный URL и publishable key Supabase.
- `assets/gazjava-crm.js` — клиент Supabase Auth, Data API, Storage и Realtime.
- `supabase/schema.sql` — базовая схема CRM.
- `supabase/specialists_migration.sql` — миграция динамического каталога и хранилища фотографий.
- `supabase/specialist_comments_migration.sql` — комментарии с обязательной премодерацией администратора.
