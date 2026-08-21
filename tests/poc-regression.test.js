import test from 'node:test';
import assert from 'node:assert/strict';
import { isKnownAtsUrl, resolveVacancySource, scoreSourcePage } from '../src/discovery.js';
import { extractCandidates } from '../src/extract.js';
import { needsBrowserValidation, pageFromPdfText } from '../src/loader.js';
import { normalizeVerifiedVacancy, vacancyLocation } from '../src/normalize.js';
import { verifyJobPage } from '../src/verify.js';
import { applySourceProfile, candidateUrlAllowed, sourceProfile } from '../src/source-profiles.js';
import { explicitlyZeroVacancies } from '../src/zero-state.js';

function page(url, html) { return { requestedUrl: url, finalUrl: url, html, text: String(html).replace(/<[^>]+>/g, ' '), error: null, method: 'CHEERIO' }; }

test('Melly About page with an exact Vacancies section is accepted as a source even with zero jobs', () => {
  const url = 'https://www.kunstinstituutmelly.nl/en/about';
  const html = '<html><head><title>About</title></head><body><main><h1>About</h1><h3>Vacancies</h3><p>At the moment, there are no vacancies.</p><a href="/files/report.pdf">Annual report</a></main></body></html>';
  assert.ok(scoreSourcePage(page(url, html)) >= 6);
});

test('Kunsthal working-at path is accepted as a vacancy source', () => {
  const url = 'https://www.kunsthal.nl/nl/over-de-kunsthal/organisatie/werken-bij-de-kunsthal/';
  const html = '<html><head><title>Werken bij de Kunsthal - Kunsthal</title></head><body><h1>Werken bij de Kunsthal</h1><p>Op dit moment heeft de Kunsthal de volgende vacatures.</p></body></html>';
  assert.ok(scoreSourcePage(page(url, html)) >= 6);
});

test('paid job is not rejected because a footer mentions internships', () => {
  const sourceUrl = 'https://nieuweinstituut.nl/projects/over-ons/vacatures';
  const url = 'https://nieuweinstituut.nl/pages/vacature-av-coordinator';
  const html = '<html><head><title>Vacature AV-coördinator</title></head><body><main><h1>Vacature AV-coördinator</h1><p>Nieuwe Instituut zoekt een AV-coördinator (18 uur)</p><p>Salaris volgens Museum CAO.</p><h4>Reageren</h4><p>Solliciteer uiterlijk 9 augustus 2026.</p></main><footer>Stageplaatsen en open sollicitaties</footer></body></html>';
  const result = verifyJobPage({ title: 'AV-coördinator', url, sourceUrl, method: 'JOB_URL_PATTERN', employmentText: '', identityProof: true }, page(url, html));
  assert.equal(result.decision, 'VERIFIED');
  assert.equal(result.title, 'AV-coördinator');
});

test('internship title remains excluded', () => {
  const sourceUrl = 'https://nieuweinstituut.nl/projects/over-ons/vacatures';
  const url = 'https://nieuweinstituut.nl/pages/vacature-stagiair-development';
  const html = '<html><head><title>Vacature Stagiair Development</title></head><body><main><h1>Stagiair Development</h1><p>32 uur per week. Solliciteer nu.</p></main></body></html>';
  const result = verifyJobPage({ title: 'Stagiair Development', url, sourceUrl, method: 'JOB_URL_PATTERN', employmentText: '', identityProof: true }, page(url, html));
  assert.equal(result.decision, 'REJECTED');
  assert.equal(result.reason, 'excluded employment type');
});

