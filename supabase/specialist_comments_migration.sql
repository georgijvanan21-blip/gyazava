-- ООО «Газява»: публичные комментарии с обязательной премодерацией.
-- Выполнить один раз в Supabase Dashboard -> SQL Editor ПОСЛЕ schema.sql и specialists_migration.sql.
-- Публичные посетители могут только отправлять комментарии со статусом pending.
-- Только администратор CRM может публиковать, отклонять и удалять комментарии.

create table if not exists public.specialist_comments (
  id uuid primary key default gen_random_uuid(),
  specialist_id uuid not null references public.specialists(id) on delete cascade,
  author_name text not null check (char_length(btrim(author_name)) between 2 and 60),
  body text not null check (char_length(btrim(body)) between 5 and 1200),
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  created_at timestamptz not null default now(),
  moderated_at timestamptz,
  moderated_by uuid,
  constraint specialist_comments_moderation_consistency check (
    (status = 'pending' and moderated_at is null and moderated_by is null)
    or (status in ('approved','rejected') and moderated_at is not null and moderated_by is not null)
  )
);

create index if not exists specialist_comments_public_idx
  on public.specialist_comments (specialist_id, created_at desc)
  where status = 'approved';
create index if not exists specialist_comments_moderation_idx
  on public.specialist_comments (status, created_at desc);

-- Audit data is stamped by PostgreSQL, not trusted to the browser client.
create or replace function private.stamp_specialist_comment_moderation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status is distinct from old.status then
    if new.status not in ('approved','rejected') then
      raise exception 'Комментарий можно только одобрить или отклонить.';
    end if;
    new.moderated_at := pg_catalog.now();
    new.moderated_by := (select auth.uid());
  end if;
  return new;
end;
$$;

drop trigger if exists specialist_comments_stamp_moderation on public.specialist_comments;
create trigger specialist_comments_stamp_moderation
  before update on public.specialist_comments
  for each row execute function private.stamp_specialist_comment_moderation();

alter table public.specialist_comments enable row level security;
revoke all on table public.specialist_comments from anon, authenticated;

grant select (id, specialist_id, author_name, body, status, created_at)
  on table public.specialist_comments to anon;
grant select (id, specialist_id, author_name, body, status, created_at, moderated_at)
  on table public.specialist_comments to authenticated;
grant insert (specialist_id, author_name, body)
  on table public.specialist_comments to anon, authenticated;
grant update (status)
  on table public.specialist_comments to authenticated;
grant delete on table public.specialist_comments to authenticated;

drop policy if exists specialist_comments_public_read_approved on public.specialist_comments;
create policy specialist_comments_public_read_approved
  on public.specialist_comments for select to anon, authenticated
  using (status = 'approved');

drop policy if exists specialist_comments_admin_read_all on public.specialist_comments;
create policy specialist_comments_admin_read_all
  on public.specialist_comments for select to authenticated
  using ((select private.is_admin()));

drop policy if exists specialist_comments_public_submit_pending on public.specialist_comments;
create policy specialist_comments_public_submit_pending
  on public.specialist_comments for insert to anon, authenticated
  with check (
    status = 'pending'
    and moderated_at is null
    and moderated_by is null
    and exists (
      select 1 from public.specialists s
      where s.id = specialist_id and s.is_active = true
    )
    and char_length(btrim(author_name)) between 2 and 60
    and char_length(btrim(body)) between 5 and 1200
  );

drop policy if exists specialist_comments_admin_moderate on public.specialist_comments;
create policy specialist_comments_admin_moderate
  on public.specialist_comments for update to authenticated
  using ((select private.is_admin()))
  with check (
    (select private.is_admin())
    and status in ('approved','rejected')
    and moderated_at is not null
    and moderated_by = (select auth.uid())
  );

drop policy if exists specialist_comments_admin_delete on public.specialist_comments;
create policy specialist_comments_admin_delete
  on public.specialist_comments for delete to authenticated
  using ((select private.is_admin()));

-- Realtime required for instant public review updates and the admin moderation queue.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'specialist_comments'
    ) then
      execute 'alter publication supabase_realtime add table public.specialist_comments';
    end if;
  end if;
end;
$$;
