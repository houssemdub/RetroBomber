-- RetroBomber Global Top 10 Leaderboard Schema & RLS (Supabase)
create table if not exists public.retrobomber_scores (
  name text primary key check (char_length(name) between 1 and 12),
  score integer not null check (score > 0 and score % 10 = 0),
  stage integer not null default 1 check (stage >= 1),
  cheated boolean not null default false,
  updated_at timestamptz not null default now()
);

alter table public.retrobomber_scores enable row level security;

create policy "Public read clean retrobomber scores"
  on public.retrobomber_scores
  for select
  to anon, authenticated
  using (cheated = false);

create or replace function public.submit_retrobomber_score(
  p_name text,
  p_score integer,
  p_stage integer default 1,
  p_cheated boolean default false
)
returns table (
  name text,
  score integer,
  stage integer,
  updated_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name text;
begin
  if p_cheated then
    return;
  end if;
  v_name := upper(left(trim(coalesce(p_name, '')), 12));
  if char_length(v_name) < 1 or p_score <= 0 or (p_score % 10) <> 0 then
    return;
  end if;

  insert into public.retrobomber_scores (name, score, stage, cheated, updated_at)
  values (v_name, p_score, greatest(1, coalesce(p_stage, 1)), false, now())
  on conflict (name) do update
    set score = excluded.score,
        stage = excluded.stage,
        updated_at = now()
    where excluded.score > public.retrobomber_scores.score;

  return query
    select s.name, s.score, s.stage, s.updated_at
    from public.retrobomber_scores s
    where s.cheated = false
    order by s.score desc, s.updated_at asc
    limit 10;
end;
$$;

grant execute on function public.submit_retrobomber_score(text, integer, integer, boolean) to anon, authenticated;
