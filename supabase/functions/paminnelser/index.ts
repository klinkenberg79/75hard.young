// =====================================================================
// Edge Function «paminnelser»
// Kjører på Supabase sin server. Den vekkes hver halvtime av en
// tidsplan (pg_cron) og når en belønning låses opp eller velges.
// Den finner ut om noen skal ha et varsel, og sender det.
// =====================================================================

import webpush from 'npm:web-push@3.6.7';
import { createClient } from 'npm:@supabase/supabase-js@2';

// ---------- Reglene (kopi av logikk.js i appen) ----------
// Supabase kan ikke hente filer fra nettsiden vår, så de reglene
// tjenesten trenger er kopiert hit. Endrer du reglene i logikk.js,
// må du endre dem her også.

const MAL = 75;
const RUTER: [string, string][] = [
  ['okt1', 'Økt 1'], ['okt2', 'Økt 2'], ['ute', 'Én økt ute'], ['vann', 'Vann'],
  ['spist', 'Spist nok'], ['lest', 'Lest'], ['ovd_skill', 'Øvd på skill'],
];

function tilStreng(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function fraStreng(s: string) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d, 12);
}
function leggTil(s: string, antall: number) {
  const d = fraStreng(s);
  d.setDate(d.getDate() + antall);
  return tilStreng(d);
}
function erSondag(s: string) {
  return fraStreng(s).getDay() === 0;
}
// deno-lint-ignore no-explicit-any
function erFullfort(dag: any) {
  return !!dag && (dag.hviledag || RUTER.every(([k]) => dag[k]));
}
// deno-lint-ignore no-explicit-any
function beregn(forsok: any, dager: any[], idag: string) {
  const perDato: Record<string, unknown> = {};
  for (const d of dager) perDato[d.dato] = d;
  if (idag < forsok.startdato) {
    return { status: 'venter', dagerTilStart: Math.round((fraStreng(forsok.startdato).getTime() - fraStreng(idag).getTime()) / 86400000) };
  }
  let fullforte = 0;
  let glippPaRad = 0;
  for (let d = forsok.startdato; d < idag; d = leggTil(d, 1)) {
    if (erFullfort(perDato[d])) {
      fullforte++;
      glippPaRad = 0;
      if (fullforte === MAL) return { status: 'fullfort', fullforte };
    } else {
      glippPaRad++;
      if (glippPaRad >= 2) return { status: 'brudd', fullforte };
    }
  }
  const idagFullfort = erFullfort(perDato[idag]);
  const totalt = fullforte + (idagFullfort ? 1 : 0);
  if (totalt >= MAL) return { status: 'fullfort', fullforte: MAL };
  return { status: 'aktiv', fullforte: totalt, dagNr: idagFullfort ? totalt : totalt + 1, glippIGar: glippPaRad === 1 };
}

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

webpush.setVapidDetails(
  'https://klinkenberg79.github.io/75hard.young/',
  Deno.env.get('VAPID_PUBLIC_KEY')!,
  Deno.env.get('VAPID_PRIVATE_KEY')!,
);

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-hemmelig',
};

// Dato og klokkeslett i Norge (serveren går på UTC-tid)
function oslo() {
  const deler = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Oslo', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date()).map((d) => [d.type, d.value]),
  );
  const halvtime = Number(deler.minute) < 30 ? '00' : '30';
  return { dato: `${deler.year}-${deler.month}-${deler.day}`, tid: `${deler.hour}:${halvtime}` };
}

// Sender et varsel til alle enhetene til én bruker
async function send(brukerId: string, tittel: string, tekst: string) {
  const { data: abonnementer, error } = await db.from('push_abonnement').select('*').eq('bruker_id', brukerId);
  if (error) console.error('Klarte ikke hente abonnementer', error);
  for (const a of abonnementer || []) {
    try {
      await webpush.sendNotification(
        { endpoint: a.endpoint, keys: { p256dh: a.p256dh, auth: a.auth } },
        JSON.stringify({ tittel, tekst }),
      );
    } catch (e) {
      // 404/410 betyr at abonnementet er utløpt (f.eks. appen slettet)
      if (e.statusCode === 404 || e.statusCode === 410) {
        await db.from('push_abonnement').delete().eq('id', a.id);
      } else {
        console.error('Klarte ikke sende varsel', e);
      }
    }
  }
}

async function sendTilAdmin(tittel: string, tekst: string) {
  const { data: admins } = await db.from('profiler').select('id').eq('rolle', 'admin');
  for (const a of admins || []) await send(a.id, tittel, tekst);
}

function mangler(dag: Record<string, unknown> | undefined) {
  return RUTER.filter(([k]) => !dag?.[k]).map(([, navn]) => navn).join(', ');
}

