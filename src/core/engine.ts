// One loop for every kind of job: lease, run the handler, commit the Step.
// Worker memory here is a cache. Correctness lives in the ledger's checks.
import {
  BLOCKED_OUTCOMES,
  DEFAULT_SETTINGS,
  type Epoch,
  type Gate,
  type HandlerTable,
  type JobId,
  type JobKind,
  type KindHandler,
  type Life,
  type Outcome,
  type RunId,
  type Settings,
  type Step,
  type StepContext,
} from '../contract';
import { jobHost, type CommitPolicy, type Decision, type JobRow, type Ledger } from './ledger';

export type Clock = { now(): number };
/** Calls `fn` after `ms`. Returns a cancel function. Injected so tests control time. */
export type Scheduler = { later(ms: number, fn: () => void): () => void };

// ---- Policy -----------------------------------------------------------------

type Pool = 'maps' | 'site' | 'restore';
const POOL: Readonly<Record<JobKind, Pool>> = { cell: 'maps', place: 'maps', reviews: 'maps', 'site-email': 'site', 'restore-batch': 'restore' };
const POOL_SIZE: Readonly<Record<Pool, (s: Settings) => number>> = {
  maps: (s) => s.maps.concurrency,
  site: (s) => s.email.concurrency,
  restore: () => 1,
};

/** How long one step of a job may take before the engine gives up on it. */
export const STEP_DEADLINE_MS: Readonly<Record<JobKind, number>> = {
  cell: 120_000,
  place: 60_000,
  reviews: 120_000,
  'site-email': 45_000,
  'restore-batch': 60_000,
};
const LEASE_GRACE_MS = 15_000;
/**
 * After its step deadline a handler is told through the abort and may still answer for this long.
 * Only the email handler uses it: what it read before the deadline is a finished visit, not a lost one.
 */
const ANSWER_GRACE_MS: Readonly<Partial<Record<JobKind, number>>> = { 'site-email': 2_000 };

type Rule =
  | { readonly tag: 'follow' } // a real answer: do what the handler says
  | { readonly tag: 'retry'; readonly maxAttempts: number } // transient: back off and try again
  | { readonly tag: 'wait' } // the gate held the request back: try again when it says, without spending an attempt
  | { readonly tag: 'fail' } // retrying will not help
  | { readonly tag: 'pause' }; // a wall: stop hammering, let the user look

const FOLLOW: Rule = { tag: 'follow' };

/** The whole outcome policy, one row per outcome. */
export const POLICY: Readonly<Record<Outcome, Rule>> = {
  ok: { tag: 'follow' },
  empty: { tag: 'follow' },
  saturated: { tag: 'follow' },
  rate_limited: { tag: 'retry', maxAttempts: 6 },
  network: { tag: 'retry', maxAttempts: 3 },
  deadline: { tag: 'retry', maxAttempts: 3 },
  html: { tag: 'retry', maxAttempts: 3 },
  breaker_open: { tag: 'wait' },
  parse_error: { tag: 'fail' },
  not_found: { tag: 'fail' },
  forbidden: { tag: 'fail' },
  consent: { tag: 'pause' },
  captcha: { tag: 'pause' },
};

/** A run whose first STALL_WINDOW finished steps were all blocked is paused. */
export const STALL_WINDOW = 5;
const BACKOFF_BASE_MS = 1_000;
const BACKOFF_CAP_MS = 5 * 60_000;
const BLOCKED: ReadonlySet<Outcome> = new Set<Outcome>(BLOCKED_OUTCOMES);

export function backoffMs(attempt: number, random: () => number): number {
  const ceiling = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, attempt - 1));
  return Math.round(ceiling / 2 + (random() * ceiling) / 2);
}

function follow(step: Step, attempt: number, now: number): Decision {
  switch (step.next.tag) {
    case 'done':
      return { tag: 'done' };
    case 'continue':
      return { tag: 'continue', cursor: step.next.cursor };
    case 'retry':
      return { tag: 'retry', attempt, notBefore: now + step.next.afterMs };
    case 'fail':
      return { tag: 'fail', retryable: step.next.retryable, attempt };
  }
}

