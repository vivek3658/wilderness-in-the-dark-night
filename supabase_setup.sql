-- Paste once into Supabase Dashboard -> SQL Editor -> Run
-- Uses pgcrypto for bcrypt passwords with ZERO email rate limits!

create extension if not exists pgcrypto;

-- 1. Players table (private - password hashes never exposed to browser)
create table if not exists public.players (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  email text unique not null,
  password_hash text not null,
  avatar_data text default '',
  is_admin boolean default false,
  created_at timestamptz default now()
);

alter table public.players add column if not exists is_admin boolean default false;

alter table public.players enable row level security;
-- Intentionally NO direct client select/insert policies on players; access goes through login_player RPC.

-- 2. Single-call Sign-Up / Sign-In RPC (no email verification, no rate limits)
create or replace function public.login_player(
  p_name text,
  p_email text,
  p_password text,
  p_avatar text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_row public.players%rowtype;
  v_clean_email text := lower(trim(coalesce(p_email, '')));
begin
  if length(v_clean_email) < 3 or position('@' in v_clean_email) = 0 then
    raise exception 'Please enter a valid email address';
  end if;

  if length(coalesce(p_password, '')) < 4 then
    raise exception 'Password must be at least 4 characters';
  end if;

  select * into v_row from public.players where email = v_clean_email;

  if not found then
    insert into public.players (name, email, password_hash, avatar_data)
    values (
      coalesce(nullif(trim(p_name), ''), 'Player'),
      v_clean_email,
      crypt(p_password, gen_salt('bf')),
      coalesce(p_avatar, '')
    )
    returning * into v_row;
  else
    if v_row.password_hash <> crypt(p_password, v_row.password_hash) then
      raise exception 'Incorrect password';
    end if;

    update public.players
    set name = coalesce(nullif(trim(p_name), ''), v_row.name),
        avatar_data = case when length(coalesce(p_avatar, '')) > 0 then p_avatar else v_row.avatar_data end
    where id = v_row.id
    returning * into v_row;
  end if;

  return jsonb_build_object(
    'id', v_row.id,
    'name', v_row.name,
    'email', v_row.email,
    'avatar', v_row.avatar_data,
    'isAdmin', coalesce(v_row.is_admin, false)
  );
end;
$$;

grant execute on function public.login_player(text, text, text, text) to anon, authenticated;

-- 3. Match Results / Certificates
create table if not exists public.match_results (
  id uuid primary key default gen_random_uuid(),
  room_code text not null,
  player_id uuid references public.players(id) on delete set null,
  player_name text not null,
  final_role text not null,
  outcome text not null,
  vaulted_coins int default 0,
  created_at timestamptz default now()
);

alter table public.match_results enable row level security;

create policy "Anyone can read match results"
  on public.match_results for select to anon, authenticated using (true);

create policy "Players can insert match results"
  on public.match_results for insert to anon, authenticated with check (true);

-- Force PostgREST API schema cache reload immediately
notify pgrst, 'reload schema';
