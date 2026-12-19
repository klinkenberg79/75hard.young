// =====================================================================
// app.js – det hun ser og trykker på
// Henter og lagrer data i Supabase, og tegner skjermbildene.
// Reglene (telling av dager osv.) ligger i logikk.js.
// =====================================================================

import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { SUPABASE_URL, SUPABASE_KEY, VAPID_PUBLIC_KEY } from './config.js';
import {
  MAL, MILEPAELER, RUTER, iDag, leggTil, penDato, erSondag,
  antallKryss, erFullfort, beregn, dagsliste,
} from './logikk.js';

const db = createClient(SUPABASE_URL, SUPABASE_KEY);

// «state» er appens korttidshukommelse mens den er åpen
const state = {
  meg: null,        // min egen profil
  bruker: null,     // profilen vi ser på (Karoline – også når BonusPappa er admin)
  forsok: null,     // aktivt forsøk
  alleForsok: [],
  dager: [],
  belonninger: [],
  status: null,     // resultatet fra beregn()
  fane: 'idag',
  valgtDato: null,  // hvilken dag som redigeres
};

const $ = (sel) => document.querySelector(sel);
const app = $('#app');

// Gjør tekst trygg å vise (hindrer at tekst blir tolket som HTML)
function esc(t) {
  return String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function melding(tekst) {
  const m = document.createElement('div');
  m.className = 'toast';
  m.textContent = tekst;
  document.body.appendChild(m);
  setTimeout(() => m.remove(), 3000);
}

function feil(error) {
  console.error(error);
  melding('Noe gikk galt: ' + (error?.message || error));
}

// =====================================================================
// INNLOGGING
// =====================================================================

function visInnlogging() {
  app.innerHTML = `
    <main class="kort sentrert">
      <p class="overtittel">75 DAGER · ÉN RUTE OM GANGEN</p>
      <h1>Karoline<span class="rod">75</span></h1>
      <form id="loginskjema">
        <input id="epost" type="email" placeholder="E-post" autocomplete="username" required>
        <input id="passord" type="password" placeholder="Passord" autocomplete="current-password" required>
        <button class="hovedknapp" type="submit">Logg inn</button>
      </form>
    </main>`;
  $('#loginskjema').addEventListener('submit', async (e) => {
    e.preventDefault();
    const { error } = await db.auth.signInWithPassword({
      email: $('#epost').value.trim(),
      password: $('#passord').value,
    });
    if (error) return melding('Feil e-post eller passord');
    start();
  });
}

// =====================================================================
// HENTE DATA
// =====================================================================

async function hentAlt() {
  const { data: { user } } = await db.auth.getUser();
  const { data: meg, error } = await db.from('profiler').select('*').eq('id', user.id).single();
  if (error) throw error;
  state.meg = meg;

  // Admin ser på første vanlige bruker (Karoline). Hun ser på seg selv.
  if (meg.rolle === 'admin') {
    const { data: brukere } = await db.from('profiler').select('*').eq('rolle', 'bruker').order('opprettet');
    state.bruker = brukere?.[0] || null;
  } else {
    state.bruker = meg;
  }
  if (!state.bruker) return;

  const { data: forsok } = await db.from('forsok').select('*')
    .eq('bruker_id', state.bruker.id).order('nummer');
  state.alleForsok = forsok || [];
  state.forsok = state.alleForsok.find((f) => f.status === 'aktiv') || state.alleForsok.at(-1) || null;

  if (state.forsok) {
    const [{ data: dager }, { data: bel }] = await Promise.all([
      db.from('dager').select('*').eq('forsok_id', state.forsok.id).order('dato'),
      db.from('belonninger').select('*').eq('forsok_id', state.forsok.id).order('milepael'),
    ]);
    state.dager = dager || [];
    state.belonninger = bel || [];
    state.status = state.forsok.status === 'aktiv'
      ? beregn(state.forsok, state.dager)
      : { status: state.forsok.status };
  }
}

// Sjekker om forsøket er brutt (to glipp på rad) eller fullført,
// og om det er nådd nye milepæler. Oppdaterer databasen ved behov.
async function sjekkForsok() {
  const f = state.forsok;
  if (!f || f.status !== 'aktiv') return;
  const s = state.status;

  if (s.status === 'brudd') {
    await db.from('forsok').update({ status: 'avbrutt', avsluttet: s.bruddDato }).eq('id', f.id);
    await db.from('forsok').insert({
      bruker_id: f.bruker_id, nummer: f.nummer + 1, startdato: leggTil(s.bruddDato, 1),
    });
    sessionStorage.setItem('nyttForsok', '1');
    await hentAlt();
    return sjekkForsok();
  }

  if (s.status === 'fullfort') {
    await db.from('forsok').update({ status: 'fullfort', avsluttet: s.dato }).eq('id', f.id);
  }

  // Lag belønningsrader for milepæler som er nådd
  for (const m of MILEPAELER) {
    if (s.fullforte >= m && !state.belonninger.some((b) => b.milepael === m)) {
      const { data } = await db.from('belonninger')
        .insert({ forsok_id: f.id, milepael: m, valg: m === 75 ? '5000 kr' : null })
        .select().single();
      if (data) state.belonninger.push(data);
    }
  }
  if (s.status === 'fullfort') await hentAlt();
}

// =====================================================================
// LAGRE EN AVKRYSSING
// =====================================================================

async function lagreDag(dato, endring) {
  const { data, error } = await db.from('dager')
    .upsert({ forsok_id: state.forsok.id, dato, ...endring, endret: new Date().toISOString() },
      { onConflict: 'forsok_id,dato' })
    .select().single();
  if (error) return feil(error);

  const i = state.dager.findIndex((d) => d.dato === dato);
  const varFullfort = erFullfort(state.dager[i]);
  if (i >= 0) state.dager[i] = data; else state.dager.push(data);
  state.dager.sort((a, b) => a.dato.localeCompare(b.dato));
  state.status = beregn(state.forsok, state.dager);

  if (!varFullfort && erFullfort(data)) feiring(data.hviledag
    ? 'Hvile er også trening 💙'
    : `Dag fullført! ${['🎉', '💪', '🥋', '⭐', '🔥'][Math.floor(Math.random() * 5)]}`);

  await sjekkForsok();
  tegn();
}

// =====================================================================
// TEGNE SKJERMBILDENE
// =====================================================================

function tegn() {
  if (!state.bruker) {
    app.innerHTML = `<main class="kort sentrert"><h2>Ingen bruker ennå</h2>
      <p>Lag Karolines bruker i Supabase først.</p>${loggUtKnapp()}</main>`;
    return bindLoggUt();
  }

  const erAdmin = state.meg.rolle === 'admin';
  const faner = erAdmin
    ? [['idag', 'I dag', '✅'], ['fremgang', 'Fremgang', '📈'], ['admin', 'Admin', '🔧'], ['info', 'Info', '📖']]
    : [['idag', 'I dag', '✅'], ['fremgang', 'Fremgang', '📈'], ['info', 'Info', '📖'], ['meg', 'Meg', '🙂']];

  let innhold = '';
  if (state.fane === 'idag') innhold = visIdag();
  if (state.fane === 'fremgang') innhold = visFremgang();
  if (state.fane === 'info') innhold = visInfo();
  if (state.fane === 'meg') innhold = visMeg();
  if (state.fane === 'admin') innhold = visAdmin();

  app.innerHTML = `
    <div class="side">${innhold}</div>
    <nav class="faner">
      ${faner.map(([id, navn, ikon]) => `
        <button data-fane="${id}" class="${state.fane === id ? 'aktiv' : ''}">
          <span>${ikon}</span>${navn}
        </button>`).join('')}
    </nav>`;

  document.querySelectorAll('[data-fane]').forEach((b) => b.addEventListener('click', () => {
    state.fane = b.dataset.fane;
    state.valgtDato = null;
    tegn();
    window.scrollTo(0, 0);
  }));
  bindHendelser();
  visBelonningsvalg();
}

// ---------- I DAG ----------

function visIdag() {
  const s = state.status;
  if (!state.forsok) {
    return `<section class="kort sentrert"><h2>Snart i gang!</h2>
      <p>Startdatoen er ikke satt ennå. BonusPappa legger den inn.</p></section>`;
  }
  if (s.status === 'venter') {
    return `<section class="kort sentrert">
      <p class="overtittel">KAROLINE75</p>
      <div class="stortall">${s.dagerTilStart}</div>
      <p>${s.dagerTilStart === 1 ? 'dag' : 'dager'} til start – ${penDato(state.forsok.startdato)}</p>
      <p class="liten">Gjør det lett å starte: legg boka på puta og vannflaska ved døra.</p>
    </section>`;
  }
  if (s.status === 'fullfort') {
    return `<section class="kort sentrert feiret">
      <div class="stortall">75</div><h2>Du klarte det! 🏆</h2>
      <p>75 dager med struktur, trening og vaner. Det er virkelig sterkt.</p>
      <p><strong>5000 kr</strong> er låst opp!</p></section>`;
  }

  const dato = state.valgtDato || iDag();
  const iGar = leggTil(iDag(), -1);
  const dag = state.dager.find((d) => d.dato === dato) || {};
  const kanVelgeIGar = iGar >= state.forsok.startdato;
  const prosent = Math.round((s.fullforte / MAL) * 100);
  const nyttForsok = sessionStorage.getItem('nyttForsok') && state.forsok.nummer > 1;

  return `
    ${nyttForsok ? `<section class="kort beskjed">
      <strong>Nytt forsøk – nr. ${state.forsok.nummer}</strong>
      <p>Nana korobi ya oki: fall sju ganger, reis deg åtte. Du har gjort det før, og du klarer det igjen.</p>
    </section>` : ''}

    <section class="kort topp">
      <div class="ring" style="--p:${prosent}">
        <div><strong>${s.dagNr}</strong><span>av ${MAL}</span></div>
      </div>
      <div>
        <p class="overtittel">DAG ${s.dagNr}${state.forsok.nummer > 1 ? ` · FORSØK ${state.forsok.nummer}` : ''}</p>
        <p><strong>${s.fullforte}</strong> dager fullført</p>
        <p class="liten">Mål: ${penDato(s.sluttdato)}</p>
      </div>
    </section>

    ${s.glippIGar && dato === iDag() ? `<section class="kort advarsel">
      I går ble ikke fullført, så i dag tar du dag ${s.dagNr} på nytt. Aldri to på rad – du fikser dette! 💪
    </section>` : ''}

    ${erSondag(dato) ? `<section class="kort beskjed">
      <strong>📸 Søndag – fremgangssjekk</strong>
      <p>Ta et bilde eller en kort video av skillet ditt på telefonen, eller skriv resultatet i loggen under.</p>
    </section>` : ''}

    <section class="kort">
      ${kanVelgeIGar ? `<div class="datovalg">
        <button data-dato="${iGar}" class="${dato === iGar ? 'valgt' : ''}">I går</button>
        <button data-dato="${iDag()}" class="${dato === iDag() ? 'valgt' : ''}">I dag</button>
      </div>` : ''}
      <h2>${dato === iDag() ? 'Dagens seks' : penDato(dato)}</h2>
      ${dag.hviledag ? `<p class="hvile">Hviledag registrert. Det teller som gjennomført. God bedring! 💙</p>`
        : `<div class="ruter">
        ${RUTER.map(([k, navn, hjelp]) => `
          <button class="rute ${dag[k] ? 'krysset' : ''}" data-rute="${k}" data-dato="${dato}">
            <span class="boks">${dag[k] ? '✓' : ''}</span>
            <span><strong>${navn}</strong><small>${hjelp}</small></span>
          </button>`).join('')}
      </div>
      <p class="teller">${antallKryss(dag)} av ${RUTER.length}${antallKryss(dag) === RUTER.length - 1 ? ' – bare én igjen!' : ''}</p>`}

      <label class="logg">Hva øvde du på i dag?
        <textarea id="logg" data-dato="${dato}" rows="2" placeholder="F.eks. «Holdt håndstående mot veggen i 25 sekunder»">${esc(dag.logg)}</textarea>
      </label>

      <button class="lenkeknapp" id="hviledag" data-dato="${dato}">
        ${dag.hviledag ? 'Angre hviledag' : '🤒 Syk eller skadet? Registrer hviledag'}
      </button>
    </section>`;
}

// ---------- FREMGANG ----------

function visFremgang() {
  if (!state.forsok || state.status?.status === 'venter') {
    return `<section class="kort sentrert"><p>Fremgangen vises når du har startet.</p></section>`;
  }
  const s = state.status;
  const liste = dagsliste(state.forsok, state.dager, iDag(), s.sluttdato);
  const logger = state.dager.filter((d) => d.logg).reverse();

  return `
    <section class="kort">
      <h2>${s.fullforte} kryss-dager 🎯</h2>
      <p class="liten">Se på hvor mange kryss du har, ikke hvor mange som mangler.</p>
      ${rutenett(liste)}
      <div class="forklaring">
        <span><i class="fullfort"></i>Fullført</span><span><i class="nesten"></i>Nesten</span>
        <span><i class="glipp"></i>Glipp</span><span><i class="idag"></i>I dag</span>
      </div>
    </section>

    <section class="kort">
      <h2>Belønninger</h2>
      ${MILEPAELER.map((m) => {
        const b = state.belonninger.find((x) => x.milepael === m);
        const igjen = m - (s.fullforte || 0);
        return `<div class="belonning ${b ? 'opplast' : ''}">
          <span class="merke">${m}</span>
          <div><strong>${m === 30 ? 'Sushi, kino eller ny bukse' : m === 60 ? 'Ditt eget ønske' : '5000 kr'}</strong>
          <small>${b ? (b.valg ? `Valgt: ${esc(b.valg)}${b.innfridd ? ' · ✅ Gitt' : ''}` : 'Låst opp – velg belønning!')
            : `${igjen} dager igjen`}</small></div>
        </div>`;
      }).join('')}
    </section>

    <section class="kort">
      <h2>Fremgangsloggen din</h2>
      ${logger.length ? logger.map((d) => `<p class="loggrad"><small>${penDato(d.dato, false)}</small>${esc(d.logg)}</p>`).join('')
        : '<p class="liten">Skriv én setning hver dag om hva du øvde på, så dukker den opp her.</p>'}
    </section>

    ${state.alleForsok.length > 1 ? `<section class="kort"><h2>Tidligere forsøk</h2>
      ${state.alleForsok.filter((f) => f.id !== state.forsok.id).map((f) =>
        `<p>Forsøk ${f.nummer}: ${penDato(f.startdato, false)} – ${f.avsluttet ? penDato(f.avsluttet, false) : ''}</p>`).join('')}
    </section>` : ''}`;
}

function rutenett(liste, klikkbar = false) {
  return `<div class="rutenett">
    ${liste.map((d) => `<div class="celle ${d.status}${klikkbar && d.status !== 'kommer' ? ' klikk' : ''}" ${klikkbar && d.status !== 'kommer' ? `data-rediger="${d.dato}"` : ''}
      title="${penDato(d.dato)}">${d.dagNr || (d.status === 'nesten' ? '6/7' : '')}</div>`).join('')}
  </div>`;
}

// ---------- INFO ----------

function visInfo() {
  return `
    <section class="kort">
      <h2>Veien til fritt håndstående</h2>
      <p class="liten">Gå videre når du klarer steget rolig og kontrollert. To uker eller fire – begge deler er riktig.</p>
      <ol class="steg">
        <li><strong>Hollow body og planke.</strong> Korsryggen ned i gulvet. Mål: 30 sek.</li>
        <li><strong>Gå opp veggen.</strong> Fra planke, gå baklengs opp veggen. Mål: 20–30 sek.</li>
        <li><strong>Hold mot veggen.</strong> Strake armer, skuldrene mot ørene. Mål: 45–60 sek.</li>
        <li><strong>Spark opp med ryggen mot veggen.</strong> Løft én og én fot og finn balansen.</li>
        <li><strong>Fritt.</strong> Korte forsøk, og snu ut til siden med en kvart vending.</li>
      </ol>
    </section>
    <section class="kort">
      <h2>Tøying og splitt</h2>
      <ul><li>Tøy når du er varm, gjerne rett etter trening.</li>
        <li>Hold 30–60 sekunder og pust rolig.</li>
        <li>Det skal stramme, ikke gjøre vondt. Tøy begge sider like mye.</li></ul>
      <p><strong>Fire stillinger:</strong> lav utfall, halv splitt, sommerfugl og frosk.</p>
    </section>
    <section class="kort">
      <h2>Søvn, mat og hodet</h2>
      <p><strong>Søvn er trening.</strong> Du trenger 9–11 timer. Legg vekk mobilen 30–60 min før du sover.</p>
      <p><strong>Mat er drivstoff.</strong> Mer trening betyr mer mat. Hvis maten føles vanskelig, snakk med noen du stoler på.</p>
      <p><strong>Gjør noe vondt?</strong> Stopp, og si fra til treneren eller en voksen.</p>
    </section>
    <section class="kort">
      <h2>Fra dojoen</h2>
      <p><strong>Nana korobi ya oki</strong> – fall sju ganger, reis deg åtte.</p>
      <p><strong>Seiryoku zenyo</strong> – best mulig bruk av kreftene.</p>
      <p><strong>Jita kyoei</strong> – gjensidig fremgang.</p>
    </section>`;
}

// ---------- MEG ----------

function visMeg() {
  const b = state.bruker;
  return `
    <section class="kort">
      <h2>Mine mål</h2>
      <label>Mitt matmål<input id="matmal" value="${esc(b.matmal)}" placeholder="F.eks. grønnsaker til middag"></label>
      <label>Mitt skill<input id="skill" value="${esc(b.skill)}" placeholder="F.eks. håndstående"></label>
      <button class="hovedknapp" id="lagreMal">Lagre</button>
    </section>
    ${visVarselkort()}
    <section class="kort">
      <h2>Legg appen på hjemskjermen</h2>
      <p class="liten">Åpne appen i Safari, trykk på Del-knappen (firkant med pil opp) og velg «Legg til på Hjem-skjerm».</p>
    </section>
    ${loggUtKnapp()}`;
}

// ---------- ADMIN ----------

function visAdmin() {
  const f = state.forsok;
  const s = state.status;
  let html = `<section class="kort"><h2>Admin – ${esc(state.bruker.navn || 'Karoline')}</h2>`;

  if (!f || f.status !== 'aktiv' || s?.status === 'venter') {
    html += `<label>Startdato${f?.status === 'aktiv' ? ' (kan endres før start)' : ''}
        <input type="date" id="startdato" value="${f?.status === 'aktiv' ? f.startdato : ''}"></label>
      <button class="hovedknapp" id="settStart">${f?.status === 'aktiv' ? 'Endre startdato' : 'Start nytt forsøk'}</button>`;
  } else {
    html += `<p>Forsøk ${f.nummer} · startet ${penDato(f.startdato, false)}</p>
      <p><strong>${s.fullforte}</strong> av ${MAL} fullført · mål ${penDato(s.sluttdato, false)}</p>
      ${s.glippIGar ? '<p class="advarsel">⚠️ Glipp i går – i dag må sitte.</p>' : ''}`;
  }
  html += `</section>`;

  if (f && s?.status !== 'venter') {
    const valgt = state.valgtDato;
    html += `<section class="kort"><h2>Rett en dag</h2>
      <p class="liten">Trykk på en dag for å se eller rette avkryssingene.</p>
      ${rutenett(dagsliste(f, state.dager, iDag(), s?.sluttdato || f.avsluttet), true)}</section>`;
    if (valgt) {
      const dag = state.dager.find((d) => d.dato === valgt) || {};
      html += `<section class="kort"><h2>${penDato(valgt)}</h2>
        <div class="ruter">${RUTER.map(([k, navn]) => `
          <button class="rute ${dag[k] ? 'krysset' : ''}" data-rute="${k}" data-dato="${valgt}">
            <span class="boks">${dag[k] ? '✓' : ''}</span><span><strong>${navn}</strong></span></button>`).join('')}
        </div>
        <button class="lenkeknapp" id="hviledag" data-dato="${valgt}">${dag.hviledag ? 'Angre hviledag' : 'Sett som hviledag'}</button>
        ${dag.logg ? `<p class="loggrad">${esc(dag.logg)}</p>` : ''}</section>`;
    }
  }

  html += `<section class="kort"><h2>Belønninger</h2>
    ${state.belonninger.length ? state.belonninger.map((b) => `
      <div class="belonning opplast"><span class="merke">${b.milepael}</span>
        <div><strong>${esc(b.valg || 'Ikke valgt ennå')}</strong>
        <label class="hake"><input type="checkbox" data-innfridd="${b.id}" ${b.innfridd ? 'checked' : ''}> Gitt</label></div>
      </div>`).join('') : '<p class="liten">Ingen milepæler nådd ennå.</p>'}
    </section>
    ${visVarselkort()}
    ${loggUtKnapp()}`;
  return html;
}

// ---------- PÅMINNELSER ----------

function erHjemskjerm() {
  return window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
}

function visVarselkort() {
  const kanPush = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  let innhold;
  if (!kanPush || !erHjemskjerm()) {
    innhold = `<p class="liten">Påminnelser virker bare når appen er lagt på hjemskjermen og åpnet derfra.
      Åpne siden i Safari → Del → «Legg til på Hjem-skjerm».</p>`;
  } else if (Notification.permission === 'granted') {
    innhold = `<p>✅ Påminnelser er på.</p>
      <button class="hovedknapp" id="slaPaVarsler">Koble til på nytt</button>
      <button class="lenkeknapp" id="testVarsel">Send et testvarsel</button>`;
  } else if (Notification.permission === 'denied') {
    innhold = `<p class="liten">Varsler er slått av. Gå til Innstillinger → Varslinger → Karoline75 og slå dem på.</p>`;
  } else {
    innhold = `<p class="liten">${state.meg.rolle === 'admin'
      ? 'Få beskjed om milepæler, belønninger og glipp.'
      : 'Få påminnelse kl. 07, 17 og 20.30 når dagen ikke er fullført.'}</p>
      <button class="hovedknapp" id="slaPaVarsler">🔔 Slå på påminnelser</button>`;
  }
  return `<section class="kort"><h2>Påminnelser</h2>${innhold}</section>`;
}

// Gjør om den offentlige nøkkelen til formatet nettleseren vil ha
function nokkelTilBytes(base64) {
  const fyll = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + fyll).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

async function slaPaVarsler() {
  try {
    const svar = await Notification.requestPermission();
    if (svar !== 'granted') { melding('Varsler ble ikke tillatt'); return tegn(); }
    const reg = await navigator.serviceWorker.ready;
    const abonnement = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: nokkelTilBytes(VAPID_PUBLIC_KEY),
    });
    const j = abonnement.toJSON();
    const { error } = await db.from('push_abonnement').upsert(
      { bruker_id: state.meg.id, endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth },
      { onConflict: 'endpoint' },
    );
    if (error) return feil(error);
    melding('Påminnelser er på 🔔');
    tegn();
  } catch (e) {
    feil(e);
  }
}