/**
 * A wall (consent, captcha) on Maps blocks every job of the run, so the run pauses.
 * A wall on a business site concerns that site only: its job follows the handler.
 */
const wallsPauseRun = (job: JobRow): boolean => POOL[job.input.kind] === 'maps';

/**
 * On Maps an open circuit is Google's pace, and waiting for it costs nothing. A business host
 * whose circuit keeps opening is most likely dead, so there each wait spends an attempt.
 */
const SITE_HELD: Rule = { tag: 'retry', maxAttempts: 3 };

function ruleFor(job: JobRow, outcome: Outcome): Rule {
  const rule = POLICY[outcome];
  if (wallsPauseRun(job)) return rule;
  if (rule.tag === 'pause') return FOLLOW;
  if (rule.tag === 'wait') return SITE_HELD;
  return rule;
}

export function decide(job: JobRow, step: Step, now: number, random: () => number): Decision {
  const rule = ruleFor(job, step.outcome);
  const attempt = job.attempt + 1;
  switch (rule.tag) {
    case 'follow':
      return follow(step, attempt, now);
    case 'retry': {
      if (attempt >= rule.maxAttempts) return { tag: 'fail', retryable: true, attempt };
      const told = step.next.tag === 'retry' && step.next.afterMs > 0 ? step.next.afterMs : null;
      return { tag: 'retry', attempt, notBefore: now + (told ?? backoffMs(attempt, random)) };
    }
    case 'wait': {
      const told = step.next.tag === 'retry' && step.next.afterMs > 0 ? step.next.afterMs : null;
      return { tag: 'retry', attempt: job.attempt, notBefore: now + (told ?? backoffMs(1, random)) };
    }
    case 'fail':
      return { tag: 'fail', retryable: false, attempt };
    case 'pause':
      return { tag: 'pause-run' };
  }
}

export function stalled(job: JobRow, lastOutcomes: readonly Outcome[]): boolean {
  return wallsPauseRun(job) && lastOutcomes.length >= STALL_WINDOW && lastOutcomes.every((o) => BLOCKED.has(o));
}

const failureStep = (outcome: Outcome): Step => ({
  outcome,
  places: [],
  reviews: [],
  spawn: [],
  events: [],
  next: { tag: 'fail', retryable: true },
});

// ---- Engine -----------------------------------------------------------------

export type EngineDeps = {
  readonly ledger: Ledger;
  readonly handlers: HandlerTable;
  readonly gate: Gate;
  readonly clock: Clock;
  readonly scheduler: Scheduler;
  readonly random?: () => number;
};

type Flight = {
  readonly job: JobRow;
  readonly controller: AbortController;
};

class Halted extends Error {
  override readonly name = 'AbortError';
}

export class Engine {
  private life: Life | null = null;
  private settings: Settings = DEFAULT_SETTINGS;
  private readonly flights = new Map<JobId, Flight>();
  private readonly halted = new Set<RunId>();
  private generation = 0;
  private leases = 0;
  private readonly commits = new Set<Promise<void>>();
  private chain: Promise<void> = Promise.resolve();
  private wake: { at: number; cancel: () => void } | null = null;
  private readonly random: () => number;

  constructor(private readonly deps: EngineDeps) {
    this.random = deps.random ?? Math.random;
  }

  /** A new life: older leases go back to pending. Run statuses are read by every lease. */
  async start(): Promise<Life> {
    const { life } = await this.deps.ledger.startLife(this.deps.clock.now());
    this.life = life;
    this.kick(0);
    return life;
  }

  currentSettings(): Settings {
    return this.settings;
  }

  /** Leases what fits and launches it. Resolves once the handlers are started, not finished. */
  tick(): Promise<void> {
    const next = this.chain.then(() => this.runTick());
    this.chain = next.catch(() => undefined);
    return next;
  }