test('volunteer context remains excluded when a detail page shortens the role title', () => {
  const sourceUrl = 'https://www.weverijmuseum.nl/vacatures/';
  const url = 'https://www.weverijmuseum.nl/vacatures/vacature-administrateur/';
  const html = '<html><head><title>Vacature Administrateur</title></head><body><main><h1>Vacature Administrateur</h1><p>Het museum zoekt een administrateur als vrijwilliger.</p><p>Solliciteer nu voor 8 uur per week.</p></main></body></html>';
  const result = verifyJobPage({ title: 'Vrijwilliger Administrateur', url, sourceUrl, method: 'DETAIL_LINK', employmentText: '', identityProof: true }, page(url, html));
  assert.equal(result.decision, 'REJECTED');
  assert.equal(result.reason, 'volunteer-only title');
});

test('volunteer employment text is excluded when the role title omits volunteer status', () => {
  const sourceUrl = 'https://www.weverijmuseum.nl/vacatures/';
  const url = 'https://www.weverijmuseum.nl/vacature-gastheer-rondleider/';
  const html = '<html><head><title>Vacature Rondleider</title></head><body><main><h1>Vacature Rondleider</h1><p>Wij hebben een vrijwilligersvacature voor een rondleider.</p><p>Hopelijk begroeten we je als nieuwe vrijwilliger. Solliciteer nu.</p></main></body></html>';
  const result = verifyJobPage({ title: 'Rondleider (m/v)', url, sourceUrl, method: 'DETAIL_LINK', employmentText: '', identityProof: true }, page(url, html));
  assert.equal(result.decision, 'REJECTED');
  assert.equal(result.reason, 'excluded employment type');
});

test('Kunsthal CTA links inherit vacancy headings, including a non-vacature detail URL', () => {
  const url = 'https://www.kunsthal.nl/nl/over-de-kunsthal/organisatie/werken-bij-de-kunsthal/';
  const html = '<html><body><main><h2>Werken bij de Kunsthal</h2><h3>Manager Partnerships</h3><p>(32 - 36 uur)</p><p><a href="/nl/over-de-kunsthal/organisatie/werken-bij-de-kunsthal/vacature-manager-partnerships/">Lees hier de hele vacature.</a></p><h3>Medewerker beveiliging</h3><p>(18, 24 of 36 uur)</p><p><a href="/nl/medewerker-beveiliging/">Lees hier de volledige vacature en solliciteer!</a></p><h3>Coördinator Hospitality & Events</h3><p>(36 uur)</p><p><a href="/nl/over-de-kunsthal/organisatie/werken-bij-de-kunsthal/vacature-coordinator-hospitality-events-2026/">Lees hier de hele vacature.</a></p><h3>Medewerker Productie Tentoonstellingen</h3><p>(32-36 uur)</p><p><a href="/nl/over-de-kunsthal/organisatie/werken-bij-de-kunsthal/vacature-medewerker-productie-tentoonstellingen/">Lees hier de hele vacature!</a></p><h3>Stagiair marketing & communicatie</h3><p>(32 - 36 uur)</p><p><a href="/nl/over-de-kunsthal/organisatie/werken-bij-de-kunsthal/stage-marketing-en-communicatie/">Bekijk hier de volledige vacature en solliciteer!</a></p></main></body></html>';
  const candidates = extractCandidates(page(url, html), { jobUrlPattern: '' });
  assert.deepEqual(candidates.map((candidate) => candidate.title), ['Manager Partnerships', 'Medewerker beveiliging', 'Coördinator Hospitality & Events', 'Medewerker Productie Tentoonstellingen', 'Stagiair marketing & communicatie']);
});

