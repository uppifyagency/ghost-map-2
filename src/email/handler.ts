// The `site-email` job: one business website, one Step. Every request goes
// through ctx.gate.site with a deadline inside the business budget; nothing here
// touches the network, a tab or storage.
import type { KindHandler, Outcome, PlacePatch, Refusal, SitePage, Step, StepContext, Job, EmailStatus } from '../contract';
import { contactsFor } from './contacts';
import { classifyPage } from './challenge';
import { isOwnDomainAddress, rankEmails } from './emailRules';
import { addPage, NO_FACTS, readPage, type SiteFacts } from './extract';
import { selectPages } from './pages';
import { robotsSitemaps } from './robots';
import { parseSitemap, pickChildSitemaps } from './sitemap';
import { hostWithoutWww, parseSiteUrl, type SiteUrl } from './url';

/** One business may use the network for this long, robots.txt and sitemap included, not counting the wait for its pace. */
export const BUSINESS_BUDGET_MS = 45_000;
/** One request may take this long, inside the business budget. */
export const REQUEST_CAP_MS = 8_000;
/** Pages per business, the home included. */
export const MAX_PAGES = 5;
/** Sitemap requests per business: the sitemap and up to two children of an index. */
export const MAX_SITEMAP_REQUESTS = 3;
export const MAX_EMAILS = 10;
const DEFAULT_RETRY_MS = 60_000;
/** Identical bodies in a row (a single-page app answering every path with its shell) end the visit. */
const MAX_DUPLICATES = 2;

/** Why a visit could not read what it wanted, and what the job should do about it. */
type Trouble = {
  readonly outcome: Outcome;
  readonly kind: 'transient' | 'blocked' | 'gone' | 'broken';
  readonly retryAfterMs: number | null;
};

type Answer =
  | { readonly tag: 'page'; readonly page: SitePage }
  | { readonly tag: 'trouble'; readonly trouble: Trouble }
  | { readonly tag: 'aborted' }
  | { readonly tag: 'out-of-time' };

function troubleOfRefusal(r: Refusal): Trouble {
  switch (r.outcome) {
    case 'breaker_open':
    case 'rate_limited':
      return { outcome: r.outcome, kind: 'transient', retryAfterMs: r.retryAfterMs };
    case 'captcha':
    case 'consent':
      return { outcome: r.outcome, kind: 'blocked', retryAfterMs: null };
    case 'not_found':
      return { outcome: 'not_found', kind: 'gone', retryAfterMs: null };
    case 'forbidden':
      return { outcome: 'forbidden', kind: 'blocked', retryAfterMs: null };
    case 'network':
    case 'deadline':
    case 'html':
    case 'parse_error':
      return { outcome: r.outcome, kind: 'broken', retryAfterMs: null };
  }
}

function troubleOfPage(page: SitePage): Trouble | null {
  const verdict = classifyPage(page);
  switch (verdict) {
    case 'page':
      return null;
    case 'challenge':
      return { outcome: 'captcha', kind: 'blocked', retryAfterMs: null };
    case 'not_found':
      return { outcome: 'not_found', kind: 'gone', retryAfterMs: null };
    case 'rate_limited':
      return { outcome: 'rate_limited', kind: 'transient', retryAfterMs: null };
    case 'server_error':
      return { outcome: 'network', kind: 'broken', retryAfterMs: null };
    case 'refused':
      if (page.status === 401 || page.status === 403) return { outcome: 'forbidden', kind: 'blocked', retryAfterMs: null };
      return { outcome: 'html', kind: 'broken', retryAfterMs: null };
  }
}

/**
 * When the business budget ends. Time the gate holds requests back for the host's pace is ours,
 * not the site's, so it moves the end. Waits that overlap (home and sitemap) count once.
 */
function budget(ctx: StepContext) {
  let end = ctx.now() + BUSINESS_BUDGET_MS;
  let heldUntil = 0;
  return {
    end: (): number => end,
    hold: (waitMs: number): void => {
      const now = ctx.now();
      end += Math.max(0, now + waitMs - Math.max(now, heldUntil));
      heldUntil = Math.max(heldUntil, now + waitMs);
    },
  };
}

type Budget = ReturnType<typeof budget>;

