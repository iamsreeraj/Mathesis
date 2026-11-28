-- Mathesis Hub baseline schema. All user data is scoped by auth.uid() through RLS.
create extension if not exists pgcrypto;

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null default '',
  timezone text not null default 'Asia/Kolkata',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.learning_paths (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(trim(name)) between 1 and 120),
  description text not null default '' check (char_length(description) <= 2000),
  category text not null default 'General' check (char_length(category) <= 60),
  status text not null default 'active' check (status in ('active', 'paused', 'completed', 'archived')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id)
);

create table public.subjects (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  learning_path_id uuid not null,
  name text not null check (char_length(trim(name)) between 1 and 120),
  description text not null default '' check (char_length(description) <= 2000),
  position integer not null default 0 check (position >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (learning_path_id, user_id) references public.learning_paths(id, user_id) on delete cascade,
  unique (id, user_id)
);

create table public.topics (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  subject_id uuid not null,
  name text not null check (char_length(trim(name)) between 1 and 180),
  status text not null default 'pending' check (status in ('pending', 'ongoing', 'completed')),
  position integer not null default 0 check (position >= 0),
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (subject_id, user_id) references public.subjects(id, user_id) on delete cascade
);

create table public.journal_entries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  learning_path_id uuid,
  subject_id uuid,
  entry_date date not null default current_date,
  title text not null check (char_length(trim(title)) between 1 and 160),
  what_learned text not null default '' check (char_length(what_learned) <= 10000),
  notes text not null default '' check (char_length(notes) <= 10000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (learning_path_id, user_id) references public.learning_paths(id, user_id) on delete set null (learning_path_id),
  foreign key (subject_id, user_id) references public.subjects(id, user_id) on delete set null (subject_id)
);

create table public.study_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  learning_path_id uuid,
  started_at timestamptz not null,
  ended_at timestamptz,
  duration_minutes integer generated always as (
    case when ended_at is null then null else greatest(0, ceil(extract(epoch from (ended_at - started_at)) / 60)::integer) end
  ) stored,
  notes text not null default '' check (char_length(notes) <= 2000),
  created_at timestamptz not null default now(),
  check (ended_at is null or ended_at >= started_at),
  foreign key (learning_path_id, user_id) references public.learning_paths(id, user_id) on delete set null (learning_path_id)
);

create index learning_paths_user_created_idx on public.learning_paths(user_id, created_at desc);
create index subjects_user_path_position_idx on public.subjects(user_id, learning_path_id, position);
create index topics_user_status_idx on public.topics(user_id, status);
create index topics_subject_position_idx on public.topics(subject_id, position);
create index journal_entries_user_date_idx on public.journal_entries(user_id, entry_date desc);
create index study_sessions_user_started_idx on public.study_sessions(user_id, started_at desc);

-- Automatically create a profile whenever Supabase Auth creates an invited user.
create function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, full_name)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'full_name', ''))
  on conflict (id) do nothing;
  return new;
end;
$$;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

alter table public.profiles enable row level security;
alter table public.learning_paths enable row level security;
alter table public.subjects enable row level security;
alter table public.topics enable row level security;
alter table public.journal_entries enable row level security;
alter table public.study_sessions enable row level security;

create policy "Users manage their own profile" on public.profiles
  for all to authenticated using (id = (select auth.uid())) with check (id = (select auth.uid()));
create policy "Users manage their own learning paths" on public.learning_paths
  for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "Users manage their own subjects" on public.subjects
  for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "Users manage their own topics" on public.topics
  for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "Users manage their own journal entries" on public.journal_entries
  for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "Users manage their own study sessions" on public.study_sessions
  for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

grant usage on schema public to authenticated;
grant select, insert, update, delete on public.profiles, public.learning_paths, public.subjects,
  public.topics, public.journal_entries, public.study_sessions to authenticated;