function loggUtKnapp() {
  return `<button class="lenkeknapp" id="loggUt">Logg ut</button>`;
}

// =====================================================================
// BELØNNINGSVALG (dukker opp når en milepæl er nådd)
// =====================================================================

function visBelonningsvalg() {
  if (state.meg.rolle === 'admin') return;
  const b = state.belonninger.find((x) => !x.valg);
  if (!b) return;
  const valg = b.milepael === 30
    ? `<div class="valg">${['🍣 Sushi', '🎬 Kino', '👖 Ny bukse'].map((v) =>
        `<button class="valgknapp" data-valg="${v.slice(v.indexOf(' ') + 1)}">${v}</button>`).join('')}</div>`
    : `<input id="eget" placeholder="Hva ønsker du deg?"><button class="hovedknapp" id="lagreEget">Lagre ønsket</button>`;

  const over = document.createElement('div');
  over.className = 'overlegg';
  over.innerHTML = `<div class="kort sentrert feiret">
    <div class="stortall">${b.milepael}</div>
    <h2>${b.milepael} dager! 🎉</h2>
    <p>${b.milepael === 30 ? 'Velg belønningen din:' : 'Du har fortjent et ønske. Hva skal det være?'}</p>
    ${valg}</div>`;
  document.body.appendChild(over);

  const lagre = async (tekst) => {
    if (!tekst) return;
    const { error } = await db.from('belonninger').update({ valg: tekst }).eq('id', b.id);
    if (error) return feil(error);
    b.valg = tekst;
    over.remove();
    melding(`Belønning valgt: ${tekst}`);
    tegn();
  };
  over.querySelectorAll('[data-valg]').forEach((k) => k.addEventListener('click', () => lagre(k.dataset.valg)));
  over.querySelector('#lagreEget')?.addEventListener('click', () => lagre(over.querySelector('#eget').value.trim()));
}

