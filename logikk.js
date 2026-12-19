// =====================================================================
// logikk.js – reglene for Karoline75
// Her ligger ingen knapper eller skjermbilder, bare regning:
// hvilken dag er det, hvor mange dager er fullført, og har det blitt
// to glipp på rad? Da er det lett å teste reglene hver for seg.
// =====================================================================

export const MAL = 75;                 // antall dager som skal fullføres
export const MILEPAELER = [30, 60, 75];

// De sju rutene fra sjekklisten: [kolonnenavn i databasen, tittel, hjelpetekst]
export const RUTER = [
  ['okt1',      'Økt 1',        '30 min – judo teller'],
  ['okt2',      'Økt 2',        '30 min – skills eller tøying'],
  ['ute',       'Én økt ute',   'En rolig gåtur holder'],
  ['vann',      'Vann',         '2–2,5 liter'],
  ['spist',     'Spist nok',    'Frokost, måltider og mat etter trening'],
  ['lest',      'Lest',         '10 sider'],
  ['ovd_skill', 'Øvd på skill', '5–10 minutter'],
];

// ---------- Datoer ----------
// Vi lagrer datoer som tekst «ÅÅÅÅ-MM-DD». Det er enkelt å sammenligne
// og sortere, og vi slipper trøbbel med tidssoner.

export function tilStreng(d) {
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

export function fraStreng(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d, 12);   // kl. 12 for å unngå sommertid-hopp
}

export function iDag() {
  return tilStreng(new Date());
}

export function leggTil(s, antall) {
  const d = fraStreng(s);
  d.setDate(d.getDate() + antall);
  return tilStreng(d);
}

export function dagerMellom(fra, til) {
  return Math.round((fraStreng(til) - fraStreng(fra)) / 86400000);
}

export function erSondag(s) {
  return fraStreng(s).getDay() === 0;
}

const UKEDAGER = ['søndag', 'mandag', 'tirsdag', 'onsdag', 'torsdag', 'fredag', 'lørdag'];
const MANEDER = ['januar', 'februar', 'mars', 'april', 'mai', 'juni', 'juli',
  'august', 'september', 'oktober', 'november', 'desember'];

export function penDato(s, medUkedag = true) {
  const d = fraStreng(s);
  const tekst = `${d.getDate()}. ${MANEDER[d.getMonth()]}`;
  return medUkedag ? `${UKEDAGER[d.getDay()]} ${tekst}` : tekst;
}

// ---------- En enkelt dag ----------

export function antallKryss(dag) {
  if (!dag) return 0;
  return RUTER.filter(([k]) => dag[k]).length;
}

// En dag teller som fullført når alle sju rutene er krysset av,
// eller når hun har trykket «Hviledag» (syk eller skadet).
export function erFullfort(dag) {
  return !!dag && (dag.hviledag || antallKryss(dag) === RUTER.length);
}

// ---------- Hele forsøket ----------
// Går gjennom dag for dag fra startdatoen og teller.
//  - Fullført dag: telleren går én frem.
//  - Glipp: dagen må tas på nytt (telleren står stille).
//  - To glipp på rad: forsøket er brutt.
// Dagen i dag regnes ikke som glipp før den er over.

export function beregn(forsok, dager, idag = iDag()) {
  const perDato = {};
  for (const d of dager) perDato[d.dato] = d;

  if (idag < forsok.startdato) {
    return { status: 'venter', dagerTilStart: dagerMellom(idag, forsok.startdato) };
  }

  let fullforte = 0;
  let glippPaRad = 0;

  for (let d = forsok.startdato; d < idag; d = leggTil(d, 1)) {
    if (erFullfort(perDato[d])) {
      fullforte++;
      glippPaRad = 0;
      if (fullforte === MAL) return { status: 'fullfort', fullforte, dato: d };
    } else {
      glippPaRad++;
      if (glippPaRad >= 2) return { status: 'brudd', fullforte, bruddDato: d };
    }
  }

  const idagFullfort = erFullfort(perDato[idag]);
  const totalt = fullforte + (idagFullfort ? 1 : 0);
  if (totalt >= MAL) return { status: 'fullfort', fullforte: MAL, dato: idag };

  const gjenstar = MAL - totalt;
  return {
    status: 'aktiv',
    fullforte: totalt,
    dagNr: idagFullfort ? totalt : totalt + 1,   // dagen hun jobber med
    idagFullfort,
    glippIGar: glippPaRad === 1,                  // én glipp – i dag må det sitte
    gjenstar,
    sluttdato: leggTil(idag, idagFullfort ? gjenstar : gjenstar - 1),
  };
}

// Status for hver kalenderdag i forsøket – brukes til rutenettet.
// Gir 'fullfort', 'nesten' (6 av 7), 'glipp', 'idag' eller 'kommer'.
export function dagsliste(forsok, dager, idag = iDag(), sluttdato = null) {
  const perDato = {};
  for (const d of dager) perDato[d.dato] = d;
  const slutt = sluttdato || forsok.avsluttet || idag;
  const liste = [];
  let teller = 0;
  for (let d = forsok.startdato; d <= slutt; d = leggTil(d, 1)) {
    const dag = perDato[d];
    let status;
    if (erFullfort(dag)) { status = 'fullfort'; teller++; }
    else if (d === idag) status = 'idag';
    else if (d > idag) status = 'kommer';
    else if (antallKryss(dag) === RUTER.length - 1) status = 'nesten';
    else status = 'glipp';
    liste.push({ dato: d, status, dagNr: status === 'fullfort' ? teller : null, kryss: antallKryss(dag), hviledag: !!dag?.hviledag });
  }
  return liste;
}