  /** Stops the requests of a run now. The caller writes the status. */
  halt(runId: RunId): void {
    this.halted.add(runId);
    for (const f of this.flights.values()) if (f.job.runId === runId) f.controller.abort(new Halted('run halted'));
  }

  /** Stops every request now, for "Delete all". */
  haltAll(): void {
    this.generation++;
    for (const f of this.flights.values()) f.controller.abort(new Halted('archive cleared'));
  }

  /** After resume: the run may lease again. */
  release(runId: RunId): void {
    this.halted.delete(runId);
    this.kick(0);
  }

  /** Waits for the ticks and commits already under way. Answers still on the wire are not awaited. */
  async settled(): Promise<void> {
    for (;;) {
      const chain = this.chain;
      await chain;
      await Promise.allSettled([...this.commits]);
      if (this.commits.size === 0 && this.chain === chain) return;
    }
  }

  inFlight(): readonly JobId[] {
    return [...this.flights.keys()];
  }

  private kick(ms: number): void {
    const at = this.deps.clock.now() + ms;
    if (this.wake !== null && this.wake.at <= at) return;
    this.wake?.cancel();
    const cancel = this.deps.scheduler.later(ms, () => {
      this.wake = null;
      void this.tick();
    });
    this.wake = { at, cancel };
  }

  private async runTick(): Promise<void> {
    const life = this.life;
    if (life === null) return;
    const generation = this.generation;
    const now = this.deps.clock.now();
    const busy = new Map<Pool, number>();
    for (const f of this.flights.values()) busy.set(POOL[f.job.input.kind], (busy.get(POOL[f.job.input.kind]) ?? 0) + 1);
    const res = await this.deps.ledger.lease({
      life,
      now,
      slots: (settings) => (kind) => {
        const pool = POOL[kind];
        const used = busy.get(pool) ?? 0;
        if (used >= POOL_SIZE[pool](settings)) return false;
        busy.set(pool, used + 1);
        return true;
      },
      token: () => `${life}:${++this.leases}`,
      until: (kind) => now + STEP_DEADLINE_MS[kind] + LEASE_GRACE_MS,
    });
    this.settings = res.settings;
    for (const job of res.jobs) {
      // Halted between the lease and now: leave the lease, resume or stop releases it.
      if (generation !== this.generation || this.halted.has(job.runId)) continue;
      this.launch(job, res.epoch, life);
    }
    if (res.nextAt !== null) this.kick(Math.max(0, res.nextAt - this.deps.clock.now()));
  }

  private launch(job: JobRow, epoch: Epoch, life: Life): void {
    const controller = new AbortController();
    const flight: Flight = { job, controller };
    this.flights.set(job.id, flight);
    // The step deadline does not count the wait for a host's pace, as the request deadlines do not.
    let deadlineAt = this.deps.clock.now() + STEP_DEADLINE_MS[job.input.kind];
    let cancelDeadline: () => void = () => undefined;
    let onDeadline: () => void = () => undefined;
    const arm = (): void => {
      cancelDeadline();
      cancelDeadline = this.deps.scheduler.later(deadlineAt - this.deps.clock.now(), () => {
        controller.abort(new DOMException('step deadline', 'TimeoutError'));
        onDeadline();
      });
    };
    const gate = this.deps.gate;
    const ctx: StepContext = {
      gate: {
        site: (req) =>
          gate.site({
            ...req,
            onPace: (waitMs) => {
              deadlineAt += waitMs;
              arm();
              req.onPace?.(waitMs);
            },
          }),
        search: (query, signal) => gate.search(query, signal),
        place: (target, signal) => gate.place(target, signal),
        reviews: (query, signal) => gate.reviews(query, signal),
      },
      signal: controller.signal,
      settings: this.settings,
      now: () => this.deps.clock.now(),
      place: (key) => this.deps.ledger.place(key),
    };
    const deadline = new Promise<'deadline'>((resolve) => {
      onDeadline = () => resolve('deadline');
    });
    arm();

    void (async () => {
      const handled = runHandler(this.deps.handlers, job, ctx).then(
        (step) => ({ tag: 'step', step }) as const,
        (error: unknown) => ({ tag: 'threw', error }) as const,
      );
      let answer: Answer = await Promise.race([handled, deadline]);
      cancelDeadline();
      const grace = ANSWER_GRACE_MS[job.input.kind];
      if (answer === 'deadline' && grace !== undefined) {
        let cancelGrace: () => void = () => undefined;
        const late = new Promise<'deadline'>((resolve) => {
          cancelGrace = this.deps.scheduler.later(grace, () => resolve('deadline'));
        });
        answer = await Promise.race([handled, late]);
        cancelGrace();
      }
      if (this.flights.get(job.id) === flight) this.flights.delete(job.id);
      const step = toStep(answer, controller.signal);
      if (step === null) return;
      const commit = this.commit(job, step, epoch, life);
      this.commits.add(commit);
      await commit;
      this.commits.delete(commit);
    })();
  }

