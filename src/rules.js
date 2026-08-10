const GENERIC_NAVIGATION_TITLES = new Set([
  'visit','bezoek','bezoeken','visiting','who we are','wie we zijn','what we do','wat we doen','the building','het gebouw',
  'support us','steun ons','organization','organisation','organisatie','opening hours','openingstijden','partners',
  'team','home','shop','winkel','newsletter','see also','zie ook','programme','program','now showing',
  'the family of migrants','hku as a workplace','applying step by step','vacancy','vacancies','vacature','vacatures',
  'jobs','careers','werken bij','werken bij ons','join us',
]);

const EXCLUDED_TITLE = /^(?:internship|intern|trainee|traineeship|stage|stagiair|stagiaire)\b/i;
const EXCLUDED_EMPLOYMENT = /\b(?:internship|traineeship|stageplaats|meewerkstage|afstudeerstage|stagevergoeding|stagiair|stagiaire|volunteer(?:ing)?\s+(?:position|role|vacancy|work)|vrijwilligers?(?:functie|werk|vacature|vergoeding)|als\s+(?:nieuwe?\s+)?vrijwilliger|as\s+(?:a\s+)?volunteer|(?:op\s+)?vrijwillige\s+basis|on\s+(?:a\s+)?voluntary\s+basis|onbezoldigd|unpaid role|unpaid position|open application|open sollicitatie)\b/i;
const VOLUNTEER_TITLE = /^(?:volunteers?|vrijwilligers?)(?:\s|[-/:()]|$)/i;
const PAID_VOLUNTEER_COORDINATION_TITLE = /^(?:volunteers?|vrijwilligers?)(?:\s*[-/:]\s*|\s*)?(?:coordinator|coördinator|manager|lead)\b/i;
const EMPLOYMENT_EVIDENCE = /\b(?:apply|solliciteer|solliciteren|reageer|reageren|deadline|closing date|sluitingsdatum|salary|salaris|bezoldiging|remuneration|honorarium|vergoeding|cao|fte|\d+(?:[.,]\d+)?\s*(?:-|–|—|tot|to)?\s*\d*(?:[.,]\d+)?\s*(?:uur|hours?|u\.?)(?:\s*(?:per|p\/?w|week))?|full[- ]?time|part[- ]?time|deeltijd|voltijd|freelance|zzp|employment contract|arbeidsovereenkomst|contractduur|contract type|dienstverband|aanstelling|projectaanstelling)\b/i;

function cleanText(value) { return String(value ?? '').replace(/\s+/g, ' ').trim(); }
export function normalizeTitle(title) { return cleanText(title); }
export function isGenericNavigationTitle(title) { return GENERIC_NAVIGATION_TITLES.has(normalizeTitle(title).toLowerCase()); }
export function isMissingPageTitle(title) { return /^(?:404(?:\b|\s*[-–—|:])|not found\b|page not found\b|pagina niet gevonden\b|pagina bestaat niet\b)/i.test(normalizeTitle(title)); }
export function hasEmploymentEvidence(text) { return EMPLOYMENT_EVIDENCE.test(String(text ?? '')); }
export function isExplicitlyExcludedEmployment(text) { return EXCLUDED_EMPLOYMENT.test(String(text ?? '')); }
export function isExcludedTitle(title) { return EXCLUDED_TITLE.test(normalizeTitle(title)); }
export function isExcludedCandidateReference(title, url = '') {
  if (isExcludedTitle(title) || isExplicitlyExcludedEmployment(title)) return true;
  try {
    const path = decodeURIComponent(new URL(url).pathname).toLowerCase();
    return /(?:open[-_/](?:sollicitatie|application)|(?:^|[-_/])(?:stage-bij|vacature-stage|stagiair|stagiaire|internship|traineeship)(?:[-_/]|$))/.test(path);
  } catch { return false; }
}
export function isVolunteerOnlyTitle(title) {
  const cleanTitle = normalizeTitle(title);
  return VOLUNTEER_TITLE.test(cleanTitle) && !PAID_VOLUNTEER_COORDINATION_TITLE.test(cleanTitle);
}

export function verifyCandidate({ title, identityProof = false, employmentText = '' }) {
  const cleanTitle = normalizeTitle(title);
  if (!cleanTitle) return { verified: false, reason: 'missing title' };
  if (isGenericNavigationTitle(cleanTitle)) return { verified: false, reason: 'generic navigation title' };
  if (isVolunteerOnlyTitle(cleanTitle)) return { verified: false, reason: 'volunteer-only title' };
  if (isExcludedTitle(cleanTitle) || isExplicitlyExcludedEmployment(employmentText)) return { verified: false, reason: 'excluded employment type' };
  if (!identityProof) return { verified: false, reason: 'missing vacancy identity proof' };
  if (!hasEmploymentEvidence(`${cleanTitle} ${employmentText}`)) return { verified: false, reason: 'missing employment evidence' };
  return { verified: true, reason: 'identity and employment evidence present' };
}