/** The one door to the gate: no request once the signal aborted or the business budget is spent. */
function requester(ctx: StepContext, budget: Budget) {
  return async (url: string, signal: AbortSignal): Promise<Answer> => {
    if (signal.aborted) return { tag: 'aborted' };
    const now = ctx.now();
    if (now >= budget.end()) return { tag: 'out-of-time' };
    const res = await ctx.gate.site({ url, signal, deadlineAt: Math.min(budget.end(), now + REQUEST_CAP_MS), onPace: budget.hold });
    if (ctx.signal.aborted) return { tag: 'aborted' };
    if (!res.ok) return { tag: 'trouble', trouble: troubleOfRefusal(res) };
    const trouble = troubleOfPage(res.value);
    return trouble === null ? { tag: 'page', page: res.value } : { tag: 'trouble', trouble };
  };
}

type Request = ReturnType<typeof requester>;

const sameSite = (url: string, site: SiteUrl): boolean => {
  try {
    const u = new URL(url);
    return (u.protocol === 'https:' || u.protocol === 'http:') && hostWithoutWww(u.hostname) === site.domain;
  } catch {
    return false;
  }
};

/** Pages listed by the sitemap. Best effort: any failure means no sitemap. */
async function discoverSitemap(site: SiteUrl, declared: readonly string[], request: Request, signal: AbortSignal): Promise<string[]> {
  const first = declared.find((u) => sameSite(u, site)) ?? `${site.origin}/sitemap.xml`;

  const root = await request(first, signal);
  if (root.tag !== 'page') return [];
  const parsed = parseSitemap(root.page.body);
  if (parsed.kind === 'urlset') return [...parsed.pages];

  const children = pickChildSitemaps(
    parsed.sitemaps.filter((u) => sameSite(u, site)),
    MAX_SITEMAP_REQUESTS - 1,
  );
  const pages: string[] = [];
  for (const child of children) {
    const answer = await request(child, signal);
    if (answer.tag === 'aborted' || answer.tag === 'out-of-time') break;
    if (answer.tag !== 'page') continue;
    const sub = parseSitemap(answer.page.body);
    if (sub.kind === 'urlset') pages.push(...sub.pages);
  }
  return pages;
}

/**
 * The saved page, or the root of the domain when the saved page is gone: Maps often keeps a
 * page the site has since removed. The root is asked once, and only when it is another page.
 */
async function readHome(site: SiteUrl, request: Request, signal: AbortSignal): Promise<Answer> {
  const saved = await request(site.home, signal);
  const root = `${site.origin}/`;
  if (saved.tag !== 'trouble' || saved.trouble.kind !== 'gone' || site.home === root) return saved;
  return request(root, signal);
}

/**
 * Addresses already read are worth a Step when the step deadline cut the visit short
 * (the engine aborts with a TimeoutError). Stop and Pause abort otherwise and save nothing.
 */
const keepsFacts = (signal: AbortSignal, facts: SiteFacts): boolean =>
  facts.emails.length > 0 && signal.reason instanceof DOMException && signal.reason.name === 'TimeoutError';

type End = { readonly tag: 'complete' } | { readonly tag: 'cut'; readonly trouble: Trouble };

const ABORTED: Step = {
  outcome: 'deadline',
  places: [],
  reviews: [],
  spawn: [],
  events: [],
  next: { tag: 'retry', afterMs: 0 },
};

function finish(job: Job<'site-email'>, title: string, subject: string, site: SiteUrl | null, facts: SiteFacts, end: End): Step {
  const ranked = rankEmails(facts.emails, site?.domain ?? '');
  const emails = ranked.emails.slice(0, MAX_EMAILS);
  const social = Object.values(facts.social).some((v) => v !== null) ? facts.social : null;
  const patch = (emailStatus: EmailStatus): PlacePatch => ({
    key: job.input.placeKey,
    source: job.input.placeKey.startsWith('import:') ? 'import' : 'maps',
    emails: emails.length > 0 ? emails : null,
    emailContacts: contactsFor(emails, ranked.pec, facts.sources),
    pec: ranked.pec.length > 0 ? ranked.pec : null,
    social,
    partitaIva: facts.partitaIva,
    codiceFiscale: facts.codiceFiscale,
    emailStatus,
  });
  const base = { reviews: [], spawn: [] } as const;

  if (emails.length > 0 || ranked.pec.length > 0) {
    return {
      ...base,
      outcome: 'ok',
      places: [patch('found')],
      events: [{ type: 'email-found', title, count: emails.length + ranked.pec.length }],
      next: { tag: 'done' },
    };
  }
  if (end.tag === 'complete') {
    return { ...base, outcome: 'empty', places: [patch('no_email')], events: [], next: { tag: 'done' } };
  }
  const { trouble } = end;
  if (trouble.kind === 'transient') {
    return {
      ...base,
      outcome: trouble.outcome,
      places: [],
      events: [],
      next: { tag: 'retry', afterMs: trouble.retryAfterMs ?? DEFAULT_RETRY_MS },
    };
  }
  return {
    ...base,
    outcome: trouble.outcome,
    places: [patch(trouble.kind === 'blocked' ? 'blocked' : 'error')],
    events: [{ type: 'job-failed', jobKind: 'site-email', subject, outcome: trouble.outcome }],
    next: { tag: 'fail', retryable: trouble.kind !== 'gone' && trouble.outcome !== 'forbidden' },
  };
}