test('Kunsthal detail page ignores site-brand h1 and uses vacancy heading', () => {
  const sourceUrl = 'https://www.kunsthal.nl/nl/over-de-kunsthal/organisatie/werken-bij-de-kunsthal/';
  const url = 'https://www.kunsthal.nl/nl/over-de-kunsthal/organisatie/werken-bij-de-kunsthal/vacature-manager-partnerships/?edit&language=nl';
  const detailHtml = '<html><head><title>Vacature Manager Partnerships - Kunsthal</title></head><body><header><h1>Kunsthal Rotterdam</h1></header><main><h2>Vacature Manager Partnerships</h2><h3>Manager Partnerships (32 - 36 uur)</h3><p>Salaris volgens Museum-cao.</p><p>Een arbeidsovereenkomst voor de duur van één jaar.</p><p>Solliciteren kan tot uiterlijk 24 augustus 2026.</p></main></body></html>';
  const candidate = { title: 'Manager Partnerships', url, sourceUrl, method: 'DETAIL_LINK', employmentText: 'Stagiair marketing & communicatie 18, 24 of 36 uur', identityProof: true };
  const result = verifyJobPage(candidate, page(url, detailHtml));
  assert.equal(result.decision, 'VERIFIED');
  assert.equal(result.title, 'Manager Partnerships');
});

test('embedded style text inside a Nieuwe Instituut heading cannot contaminate the canonical title', () => {
  const sourceUrl = 'https://nieuweinstituut.nl/projects/over-ons/vacatures';
  const url = 'https://nieuweinstituut.nl/pages/vacature-av-coordinator';
  const detailHtml = '<html><head><title>AV-coördinator | Nieuwe Instituut</title></head><body><main><h1><style>.css-a039nd{font-size:40px}</style>Vacature AV-coördinator</h1><p>18 uur per week. Salaris volgens Museum CAO.</p><p>Solliciteer uiterlijk 9 augustus 2026.</p></main></body></html>';
  const candidate = { title: 'AV-coördinator', url, sourceUrl, method: 'JOB_URL_PATTERN', employmentText: '', identityProof: true };
  const result = verifyJobPage(candidate, page(url, detailHtml));
  assert.equal(result.decision, 'VERIFIED');
  assert.equal(result.title, 'AV-coördinator');
  assert.equal(result.title.includes('.css-'), false);
});

test('duplicated Nieuwe Instituut vacancy heading collapses to one canonical title', () => {
  const sourceUrl = 'https://nieuweinstituut.nl/projects/over-ons/vacatures';
  const url = 'https://nieuweinstituut.nl/pages/vacature-dataspecialist';
  const detailHtml = '<html><head><title>Vacature Dataspecialist</title></head><body><main><h1>Vacature DataspecialistVacature Dataspecialist</h1><p>Nieuwe Instituut zoekt een Dataspecialist (32-36 uur).</p><p>Salaris volgens Museum cao. Solliciteer doorlopend.</p></main></body></html>';
  const result = verifyJobPage({ title: 'Dataspecialist', url, sourceUrl, method: 'JOB_URL_PATTERN', employmentText: '', identityProof: true }, page(url, detailHtml));
  assert.equal(result.decision, 'VERIFIED');
  assert.equal(result.title, 'Dataspecialist');
});

test('React or Next app roots require browser validation even when server HTML contains substantial text', () => {
  const substantial = 'Nieuwe Instituut vacaturetekst '.repeat(80);
  const html = `<html><body><div id="__next">${substantial}</div><script id="__NEXT_DATA__" type="application/json">{}</script></body></html>`;
  assert.equal(needsBrowserValidation(html), true);
  const staticHtml = `<html><body><main>${substantial}</main></body></html>`;
  assert.equal(needsBrowserValidation(staticHtml), false);
});

test('normalization uses detail-page employment evidence instead of neighbouring source-card evidence', () => {
  const source = { institution: 'Kunsthal Rotterdam', city: 'Rotterdam', travelTimeMinutes: '80' };
  const candidate = { title: 'Manager Partnerships', url: 'https://www.kunsthal.nl/jobs/manager?language=nl', sourceUrl: 'https://www.kunsthal.nl/jobs/', method: 'DETAIL_LINK', employmentText: 'Neighbouring role: 18, 24 of 36 uur', structured: null };
  const verification = { title: 'Manager Partnerships', employmentText: 'Manager Partnerships 32 - 36 uur per week. Arbeidsovereenkomst voor één jaar. Solliciteer uiterlijk 24 augustus 2026.', evidence: 'dedicated job URL, title match' };
  const normalized = normalizeVerifiedVacancy(candidate, source, verification, '2026-08-07T15:00:00.000Z');
  assert.equal(normalized.values[10], '32 - 36 uur per week');
  assert.equal(normalized.values[9], '2026-08-24');
});

