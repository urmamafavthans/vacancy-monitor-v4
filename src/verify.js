import * as cheerio from 'cheerio';
import { isKnownAtsUrl } from './discovery.js';
import { expiredClosingDate } from './normalize.js';
import { hasEmploymentEvidence, isExcludedCandidateReference, isExcludedTitle, isExplicitlyExcludedEmployment, isGenericNavigationTitle, isMissingPageTitle, isVolunteerOnlyTitle, normalizeTitle, verifyCandidate } from './rules.js';
export { hasEmploymentEvidence, isExplicitlyExcludedEmployment, isGenericNavigationTitle, normalizeTitle, verifyCandidate };

const APPLY_TEXT = /\b(?:apply|solliciteer|solliciteren|reageer|application|aanmelden)\b/i;
const DETAIL_PATH = /(?:\/vacature-[^/?#]+|\/(?:vacatures?|vacancies|vacancy|jobs?|careers?)\/[^/?#]{2,}|\/jobs?\/\d+)/i;
const JOB_PREFIX = /^(?:vacature|vacancy|job)\s*[:\-–—]?\s*/i;
function cleanText(value) { return String(value ?? '').replace(/\s+/g, ' ').trim(); }
function sameUrl(a, b) { try { const x = new URL(a); const y = new URL(b); x.hash = ''; y.hash = ''; return x.toString().replace(/\/$/, '') === y.toString().replace(/\/$/, ''); } catch { return a === b; } }
function pageHasJobPosting(html) { return /["']@type["']\s*:\s*["']JobPosting["']/i.test(html || ''); }
function normalizedWords(value) { return new Set(cleanText(value).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3)); }
function titleMatches(candidateTitle, pageTitle) {
  const a = normalizedWords(candidateTitle); const b = normalizedWords(pageTitle); if (!a.size || !b.size) return false;
  let overlap = 0; for (const word of a) if (b.has(word)) overlap += 1; return overlap >= Math.min(2, a.size);
}
function hasDedicatedApplication($) {
  let found = false;
  $('a[href], button, form[action]').each((_, node) => { const text = cleanText($(node).text()); const href = String($(node).attr('href') || $(node).attr('action') || ''); if (APPLY_TEXT.test(`${text} ${href}`)) found = true; });
  return found;
}
function isDedicatedDetailUrl(url, sourceUrl) {
  try { const u = new URL(url); const source = new URL(sourceUrl); if (sameUrl(u.toString(), source.toString())) return false; if (DETAIL_PATH.test(u.pathname)) return true; return isKnownAtsUrl(url) && (u.hostname !== source.hostname || u.pathname !== source.pathname); } catch { return false; }
}
function visibleNodeText($, node) {
  if (!node?.length) return '';
  const clone = node.clone(); clone.find('style,script,noscript,svg').remove();
  return cleanText(clone.text());
}
function comparableTitle(value) {
  return cleanText(value).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ');
}
function collapseRepeatedVacancyTitle(value) {
  const withoutPrefix = cleanText(value).replace(JOB_PREFIX, '');
  const parts = withoutPrefix.split(/\s*vacature\s*/i).map(cleanText).filter(Boolean);
  if (parts.length >= 2 && parts.every((part) => comparableTitle(part) === comparableTitle(parts[0]))) return parts[0];
  return withoutPrefix;
}
function cleanDetailTitle(value) {
  const collapsed = collapseRepeatedVacancyTitle(value);
  return normalizeTitle(cleanText(collapsed).replace(/\s*\(\s*\d[^)]*(?:uur|hours?)[^)]*\)\s*$/i, ''));
}
function cleanHeadings($) {
  const values = [];
  $('h1,h2,h3,h4').each((_, node) => {
    const text = visibleNodeText($, $(node));
    if (text && !values.includes(text)) values.push(text);
  });
  return values;
}
function cleanDocumentTitle($) {
  const title = visibleNodeText($, $('title').first());
  return cleanText(title);
}
function resolvedTitle(candidate, headings, documentTitle, finalUrl) {
  const original = cleanDetailTitle(candidate.title);
  const detailPage = !sameUrl(finalUrl, candidate.sourceUrl);
  if (!detailPage) return original;

  const prefixed = headings.find((heading) => JOB_PREFIX.test(heading));
  if (prefixed) {
    const title = cleanDetailTitle(prefixed);
    if (title && !isGenericNavigationTitle(title)) return title;
  }

  for (const heading of headings) {
    const title = cleanDetailTitle(heading);
    if (title && original && comparableTitle(title) === comparableTitle(original)) return title;
  }

  if (original && !isGenericNavigationTitle(original)) {
    const pageText = [...headings, documentTitle].join(' ');
    if (titleMatches(original, pageText)) return original;
  }

  const documentFirst = cleanDetailTitle(String(documentTitle || '').split(/\s+[|–—-]\s+/)[0]);
  if (documentFirst && !isGenericNavigationTitle(documentFirst)) return documentFirst;

  for (const heading of headings) {
    const title = cleanDetailTitle(heading);
    if (title && !isGenericNavigationTitle(title)) return title;
  }
  return original;
}
function focusedJobText($) {
  $('style,script,noscript,svg,nav,footer,header').remove();
  const roots = [$('main').first(), $('article').first(), $('body')];
  const texts = roots.filter((root) => root.length).map((root) => cleanText(root.text()));
  return (texts.find((text) => text.length >= 80) || texts.sort((a, b) => b.length - a.length)[0] || '').slice(0, 50000);
}
export function verifyJobPage(candidate, page, scanTime) {
  const originalTitle = cleanDetailTitle(candidate.title);
  if (!originalTitle) return { decision: 'REJECTED', reason: 'missing title', evidence: '', employmentText: '', title: '' };
  if (isExcludedCandidateReference(originalTitle, candidate.url)) return { decision: 'REJECTED', reason: 'excluded employment type', evidence: candidate.url || originalTitle, employmentText: candidate.employmentText || '', title: originalTitle };
  if (isVolunteerOnlyTitle(originalTitle)) return { decision: 'REJECTED', reason: 'volunteer-only title', evidence: originalTitle, employmentText: candidate.employmentText || '', title: originalTitle };
  if (!page || page.error || !page.html) return { decision: 'ERROR', reason: 'job page could not be loaded', evidence: page?.error || '', employmentText: '', title: originalTitle };
  const $ = cheerio.load(page.html);
  const headings = cleanHeadings($); const documentTitle = cleanDocumentTitle($);
  if (isMissingPageTitle(documentTitle) || headings.some(isMissingPageTitle)) return { decision: 'REJECTED', reason: 'job page not found', evidence: documentTitle || headings.join(' | '), employmentText: '', title: originalTitle };
  const finalUrl = page.finalUrl || candidate.url;
  const title = resolvedTitle(candidate, headings, documentTitle, finalUrl);
  if (!title) return { decision: 'REJECTED', reason: 'missing title', evidence: '', employmentText: '', title: '' };
  if (isGenericNavigationTitle(title)) return { decision: 'REJECTED', reason: 'generic navigation title', evidence: title, employmentText: '', title };
  if (isVolunteerOnlyTitle(title)) return { decision: 'REJECTED', reason: 'volunteer-only title', evidence: title, employmentText: '', title };
  if (isExcludedTitle(title)) return { decision: 'REJECTED', reason: 'excluded employment type', evidence: title, employmentText: candidate.employmentText || '', title };

  const mainText = focusedJobText($);
  const detailPage = !sameUrl(finalUrl, candidate.sourceUrl);
  const relevant = detailPage
    ? cleanText(candidate.allowSourceEmploymentFallback ? `${candidate.employmentText || ''} ${mainText}` : mainText)
    : cleanText(candidate.inlineSectionText || candidate.employmentText || mainText);
  const employmentText = candidate.method === 'VACANCY_DOCUMENT_LINK' ? cleanText(`${candidate.employmentText || ''} ${relevant}`) : relevant;
  if (isExplicitlyExcludedEmployment(employmentText)) return { decision: 'REJECTED', reason: 'excluded employment type', evidence: employmentText.slice(0, 500), employmentText, title };
  const expired = expiredClosingDate(`${candidate.structured?.validThrough || ''} ${employmentText}`, scanTime);
  if (expired) return { decision: 'REJECTED', reason: 'closing date has passed', evidence: expired, employmentText, title };

  const identitySignals = [];
  const headingText = headings.join(' ');
  if (pageHasJobPosting(page.html)) identitySignals.push('JobPosting');
  if (isDedicatedDetailUrl(finalUrl, candidate.sourceUrl) || (candidate.method === 'JOB_URL_PATTERN' && !sameUrl(finalUrl, candidate.sourceUrl))) identitySignals.push('dedicated job URL');
  if (candidate.method === 'INLINE_SECTION' && candidate.identityProof) identitySignals.push('isolated inline vacancy section');
  if (hasDedicatedApplication($)) identitySignals.push('application CTA/form');
  if (titleMatches(title, headingText) || titleMatches(title, documentTitle)) identitySignals.push('title match');
  if (isKnownAtsUrl(finalUrl) && titleMatches(title, `${headingText} ${documentTitle}`)) identitySignals.push('ATS job page');
  if (candidate.method === 'VACANCY_DOCUMENT_LINK' && /application\/pdf/i.test(page.contentType || '') && titleMatches(title, `${documentTitle} ${mainText.slice(0, 1000)}`)) identitySignals.push('vacancy document title match');
  const gateA = identitySignals.includes('JobPosting') || identitySignals.includes('ATS job page') || identitySignals.includes('vacancy document title match') || (identitySignals.includes('dedicated job URL') && identitySignals.includes('title match')) || (identitySignals.includes('application CTA/form') && identitySignals.includes('title match')) || identitySignals.includes('isolated inline vacancy section');
  if (!gateA) return { decision: 'REJECTED', reason: 'missing independent vacancy identity proof', evidence: identitySignals.join(', ') || 'no identity signals', employmentText, title };
  if (!hasEmploymentEvidence(employmentText)) return { decision: 'AMBIGUOUS', reason: 'vacancy identity present but employment evidence missing', evidence: identitySignals.join(', '), employmentText, title };
  return { decision: 'VERIFIED', reason: 'identity and employment evidence present', evidence: identitySignals.join(', '), employmentText, title };
}
