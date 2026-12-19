-- =====================================================================
-- Karoline75 – påminnelser (push-varsler)
-- Kjøres én gang i SQL Editor, ETTER at Edge Function «paminnelser»
-- er laget. Bytt ut BYTT-MEG med den hemmelige koden (samme som
-- secret CRON_HEMMELIG i Supabase).
-- =====================================================================

-- 1. Hvor varslene skal sendes (én rad per telefon/nettbrett)
create table public.push_abonnement (
  id         bigint generated always as identity primary key,
  bruker_id  uuid not null references public.profiler(id) on delete cascade,
  endpoint   text not null unique,
  p256dh     text not null,
  auth       text not null,
  opprettet  timestamptz not null default now()
);

alter table public.push_abonnement enable row level security;
grant select, insert, update, delete on public.push_abonnement to authenticated;
create policy "push_egne" on public.push_abonnement for all
  using (bruker_id = auth.uid()) with check (bruker_id = auth.uid());

-- 2. Verktøy: pg_net kan sende web-forespørsler, pg_cron kjører ting på tidsplan
create extension if not exists pg_net;
create extension if not exists pg_cron;

-- 3. En funksjon som vekker Edge Function «paminnelser»
create function public.kall_paminnelser(innhold jsonb)
returns void
language plpgsql
security definer set search_path = public
as $$
begin
  perform net.http_post(
    url     := 'https://jlyiphltgjnwbvflxixv.supabase.co/functions/v1/Paminnelser',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-hemmelig', 'BYTT-MEG'),
    body    := innhold,
    timeout_milliseconds := 30000
  );
end;
$$;
revoke execute on function public.kall_paminnelser(jsonb) from public, anon, authenticated;

-- 4. Si fra til BonusPappa når en belønning låses opp eller velges
create function public.belonning_endret()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  if tg_op = 'INSERT' or new.valg is distinct from old.valg then
    perform public.kall_paminnelser(jsonb_build_object('type', 'belonning', 'id', new.id));
  end if;
  return new;
end;
$$;

create trigger ved_belonning
  after insert or update on public.belonninger
  for each row execute function public.belonning_endret();

-- 5. Vekk funksjonen hver halvtime. Den sjekker selv norsk klokkeslett
--    og sender bare kl. 07.00, 17.00 og 20.30 (også etter sommertid).
select cron.schedule(
  'karoline75-paminnelser',
  '*/30 * * * *',
  $$ select public.kall_paminnelser('{"type": "tick"}'::jsonb) $$
);

-- 6. Tjenesten (Edge Function) logger inn som «service_role» og trenger
--    også tilgang til tabellene.
grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