test('detail-page fingerprint is stable across title corrections and query-string variants', () => {
  const source = { institution: 'Example Institution', city: 'Rotterdam', travelTimeMinutes: '80' };
  const base = { sourceUrl: 'https://example.org/vacatures', method: 'DETAIL_LINK', employmentText: '', structured: null };
  const first = normalizeVerifiedVacancy({ ...base, title: 'Wrong title', url: 'https://example.org/vacature/123?language=nl' }, source, { title: 'Correct title', employmentText: '32 uur per week', evidence: '' }, '2026-08-07T15:00:00.000Z');
  const second = normalizeVerifiedVacancy({ ...base, title: 'Another title', url: 'https://example.org/vacature/123?utm_source=test' }, source, { title: 'Renamed role', employmentText: '32 uur per week', evidence: '' }, '2026-08-07T16:00:00.000Z');
  assert.equal(first.fingerprint, second.fingerprint);
});

test('institution-qualified vacancy headings identify a source page', () => {
  const url = 'https://example.org/info/join/';
  const html = '<html><head><title>Join</title></head><body><main><h1>Volunteers</h1><h2>Example Institution vacancies</h2><a href="/2026/08/07/vacature-programme-producer/">Vacature Programme Producer (0.6 FTE)</a></main></body></html>';
  assert.ok(scoreSourcePage(page(url, html)) >= 6);
});

test('descriptive vacancy links keep their role titles and vacancy-submission links are ignored', () => {
  const url = 'https://example.org/werkenbij/';
  const html = '<html><body><main><h1>Werken bij</h1><h2>Vacatures</h2><a href="/samenwerken/meld-vacature-aan">Meld een vacature aan</a><a href="/werkenbij/lid-raad-van-toezicht">Vacature: Lid raad van toezicht</a></main></body></html>';
  const candidates = extractCandidates(page(url, html), { jobUrlPattern: '\\/werkenbij\\/' });
  assert.deepEqual(candidates.map((candidate) => candidate.title), ['Vacature: Lid raad van toezicht']);
});

test('vacancy PDF links retain their role title and use document verification', () => {
  const sourceUrl = 'https://example.org/vacatures/';
  const pdfUrl = 'https://cdn.example.org/VacatureSpoelkeukenmedewerker.pdf';
  const sourceHtml = `<html><body><main><h1>Vacatures</h1><ul><li><a href="${pdfUrl}">Vacature Spoelkeukenmedewerker</a> (uren in overleg)</li></ul></main></body></html>`;
  const [candidate] = extractCandidates(page(sourceUrl, sourceHtml), { jobUrlPattern: '' });
  assert.equal(candidate.title, 'Vacature Spoelkeukenmedewerker');
  assert.equal(candidate.method, 'VACANCY_DOCUMENT_LINK');
  const documentPage = pageFromPdfText(pdfUrl, 'SPOELKEUKENMEDEWERKER\nWij zoeken iemand voor een aantal uur per week. Salariëring conform CAO Horeca. Stuur je sollicitatie naar sollicitatie@example.org.');
  const result = verifyJobPage(candidate, documentPage);
  assert.equal(result.decision, 'VERIFIED');
  assert.equal(result.title, 'Spoelkeukenmedewerker');
  const normalized = normalizeVerifiedVacancy(candidate, { institution: 'Example', city: 'Nijmegen', travelTimeMinutes: '75' }, result, '2026-08-07T12:00:00.000Z');
  assert.equal(normalized.values[9], '');
  assert.equal(normalized.values[10], 'uren in overleg');
});

