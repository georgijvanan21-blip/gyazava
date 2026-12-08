-- Public client chat for ООО «Газява».
-- Run once in Supabase SQL Editor after schema.sql (and other existing migrations).
-- Visitors use Supabase Anonymous Auth; do not expose service_role keys in the browser.

create table if not exists public.community_messages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  nickname text not null check (char_length(btrim(nickname)) between 2 and 28),
  body text not null check (char_length(btrim(body)) between 1 and 700),
  created_at timestamptz not null default now()
);

create index if not exists community_messages_created_idx
  on public.community_messages (created_at desc);

alter table public.community_messages enable row level security;
revoke all on table public.community_messages from anon, authenticated;

-- Everyone can read the public chat. User IDs are intentionally not exposed.
grant select (id, nickname, body, created_at)
  on table public.community_messages to anon, authenticated;

drop policy if exists community_messages_public_read on public.community_messages;
create policy community_messages_public_read
  on public.community_messages for select to anon, authenticated
  using (true);

-- Messages can only be created via this RPC, which applies validation and per-account throttling.
create or replace function public.gazjava_send_community_message(
  p_nickname text,
  p_body text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_count integer;
  v_message public.community_messages;
begin
  if v_uid is null then
    raise exception 'Для отправки сообщения требуется подключение к чату.';
  end if;
  if p_nickname is null or char_length(btrim(p_nickname)) not between 2 and 28 then
    raise exception 'Имя должно содержать от 2 до 28 символов.';
  end if;
  if p_body is null or char_length(btrim(p_body)) not between 1 and 700 then
    raise exception 'Сообщение должно содержать от 1 до 700 символов.';
  end if;

  -- Serialize sends from one anonymous/authenticated account to make rate limiting reliable.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(v_uid::text), 20261208);
  select count(*) into v_count
  from public.community_messages
  where user_id = v_uid
    and created_at > pg_catalog.now() - interval '30 seconds';
  if v_count >= 5 then
    raise exception 'Слишком часто. Подождите немного перед следующим сообщением.';
  end if;

  insert into public.community_messages (user_id, nickname, body)
  values (v_uid, btrim(p_nickname), btrim(p_body))
  returning * into v_message;

  return pg_catalog.jsonb_build_object(
    'id', v_message.id,
    'nickname', v_message.nickname,
    'body', v_message.body,
    'created_at', v_message.created_at
  );
end;
$$;
revoke all on function public.gazjava_send_community_message(text, text) from public, anon;
grant execute on function public.gazjava_send_community_message(text, text) to authenticated;

-- Check whether the current signed-in Supabase user is an active CRM administrator.
create or replace function public.gazjava_chat_is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (select private.is_admin());
$$;
revoke all on function public.gazjava_chat_is_admin() from public, anon;
grant execute on function public.gazjava_chat_is_admin() to authenticated;

-- Only active CRM administrators can remove chat messages.
create or replace function public.gazjava_admin_delete_chat_message(p_message_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not (select private.is_admin()) then
    raise exception 'Только администратор может удалять сообщения.';
  end if;
  delete from public.community_messages where id = p_message_id;
  return found;
end;
$$;
revoke all on function public.gazjava_admin_delete_chat_message(uuid) from public, anon;
grant execute on function public.gazjava_admin_delete_chat_message(uuid) to authenticated;

-- Enable live message updates if the standard Supabase Realtime publication exists.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1 from pg_publication_tables
       where pubname = 'supabase_realtime'
         and schemaname = 'public'
         and tablename = 'community_messages'
     ) then
    execute 'alter publication supabase_realtime add table public.community_messages';
  end if;
end;
$$;
