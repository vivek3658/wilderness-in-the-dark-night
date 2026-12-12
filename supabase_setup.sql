-- Paste this once into Supabase Dashboard -> SQL Editor -> Run

-- 1. Player Profiles (stores name & uploaded avatar URL)
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null,
  email text not null,
  avatar_url text,
  matches_played int default 0,
  escapes int default 0,
  created_at timestamptz default now()
);

alter table public.profiles enable row level security;

create policy "Profiles readable by authenticated users"
  on public.profiles for select to authenticated using (true);

create policy "Users insert own profile"
  on public.profiles for insert to authenticated with check (auth.uid() = id);

create policy "Users update own profile"
  on public.profiles for update to authenticated using (auth.uid() = id);

-- 2. Match Results & Victory Certificates
create table if not exists public.match_results (
  id uuid primary key default gen_random_uuid(),
  room_code text not null,
  player_id uuid references auth.users(id) on delete set null,
  player_name text not null,
  final_role text not null,
  outcome text not null,
  vaulted_coins int default 0,
  created_at timestamptz default now()
);

alter table public.match_results enable row level security;

create policy "Match results readable by all authenticated"
  on public.match_results for select to authenticated using (true);

create policy "Users insert own match result"
  on public.match_results for insert to authenticated with check (auth.uid() = player_id);

-- 3. Public Storage Bucket for Player Avatars (shown in Lobby & Certificates, hidden on live map!)
insert into storage.buckets (id, name, public)
values ('avatars', 'avatars', true)
on conflict (id) do nothing;

create policy "Avatar images are publicly readable"
  on storage.objects for select to public using (bucket_id = 'avatars');

create policy "Authenticated users can upload own avatar"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'avatars');

create policy "Authenticated users can update own avatar"
  on storage.objects for update to authenticated
  using (bucket_id = 'avatars');