test('spaced PDF hour digits are repaired before normalization', () => {
  const pdfUrl = 'https://cdn.example.org/VacatureKok.pdf';
  const documentPage = pageFromPdfText(pdfUrl, 'ZELFSTANDIG WERKEND KOK\nMINIMAAL 2 4 UUR EN START 1 AUGUSTUS\nSalaris conform CAO. Solliciteer per e-mail.');
  const candidate = { title: 'Vacature Zelfstandig werkend kok', url: pdfUrl, sourceUrl: 'https://example.org/vacatures/', method: 'VACANCY_DOCUMENT_LINK', employmentText: '', identityProof: true, structured: null };
  const result = verifyJobPage(candidate, documentPage);
  const normalized = normalizeVerifiedVacancy(candidate, { institution: 'Example', city: 'Nijmegen', travelTimeMinutes: '75' }, result, '2026-08-07T12:00:00.000Z');
  assert.equal(normalized.values[9], '');
  assert.equal(normalized.values[10], '24 UUR');
});

test('explicit job URL patterns count as dedicated detail-page identity proof', () => {
  const sourceUrl = 'https://example.org/werkenbij/';
  const detailUrl = 'https://example.org/werkenbij/lid-raad-van-toezicht';
  const html = '<html><head><title>Vacature: Lid raad van toezicht</title></head><body><main><h1>Vacature: Lid raad van toezicht</h1><p>Bezoldiging volgens de geldende cao. Reageer uiterlijk 6 september 2026.</p></main></body></html>';
  const result = verifyJobPage({ title: 'Vacature: Lid raad van toezicht', url: detailUrl, sourceUrl, method: 'JOB_URL_PATTERN', employmentText: '', identityProof: true }, page(detailUrl, html));
  assert.equal(result.decision, 'VERIFIED');
});

test('a low-information server page is browser-validated before source resolution fails', async () => {
  const url = 'https://example.org/info/join/';
  const server = page(url, '<html><body><main><h1>Join</h1><p>Community information only.</p></main></body></html>');
  const rendered = { ...page(url, '<html><body><main><h1>Join</h1><h2>Example vacancies</h2><a href="/vacature-producer">Vacature Producer</a></main></body></html>'), method: 'PLAYWRIGHT' };
  const loader = async (urls, options = {}) => new Map(urls.map((item) => [item, options.forceBrowser ? rendered : server]));
  const resolution = await resolveVacancySource({ entryUrl: url, resolvedVacancyUrl: '', crawlDepth: 2 }, loader);
  assert.equal(resolution.method, 'ENTRY_BROWSER_VALIDATED');
});

test('configured job-pattern links prove that a low-scoring entry is a vacancy source', async () => {
  const url = 'https://example.org/info/join/';
  const entry = page(url, '<html><body><main><h1>Join</h1><a href="/2026/08/07/vacature-programme-producer/">Vacature Programme Producer</a></main></body></html>');
  const loader = async (urls) => new Map(urls.map((item) => [item, entry]));
  const resolution = await resolveVacancySource({ entryUrl: url, resolvedVacancyUrl: '', crawlDepth: 2, jobUrlPattern: '\\/\\d{4}\\/\\d{2}\\/\\d{2}\\/vacature-[^?#]+$' }, loader);
  assert.equal(resolution.method, 'ENTRY_JOB_PATTERN');
});

test('Homerun marketing pages are not treated as tenant applicant-tracking pages', () => {
  assert.equal(isKnownAtsUrl('https://www.homerun.co/explore'), false);
  assert.equal(isKnownAtsUrl('https://museum.homerun.co/o/producer'), true);
});

