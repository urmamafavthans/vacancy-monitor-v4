export const FIRST_REPAIR_INSTITUTIONS = Object.freeze([
  'Gielissen',
  'eXpo eXpert',
  'Maritiem Museum Rotterdam',
  'Next Nature',
  'Museum Boijmans Van Beuningen | Depot',
  'Dutch Design Foundation',
  'V2_ Lab for the Unstable Media',
  'TextielMuseum | TextielLab',
]);

const PROFILES = new Map([
  ['Gielissen', {
    fixedVacancyUrl: 'https://www.gielissen.com/nl/werken-bij/',
    forceBrowserSource: true,
    jobUrlPattern: '^/nl/werken-bij/[^/]+/?$',
    preferEmbeddedHeading: true,
    requireEntryOrigin: true,
  }],
  ['eXpo eXpert', {
    jobUrlPattern: '^/vacatures/[^/]+/?$',
    forceBrowserDetails: true,
    ignoreStructuredJobs: true,
    preferEmbeddedHeading: true,
  }],
  ['Maritiem Museum Rotterdam', {
    jobUrlPattern: '^/o/[^/]+/?$',
  }],
  ['Next Nature', {
    jobUrlPattern: '^/o/[^/]+/?$',
    requireEntryOrigin: true,
  }],
  ['Museum Boijmans Van Beuningen | Depot', {
    jobUrlPattern: '^/o/[^/]+/?$',
    requireEntryOrigin: true,
  }],
  ['Dutch Design Foundation', {
    jobUrlPattern: '^/updates/vacature-[^/?#]+/?$',
  }],
  ['V2_ Lab for the Unstable Media', {
    fixedVacancyUrl: 'https://v2.nl/topics/working-at-v2_/',
    forceBrowserSource: true,
    jobUrlPattern: '^/blog/vacancy-[^/]+/?$',
    requireEntryOrigin: true,
  }],
  ['TextielMuseum | TextielLab', {
    requireEntryOrigin: true,
  }],
]);

export function sourceProfile(source) {
  return PROFILES.get(String(source?.institution || '')) || null;
}

export function applySourceProfile(source) {
  const profile = sourceProfile(source);
  if (!profile) return source;
  return {
    ...source,
    jobUrlPattern: profile.jobUrlPattern || source.jobUrlPattern,
  };
}

export function sourceUrlAllowed(source, url) {
  const profile = sourceProfile(source);
  if (!profile?.requireEntryOrigin) return true;
  try { return new URL(url).origin === new URL(source.entryUrl).origin; } catch { return false; }
}

export function candidateUrlAllowed(source, url) {
  const profile = sourceProfile(source);
  if (!profile?.jobUrlPattern) return true;
  try { return new RegExp(profile.jobUrlPattern, 'i').test(new URL(url).pathname); } catch { return false; }
}

export function isHomerunMarketingUrl(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return /^(?:www\.|app\.|help\.)?homerun\.co$/.test(host);
  } catch { return false; }
}