// ---------- Faste påminnelser ----------

async function tidsplan() {
  const { dato: idag, tid } = oslo();
  if (!['07:00', '17:00', '20:30'].includes(tid)) return `Ingenting å sende kl. ${tid}`;

  const { data: brukere } = await db.from('profiler').select('*').eq('rolle', 'bruker');
  for (const b of brukere || []) {
    const navn = b.navn || 'Karoline';
    const { data: forsok } = await db.from('forsok').select('*')
      .eq('bruker_id', b.id).eq('status', 'aktiv').order('nummer', { ascending: false }).limit(1);
    const f = forsok?.[0];
    if (!f) continue;
    const { data: dager } = await db.from('dager').select('*').eq('forsok_id', f.id);
    const s = beregn(f, dager || [], idag);
    const dag = (dager || []).find((d) => d.dato === idag);
    const kryss = RUTER.filter(([k]) => dag?.[k]).length;

    if (tid === '07:00') {
      if (s.status === 'venter' && s.dagerTilStart === 1) {
        await send(b.id, 'I morgen starter Karoline75! 🥋', 'Legg boka på puta og vannflaska ved døra.');
      } else if (s.status === 'brudd') {
        await send(b.id, 'Fall sju ganger, reis deg åtte 🥋', `Åpne appen for å starte forsøk ${f.nummer + 1}.`);
        await sendTilAdmin(`To glipp på rad for ${navn}`, 'Et nytt forsøk starter når hun åpner appen.');
      } else if (s.status === 'aktiv') {
        let tekst = s.glippIGar
          ? `I dag tar du dag ${s.dagNr} på nytt. Aldri to på rad – du fikser det! 💪`
          : `Dag ${s.dagNr} av 75 💪 Fyll vannflaska og ta den med.`;
        if (erSondag(idag)) tekst += ' Søndag = fremgangssjekk 📸';
        await send(b.id, 'God morgen!', tekst);
        if (s.glippIGar) {
          await sendTilAdmin(`${navn} hadde glipp i går`, `I dag må dag ${s.dagNr} sitte – heia henne frem!`);
        }
      }
    }

    if (s.status !== 'aktiv' || erFullfort(dag)) continue;

    if (tid === '17:00') {
      await send(b.id, `Status: ${kryss} av 7 ✅`, `Mangler: ${mangler(dag)}`);
    }

    if (tid === '20:30') {
      if (s.glippIGar) {
        await send(b.id, 'Viktig! ⏰', `I går ble glipp. Fullfør i dag, ellers starter du på nytt. Du har ${kryss} av 7.`);
      } else {
        await send(b.id, 'Du rekker det! ⏰', `Dag ${s.dagNr}: ${kryss} av 7. Mangler: ${mangler(dag)}`);
      }
    }
  }
  return `Sendt for kl. ${tid}`;
}

// ---------- Belønning låst opp eller valgt ----------

async function belonning(id: number) {
  const { data: b } = await db.from('belonninger')
    .select('*, forsok(bruker_id, profiler(navn))').eq('id', id).single();
  if (!b) return 'Fant ikke belønningen';
  const navn = b.forsok?.profiler?.navn || 'Karoline';

  if (b.milepael === 75) {
    await sendTilAdmin(`${navn} har fullført 75 dager! 🏆`, '5000 kr er låst opp.');
  } else if (!b.valg) {
    await sendTilAdmin(`${navn} har nådd ${b.milepael} dager! 🎉`, 'Hun velger belønningen sin i appen.');
  } else {
    await sendTilAdmin(`${navn} har valgt belønning for ${b.milepael} dager`, b.valg);
  }
  return 'Sendt';
}

// ---------- Testvarsel fra appen ----------

async function test(req: Request) {
  const token = req.headers.get('Authorization')?.replace('Bearer ', '');
  const { data: { user } } = await db.auth.getUser(token);
  if (!user) return new Response('Ikke innlogget', { status: 401, headers: CORS });
  await send(user.id, 'Det virker! 🎉', 'Påminnelsene fra Karoline75 kommer hit.');
  return new Response('OK', { headers: CORS });
}

// ---------- Inngangen ----------

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  const body = await req.json().catch(() => ({}));

  if (body.type === 'test') return test(req);

  // Alt annet må komme fra databasen vår, med riktig hemmelig kode
  if (req.headers.get('x-hemmelig') !== Deno.env.get('CRON_HEMMELIG')) {
    return new Response('Ingen tilgang', { status: 401 });
  }
  const svar = body.type === 'belonning' ? await belonning(body.id) : await tidsplan();
  return new Response(svar);
});