test('source profiles recognise the repaired institutions site-specific role paths', () => {
  const cases = [
    ['Gielissen', 'https://www.gielissen.com/nl/werken-bij/experience-designer/'],
    ['eXpo eXpert', 'https://expoexpert.nl/vacatures/projectmanager'],
    ['Maritiem Museum Rotterdam', 'https://werkenbij.maritiemmuseum.nl/o/planner-coordinator'],
    ['Next Nature', 'https://jobs.nextnature.net/meewerk-stage-content-creator'],
    ['Museum Boijmans Van Beuningen | Depot', 'https://vacature.boijmans.nl/technisch-gebouwbeheerder-2'],
    ['Dutch Design Foundation', 'https://www.dutchdesignfoundation.com/updates/vacature-lid-raad-van-toezicht-financieel-governance/'],
    ['V2_ Lab for the Unstable Media', 'https://v2.nl/blog/vacancy-public-events-host/'],
  ];
  for (const [institution, url] of cases) assert.equal(candidateUrlAllowed(applySourceProfile({ institution }), url), true, institution);
});

test('eXpo eXpert ignores misleading structured jobs and uses visible role headings', () => {
  const source = applySourceProfile({ institution: 'eXpo eXpert', jobUrlPattern: '' });
  assert.equal(sourceProfile(source).forceBrowserDetails, true);
  const url = 'https://expoexpert.nl/over-ons/werken-bij-expo-expert';
  const html = '<html><body><main><h1>Werken bij</h1><script type="application/ld+json">{"@type":"JobPosting","title":"Not Found","url":"https://expoexpert.nl/vacatures/sales-manager","employmentType":"FULL_TIME"}</script><a class="vacancy-card" href="/vacatures/projectmanager"><h3>Projectmanager</h3><p>Fulltime, 38 uur. Lees meer</p></a></main></body></html>';
  const candidates = extractCandidates(page(url, html), source);
  assert.deepEqual(candidates.map((candidate) => candidate.title), ['Projectmanager']);
  const detail = page('https://expoexpert.nl/vacatures/projectmanager', '<html><head><title>Vacature - Projectmanager</title></head><body><main></main><section><h1>Projectmanager</h1><p>Fulltime functie van 38 uur. Arbeidsvoorwaarden volgens CAO Tentoonstellingsbouw.</p><p>Solliciteer nu.</p></section></body></html>');
  assert.equal(verifyJobPage(candidates[0], detail).decision, 'VERIFIED');
});

test('eXpo eXpert can use visible source-card hours when the rendered detail body is incomplete', () => {
  const source = applySourceProfile({ institution: 'eXpo eXpert', jobUrlPattern: '' });
  const sourceUrl = 'https://expoexpert.nl/over-ons/werken-bij-expo-expert';
  const candidates = extractCandidates(page(sourceUrl, '<html><body><main><h1>Onze vacatures</h1><article class="vacancy-card"><a href="/vacatures/projectmanager"><h3>Projectmanager</h3><p>Fulltime functie van 38 uur. Lees meer</p></a></article></main></body></html>'), source);
  const detail = page(candidates[0].url, '<html><head><title>Vacature - Projectmanager</title></head><body><main><h1>Projectmanager</h1></main></body></html>');
  assert.equal(candidates[0].allowSourceEmploymentFallback, true);
  assert.equal(verifyJobPage(candidates[0], detail).decision, 'VERIFIED');
});

test('Homerun root-slug profiles keep job cards and discard unsupported navigation links', () => {
  const cases = [
    {
      institution: 'Museum Boijmans Van Beuningen | Depot',
      sourceUrl: 'https://vacature.boijmans.nl/',
      html: '<html><body><a href="/about-us">Over ons</a><article class="job-card"><a href="/technisch-gebouwbeheerder-2"><h3>Technisch gebouwbeheerder</h3><p>Fulltime, 36 uur</p></a></article></body></html>',
      expected: 'Technisch gebouwbeheerder',
    },
    {
      institution: 'Next Nature',
      sourceUrl: 'https://jobs.nextnature.net/',
      html: '<html><body><a href="/about-us">About us</a><article class="job-card"><a href="/museum-medewerker"><h3>Museum medewerker</h3><p>Fulltime functie van 38 uur in Eindhoven</p></a></article></body></html>',
      expected: 'Museum medewerker',
    },
  ];
  for (const item of cases) {
    const source = applySourceProfile({ institution: item.institution, jobUrlPattern: '' });
    assert.deepEqual(extractCandidates(page(item.sourceUrl, item.html), source).map((candidate) => candidate.title), [item.expected]);
  }
});

