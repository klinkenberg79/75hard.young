-- =====================================================================
-- Karoline75 – databaseoppsett
-- Kjøres én gang i Supabase: SQL Editor → New query → lim inn → Run
-- =====================================================================

-- ---------------------------------------------------------------
-- 1. PROFILER
-- Én rad per bruker. "rolle" bestemmer om du er vanlig bruker
-- eller admin (BonusPappa).
-- ---------------------------------------------------------------
create table public.profiler (
  id         uuid primary key references auth.users(id) on delete cascade,
  navn       text,
  rolle      text not null default 'bruker' check (rolle in ('bruker', 'admin')),
  matmal     text,          -- «Mitt matmål»
  skill      text,          -- «Mitt skill»
  opprettet  timestamptz not null default now()
);

-- Lager en profil automatisk hver gang en ny bruker opprettes
create function public.ny_bruker()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  insert into public.profiler (id) values (new.id);
  return new;
end;
$$;

create trigger ved_ny_bruker
  after insert on auth.users
  for each row execute function public.ny_bruker();

-- Hjelpefunksjon: er den innloggede brukeren admin?
create function public.er_admin()
returns boolean
language sql
stable
security definer set search_path = public
as $$
  select exists (
    select 1 from public.profiler
    where id = auth.uid() and rolle = 'admin'
  );
$$;

-- ---------------------------------------------------------------
-- 2. FORSØK
-- Hvert forsøk på 75 dager. To glipp på rad = forsøket avsluttes
-- og et nytt starter på dag 1.
-- ---------------------------------------------------------------
create table public.forsok (
  id         bigint generated always as identity primary key,
  bruker_id  uuid not null references public.profiler(id) on delete cascade,
  nummer     int  not null,                 -- Forsøk 1, 2, 3 …
  startdato  date not null,
  status     text not null default 'aktiv' check (status in ('aktiv', 'avbrutt', 'fullfort')),
  avsluttet  date,
  unique (bruker_id, nummer)
);

-- ---------------------------------------------------------------
-- 3. DAGER
-- Én rad per kalenderdag i et forsøk, med de sju rutene.
-- ---------------------------------------------------------------
create table public.dager (
  id         bigint generated always as identity primary key,
  forsok_id  bigint not null references public.forsok(id) on delete cascade,
  dato       date not null,
  okt1       boolean not null default false,  -- 30 min, judo teller
  okt2       boolean not null default false,  -- 30 min, skills/tøying
  ute        boolean not null default false,  -- én økt ute
  vann       boolean not null default false,  -- 2–2,5 liter
  spist      boolean not null default false,  -- spist nok
  lest       boolean not null default false,  -- 10 sider
  ovd_skill  boolean not null default false,  -- 5–10 min skill
  hviledag   boolean not null default false,  -- syk/skadet = teller som fullført
  logg       text,                            -- én setning om skill-øvingen
  endret     timestamptz not null default now(),
  unique (forsok_id, dato)
);

-- ---------------------------------------------------------------
-- 4. BELØNNINGER
-- Låses opp ved 30, 60 og 75 fullførte dager i et forsøk.
-- ---------------------------------------------------------------
create table public.belonninger (
  id         bigint generated always as identity primary key,
  forsok_id  bigint not null references public.forsok(id) on delete cascade,
  milepael   int  not null check (milepael in (30, 60, 75)),
  valg       text,                            -- f.eks. «Sushi» eller eget ønske
  innfridd   boolean not null default false,  -- BonusPappa krysser av når den er gitt
  opprettet  timestamptz not null default now(),
  unique (forsok_id, milepael)
);

-- ---------------------------------------------------------------
-- 5. SIKKERHET (Row Level Security)
-- Uten disse reglene kunne hvem som helst med nøkkelen lest alt.
-- Regelen er: du ser bare dine egne data – admin ser alt.
-- ---------------------------------------------------------------
alter table public.profiler    enable row level security;
alter table public.forsok      enable row level security;
alter table public.dager       enable row level security;
alter table public.belonninger enable row level security;

-- Gi innloggede brukere lov til å bruke tabellene i det hele tatt.
-- (RLS-reglene under bestemmer så HVILKE rader de får se.)
grant usage on schema public to authenticated;
grant select, update on public.profiler to authenticated;
grant select, insert, update, delete on public.forsok, public.dager, public.belonninger to authenticated;
grant execute on function public.er_admin() to authenticated;

-- Profiler: les og endre egen profil, admin alle.
create policy "profil_les"   on public.profiler for select using (id = auth.uid() or public.er_admin());
create policy "profil_endre" on public.profiler for update
  using (id = auth.uid() or public.er_admin())
  with check (id = auth.uid() or public.er_admin());

-- Rollen kan ikke endres fra appen, bare fra SQL Editor i Supabase
-- (der er ingen logget inn, så auth.uid() er tom).
create function public.beskytt_rolle()
returns trigger
language plpgsql
as $$
begin
  if new.rolle is distinct from old.rolle and auth.uid() is not null then
    raise exception 'Rollen kan bare endres av administrator i Supabase';
  end if;
  return new;
end;
$$;

create trigger ved_profilendring
  before update on public.profiler
  for each row execute function public.beskytt_rolle();

-- Forsøk
create policy "forsok_alt" on public.forsok for all
  using (bruker_id = auth.uid() or public.er_admin())
  with check (bruker_id = auth.uid() or public.er_admin());

-- Dager: tilgang hvis forsøket er ditt
create policy "dager_alt" on public.dager for all
  using (exists (select 1 from public.forsok f where f.id = forsok_id and (f.bruker_id = auth.uid() or public.er_admin())))
  with check (exists (select 1 from public.forsok f where f.id = forsok_id and (f.bruker_id = auth.uid() or public.er_admin())));

-- Belønninger: samme regel
create policy "belonninger_alt" on public.belonninger for all
  using (exists (select 1 from public.forsok f where f.id = forsok_id and (f.bruker_id = auth.uid() or public.er_admin())))
  with check (exists (select 1 from public.forsok f where f.id = forsok_id and (f.bruker_id = auth.uid() or public.er_admin())));