function feiring(tekst) {
  const f = document.createElement('div');
  f.className = 'feiring';
  f.textContent = tekst;
  document.body.appendChild(f);
  setTimeout(() => f.remove(), 2200);
}

// =====================================================================
// KNAPPER
// =====================================================================

function bindLoggUt() {
  $('#loggUt')?.addEventListener('click', async () => { await db.auth.signOut(); visInnlogging(); });
}

function bindHendelser() {
  bindLoggUt();

  $('#slaPaVarsler')?.addEventListener('click', slaPaVarsler);
  $('#testVarsel')?.addEventListener('click', async () => {
    const { error } = await db.functions.invoke('paminnelser', { body: { type: 'test' } });
    if (error) return feil(error);
    melding('Testvarsel sendt – sjekk varslene');
  });

  document.querySelectorAll('[data-rute]').forEach((k) => k.addEventListener('click', () => {
    const dag = state.dager.find((d) => d.dato === k.dataset.dato) || {};
    const ny = !dag[k.dataset.rute];
    lagreDag(k.dataset.dato, { [k.dataset.rute]: ny });
    if (ny && k.dataset.rute === 'ovd_skill') setTimeout(() => $('#logg')?.focus(), 300);
  }));

  document.querySelectorAll('.datovalg [data-dato]').forEach((k) => k.addEventListener('click', () => {
    state.valgtDato = k.dataset.dato === iDag() ? null : k.dataset.dato;
    tegn();
  }));

  $('#logg')?.addEventListener('change', (e) => lagreDag(e.target.dataset.dato, { logg: e.target.value.trim() || null }));

  $('#hviledag')?.addEventListener('click', (e) => {
    const dato = e.currentTarget.dataset.dato;
    const dag = state.dager.find((d) => d.dato === dato) || {};
    lagreDag(dato, { hviledag: !dag.hviledag });
  });

  $('#lagreMal')?.addEventListener('click', async () => {
    const endring = { matmal: $('#matmal').value.trim() || null, skill: $('#skill').value.trim() || null };
    const { error } = await db.from('profiler').update(endring).eq('id', state.bruker.id);
    if (error) return feil(error);
    Object.assign(state.bruker, endring);
    melding('Lagret ✓');
  });

  // Admin
  document.querySelectorAll('[data-rediger]').forEach((c) => c.addEventListener('click', () => {
    state.valgtDato = c.dataset.rediger;
    tegn();
  }));

  $('#settStart')?.addEventListener('click', async () => {
    const dato = $('#startdato').value;
    if (!dato) return melding('Velg en dato først');
    const f = state.forsok;
    const res = f?.status === 'aktiv'
      ? await db.from('forsok').update({ startdato: dato }).eq('id', f.id)
      : await db.from('forsok').insert({
        bruker_id: state.bruker.id, nummer: (state.alleForsok.at(-1)?.nummer || 0) + 1, startdato: dato,
      });
    if (res.error) return feil(res.error);
    melding('Startdato lagret ✓');
    await hentAlt();
    tegn();
  });

  document.querySelectorAll('[data-innfridd]').forEach((c) => c.addEventListener('change', async () => {
    const { error } = await db.from('belonninger').update({ innfridd: c.checked }).eq('id', c.dataset.innfridd);
    if (error) return feil(error);
    state.belonninger.find((b) => String(b.id) === c.dataset.innfridd).innfridd = c.checked;
    melding(c.checked ? 'Markert som gitt ✓' : 'Endret');
  }));
}

// =====================================================================
// OPPSTART
// =====================================================================

// Registrer service workeren (trengs for varsler)
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');

async function start() {
  const { data: { session } } = await db.auth.getSession();
  if (!session) return visInnlogging();
  try {
    await hentAlt();
    await sjekkForsok();
    if (state.meg.rolle === 'admin' && state.fane === 'idag') state.fane = 'admin';
    tegn();
  } catch (e) {
    feil(e);
  }
}

// Når hun åpner appen igjen (f.eks. neste morgen), hent ferske data
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.meg) start();
});

start();