  private async commit(job: JobRow, step: Step, epoch: Epoch, life: Life): Promise<void> {
    const save = async (s: Step): Promise<void> => {
      const result = await this.deps.ledger.commit({
        life,
        lease: job.lease ?? '',
        epoch,
        jobId: job.id,
        step: s,
        now: this.deps.clock.now(),
        host: jobHost(job.input),
        policy: this.policy,
      });
      if (result.tag === 'committed' && result.runStatus === 'paused') this.halt(job.runId);
    };
    // A failed transaction writes nothing. The job then spends an attempt, like a request that got no answer.
    await save(step).catch(() => save(failureStep('deadline'))).catch(() => undefined);
    this.kick(0);
  }

  private readonly policy: CommitPolicy = {
    decide: (job, step, now) => decide(job, step, now, this.random),
    stalled,
  };
}

type Answer = { readonly tag: 'step'; readonly step: Step } | { readonly tag: 'threw'; readonly error: unknown } | 'deadline';

/** What to commit for an answer. A handler that threw because it was halted has nothing to say. */
function toStep(answer: Answer, signal: AbortSignal): Step | null {
  if (answer === 'deadline') return failureStep('deadline');
  if (answer.tag === 'step') return answer.step;
  if (signal.aborted && signal.reason instanceof Halted) return null;
  return failureStep(signal.aborted ? 'deadline' : 'network');
}

function runHandler(handlers: HandlerTable, job: JobRow, ctx: StepContext): Promise<Step> {
  const input = job.input;
  switch (input.kind) {
    case 'cell':
      return call(handlers.cell, { ...job, input }, ctx);
    case 'place':
      return call(handlers.place, { ...job, input }, ctx);
    case 'reviews':
      // The handler measures its limit against `yielded`. Reviews already stored count toward the
      // limit too, or a pass over them would page on past it, so it is told what its steps carried.
      return call(handlers.reviews, { ...job, input, yielded: job.carried }, ctx);
    case 'site-email':
      return call(handlers['site-email'], { ...job, input }, ctx);
    case 'restore-batch':
      return call(handlers['restore-batch'], { ...job, input }, ctx);
  }
}

async function call<K extends JobKind>(h: KindHandler<K>, job: Parameters<KindHandler<K>['run']>[0], ctx: StepContext): Promise<Step> {
  return h.run(job, ctx);
}

/** `restore-batch` writes what the backup holds. The merge rule and review keys make it idempotent. */
export const restoreBatchHandler: KindHandler<'restore-batch'> = {
  kind: 'restore-batch',
  run: async (job) => ({
    outcome: 'ok',
    places: job.input.places,
    reviews: job.input.reviews,
    ...(job.input.annotations ? { annotations: job.input.annotations } : {}),
    ...(job.input.changes ? { changes: job.input.changes } : {}),
    spawn: [],
    events: [],
    next: { tag: 'done' },
  }),
};
