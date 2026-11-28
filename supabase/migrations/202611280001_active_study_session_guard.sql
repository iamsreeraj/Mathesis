-- Keep each user to one running session, even if two start requests arrive together.
create unique index if not exists study_sessions_one_active_per_user_idx
  on public.study_sessions (user_id)
  where ended_at is null;
