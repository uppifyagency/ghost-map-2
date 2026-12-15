#!/usr/bin/env python3
"""Apply one hand mutation to src/core/ledger.ts, run the core tests, restore the file.
Usage: python3 src/core/mutation-check.py <project> <commit-epoch|epoch-fence|run-status|lease|atomic> [schedules]"""
import shutil, subprocess, sys

project, name = sys.argv[1], sys.argv[2]
path = f"{project}/src/core/ledger.ts"
src = open(path).read()

COMMIT_EPOCH = "      if (meta.epoch !== c.epoch) return refused('epoch');\n"
SIGHT_EPOCH = "      if (e !== meta.epoch) throw new LedgerRefusal({ code: 'stale_epoch', message: `epoch ${e} is not ${meta.epoch}` });\n"
LEASE = "if (job === undefined || job.state.tag !== 'leased' || job.state.life !== c.life || job.lease !== c.lease) return refused('lease');"
RUN = "      if (run === undefined || run.status !== 'running') return refused('run');\n"
DECIDE = "      const decision = c.policy.decide(job, c.step, c.now);\n      await req(tx.store('jobs').put(applyDecision(job, decision, c.step.outcome, yielded, c.now)));\n"

MUTATIONS = {
    "commit-epoch": [(COMMIT_EPOCH, "")],
    "epoch-fence": [(COMMIT_EPOCH, ""), (SIGHT_EPOCH, "")],
    "run-status": [(RUN, "      if (run === undefined) return refused('run');\n")],
    "lease": [(LEASE, "if (job === undefined) return refused('lease');")],
    # Rows and the job's "done" in two transactions: the job state is written by a second,
    # separate transaction after the first one has committed.
    # The rows are saved in one checked transaction and the job's new state in a second one.
    "atomic": [
        ("""  commit(c: CommitRequest): Promise<CommitResult> {
    return this.mutate(""", """  async commit(c: CommitRequest): Promise<CommitResult> {
    let pre = 0;
    const saved = await this.mutate(['runs', 'jobs', 'places'], async (tx, meta) => {
      if (meta.epoch !== c.epoch) return { value: false, changed: false };
      const job = await req<JobRow | undefined>(tx.store('jobs').get(c.jobId));
      if (job === undefined || job.state.tag !== 'leased' || job.state.life !== c.life || job.lease !== c.lease) return { value: false, changed: false };
      const run = await req<Run | undefined>(tx.store('runs').get(job.runId));
      if (run === undefined || run.status !== 'running') return { value: false, changed: false };
      for (const patch of c.step.places) {
        const r = await upsertPlace(tx, patch, meta.epoch, c.now, CREATING_KINDS.has(job.input.kind));
        pre += (r.created ? 1 : 0) + r.newEmails;
      }
      return { value: true, changed: true };
    });
    if (!saved) return { tag: 'refused', reason: 'lease' };
    return this.mutate("""),
        ("""      let yielded = 0;
      for (const patch of c.step.places) {
        const r = await upsertPlace(tx, patch, meta.epoch, c.now, mayCreate);
        yielded += (r.created ? 1 : 0) + r.newEmails;
      }""", """      let yielded = pre;
      void mayCreate;"""),
    ],
}

mutated = src
for old, new in MUTATIONS[name]:
    assert old in mutated, f"{name}: anchor not found: {old[:60]}"
    mutated = mutated.replace(old, new, 1)
backup = path + ".orig"
shutil.copy(path, backup)
try:
    open(path, "w").write(mutated)
    tc = subprocess.run(["npx", "tsc", "--noEmit"], cwd=project, capture_output=True, text=True)
    core_errors = [l for l in tc.stdout.splitlines() if "src/core" in l]
    if core_errors:
        print("TYPE ERRORS:", *core_errors, sep="\n")
    r = subprocess.run(["npx", "vitest", "run", "src/core"], cwd=project, capture_output=True, text=True, env={**__import__("os").environ, "SCHEDULES": sys.argv[3] if len(sys.argv) > 3 else "2000"})
    out = r.stdout + r.stderr
    fails = [l.strip() for l in out.splitlines() if l.strip().startswith("FAIL") or "seed " in l and "broke" in l]
    print(f"mutation={name} exit={r.returncode}")
    print("\n".join(fails) if fails else "NO TEST FAILED")
    for l in out.splitlines():
        if l.strip().startswith(("NoComeback", "SavedIsDone", "DoneIsSaved", "QuietAfterStop", "NoStartAfterStop", "HonestCount", "HonestExit", "NoOrphanLease", "Lease")):
            print("  violation:", l.strip()[:200])
            break
    print([l for l in out.splitlines() if "Tests " in l])
finally:
    shutil.move(backup, path)