test('Gielissen role cards override source-level city and travel estimates', () => {
  const source = { institution: 'Gielissen', city: 'Eindhoven', travelTimeMinutes: 30 };
  assert.deepEqual(vacancyLocation({ employmentText: 'Senior projectmanager interieurbouw Helmond Interiors 40 uur HBO' }, source), { city: 'Helmond', travelTimeMinutes: 30 });
  assert.deepEqual(vacancyLocation({ employmentText: 'Werkvoorbereider interieurbouw Alblasserdam Interiors 32 - 40 uur MBO' }, source), { city: 'Alblasserdam', travelTimeMinutes: 105 });
  assert.deepEqual(vacancyLocation({ employmentText: 'Sitemanager Turnkey Amsterdam Turnkey 40 uur MBO' }, source), { city: 'Amsterdam', travelTimeMinutes: 100 });
  assert.deepEqual(vacancyLocation({ employmentText: 'Experience designer Eindhoven Exhibitions & Events 40 uur HBO' }, source), { city: 'Eindhoven', travelTimeMinutes: 30 });
});

test('open applications and internship URLs are rejected before ambiguous page verification', () => {
  const sourceUrl = 'https://werkenbij.maritiemmuseum.nl/';
  const duplicateLinks = '<html><body><main><h2>HR Business Partner</h2><a href="/o/hr-business-partner">HR Business Partner</a><a href="/o/hr-business-partner">Bekijk vacature</a></main></body></html>';
  const source = applySourceProfile({ institution: 'Maritiem Museum Rotterdam' });
  assert.equal(extractCandidates(page(sourceUrl, duplicateLinks), source).length, 1);
  for (const url of ['https://werkenbij.maritiemmuseum.nl/o/open-sollicitatie-maritiem-museum', 'https://werkenbij.maritiemmuseum.nl/o/stage-bij-maritiem-museum-rotterdam']) {
    const result = verifyJobPage({ title: 'Maritiem Museum Rotterdam', url, sourceUrl, method: 'JOB_URL_PATTERN', identityProof: true }, page(url, '<html><head><title>Maritiem Museum Rotterdam</title></head><body><main><h1>Maritiem Museum Rotterdam</h1></main></body></html>'));
    assert.equal(result.decision, 'REJECTED', url);
  }
});

test('V2_ source profile resolves the client-rendered working-at page directly', async () => {
  const source = { institution: 'V2_ Lab for the Unstable Media', entryUrl: 'https://v2.nl/', resolvedVacancyUrl: '', crawlDepth: 2 };
  const profileUrl = 'https://v2.nl/topics/working-at-v2_/';
  const rendered = { ...page(profileUrl, '<html><body><main><h1>Working at V2_</h1><a href="/blog/vacancy-public-events-host/">Vacancy: Public Events Host</a></main></body></html>'), method: 'PLAYWRIGHT' };
  const loader = async (urls, options = {}) => new Map(urls.map((url) => [url, options.forceBrowser ? rendered : page(url, '<html><body>shell</body></html>')]));
  const resolution = await resolveVacancySource(source, loader);
  assert.equal(resolution.method, 'SOURCE_PROFILE');
  assert.equal(resolution.resolvedUrl, profileUrl);
});

test('TextielLab current-vacancy wording is an explicit zero-vacancy state', () => {
  const text = 'Actuele vacatures. Staan er geen vacatures open of staat die van jou er niet tussen? Stuur dan een open sollicitatie in.';
  assert.equal(explicitlyZeroVacancies({ text }), true);
});