async function visit(job: Job<'site-email'>, ctx: StepContext): Promise<Step> {
  const time = budget(ctx);
  const website = job.input.website;
  const title = (await ctx.place(job.input.placeKey))?.title ?? website;
  const site = parseSiteUrl(website);
  if (typeof site === 'string') {
    const trouble: Trouble = { outcome: 'parse_error', kind: 'gone', retryAfterMs: null };
    return finish(job, title, website, null, NO_FACTS, { tag: 'cut', trouble });
  }
  const done = (facts: SiteFacts, end: End): Step => finish(job, title, site.domain, site, facts, end);
  const request = requester(ctx, time);
  const outOfTime: End = { tag: 'cut', trouble: { outcome: 'deadline', kind: 'broken', retryAfterMs: null } };

  // robots.txt first, read only for its Sitemap lines: a missing or unreachable one declares none.
  const robots = await request(`${site.origin}/robots.txt`, ctx.signal);
  if (robots.tag === 'aborted') return ABORTED;
  if (robots.tag === 'out-of-time') return done(NO_FACTS, outOfTime);
  const declared = robots.tag === 'page' ? robotsSitemaps(robots.page.body) : [];

  // Home and sitemap in parallel. The sitemap is cancelled if the home is enough.
  const sitemapStop = new AbortController();
  const sitemapPromise = discoverSitemap(site, declared, request, AbortSignal.any([ctx.signal, sitemapStop.signal]));
  const settle = async (): Promise<string[]> => {
    sitemapStop.abort();
    return sitemapPromise;
  };

  const homeAnswer = await readHome(site, request, ctx.signal);
  if (homeAnswer.tag !== 'page') {
    await settle();
    if (homeAnswer.tag === 'aborted') return ABORTED;
    return done(NO_FACTS, homeAnswer.tag === 'out-of-time' ? outOfTime : { tag: 'cut', trouble: homeAnswer.trouble });
  }
  const home = readPage(homeAnswer.page.body, homeAnswer.page.finalUrl);
  let facts = addPage(NO_FACTS, home);
  const enough = (f: SiteFacts): boolean => f.emails.some((e) => isOwnDomainAddress(e, site.domain));
  if (enough(facts)) {
    await settle();
    return done(facts, { tag: 'complete' });
  }

  const sitemapPages = await sitemapPromise;
  if (ctx.signal.aborted) return keepsFacts(ctx.signal, facts) ? done(facts, outOfTime) : ABORTED;
  const pages = selectPages({
    domain: site.domain,
    base: homeAnswer.page.finalUrl,
    visited: [site.home, homeAnswer.page.url, homeAnswer.page.finalUrl],
    links: home.links,
    lang: home.lang,
    sitemapPages,
    max: MAX_PAGES - 1,
  });

  const bodies = new Set([homeAnswer.page.body]);
  let duplicates = 0;
  let end: End = { tag: 'complete' };
  for (const url of pages) {
    if (enough(facts)) break;
    const answer = await request(url, ctx.signal);
    if (answer.tag === 'aborted') return keepsFacts(ctx.signal, facts) ? done(facts, outOfTime) : ABORTED;
    if (answer.tag === 'out-of-time') {
      end = outOfTime;
      break;
    }
    if (answer.tag === 'trouble') {
      // A page cut by the business budget means the visit ran out of time, even if it was the last one.
      if (ctx.now() >= time.end()) {
        end = outOfTime;
        break;
      }
      // Guessed paths often return 404. Remember a real read failure while trying the rest.
      if (answer.trouble.kind === 'broken') end = { tag: 'cut', trouble: answer.trouble };
      if (answer.trouble.kind === 'transient' || answer.trouble.kind === 'blocked') {
        end = { tag: 'cut', trouble: answer.trouble };
        break;
      }
      continue;
    }
    if (bodies.has(answer.page.body)) {
      if (++duplicates >= MAX_DUPLICATES) break;
      continue;
    }
    bodies.add(answer.page.body);
    duplicates = 0;
    facts = addPage(facts, readPage(answer.page.body, answer.page.finalUrl));
  }
  return done(facts, end);
}

export const siteEmailHandler: KindHandler<'site-email'> = {
  kind: 'site-email',
  run: visit,
};
