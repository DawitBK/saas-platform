'use strict';
/**
 * Keeps the sandbox's GMS demo current. Run by `scripts/container/demo-fresh.sh` inside the GMS image (compose service
 * `gms-demo-fresh`), so it can be run again and again.
 *
 * Why it exists: the demo's visits were made once, by the product's own simulation engine (`scripts/simulation-engine.js`, the
 * tool that fills a development database), and the last of them is dated the day that happened. A visitor who opens the console
 * weeks later finds "Active guests", "Pending approvals" and "Entries today" at zero and every "last 30 days" chart gone flat.
 * The product's production API deliberately never serves its `/simulation` routes, so the only honest way to keep the data
 * current is to run the same engine offline against the same database. This file does exactly that and nothing cleverer:
 *
 *   1. Visits of an earlier day that were never closed are closed: checked in / in progress / escalated become completed,
 *      pending become expired, approved become no-show. (The product's own workers do the last two as well; this only makes
 *      sure nothing from yesterday still shows as "active".)
 *   2. Today's visits follow the clock, so the "active" panels move during the day instead of showing the morning's plan all day:
 *      an approved visit whose time has come is checked in (three of every four; the rest do not turn up and are left to the
 *      product's own no-show worker), and a visit still checked in or in progress after its end is completed.
 *   3. If a simulated visit already exists for today (business time zone), there is nothing more to do.
 *   4. Otherwise the engine runs for the missing days only, from the day after the last simulated visit up to today. Today's
 *      visits come out the way the engine makes them: some checked in, some in progress, some waiting for approval later today.
 *      The days it fills are never days that already hold simulated visits, so a reference number can never repeat.
 *   5. Nothing the engine writes may be dated in the future. It stamps a visit that is still ahead of us with a booking time that is
 *      itself still ahead (the visit is booked "10 minutes to a day before it"), and the console, finding a visit created after
 *      the present, takes that moment as "now" (its "simulated now", meant for the engine's live mode): every count of
 *      "approved and not yet over" then reads zero. Rows created in the future (visits, their audit entries and notifications) are
 *      moved back to a moment before now.
 *   6. The engine seeds host availability on every run with a plain INSERT ... ON CONFLICT DO NOTHING that has no unique
 *      constraint to conflict with, so each run repeats the whole availability. The duplicates are removed afterwards
 *      (never a slot a visit points at, never a booked one).
 *
 * Exit codes follow demo-fresh.sh: 0 current, 3 "there is no simulated demo data here" (a stack that was never seeded), anything
 * else a failure that is retried after the interval. Setting `GMS_DEMO_DRY_RUN=true` reports what would be done and changes
 * nothing.
 */
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const APP = process.env.GMS_APP_DIR || '/app';
const DRY = String(process.env.GMS_DEMO_DRY_RUN).toLowerCase() === 'true';
const MAX_GAP_DAYS = Number(process.env.GMS_DEMO_MAX_GAP_DAYS || 90);
const VISITS_PER_DAY = Number(process.env.GMS_DEMO_VISITS_PER_DAY || 200);
const GUEST_POOL = Number(process.env.GMS_DEMO_GUEST_POOL || 40);
const DAY = 24 * 3600 * 1000;

/** Local midnight (the TZ of this process is the business time zone, see compose) of the day holding `date`. */
function startOfDay(date) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
}

/** Whole days from `from` to `to` (both local midnights; a daylight-saving shift never matters for a zone like Etc/GMT-3). */
function wholeDays(from, to) {
  return Math.round((to - from) / DAY);
}

/** The number of days the engine must fill, or null when nothing is to be done. Exported for the unit test. */
function planGap(lastVisit, now) {
  if (!lastVisit) return null;
  const today = startOfDay(now);
  const sinceLast = wholeDays(startOfDay(lastVisit), today);
  if (sinceLast < 1) return null; // the last simulated visit is today or later: nothing to add
  return Math.min(sinceLast - 1, MAX_GAP_DAYS); // HISTORY_DAYS = 0 is "today only"
}

async function main() {
  const { sequelize } = require(path.join(APP, 'dist/infrastructure/database/sequelize'));
  const one = async (sql, replacements) => {
    const rows = await sequelize.query(sql, { replacements, type: sequelize.QueryTypes.SELECT });
    return rows[0];
  };
  const exec = (sql, replacements) => sequelize.query(sql, { replacements });
  const now = new Date();
  const today = startOfDay(now);
  try {
    await sequelize.authenticate();
    const simulated = `guest_id IN (SELECT id FROM users WHERE email LIKE '%@simguest.et')`;
    const last = await one(`SELECT max(scheduled_start) AS at FROM visits WHERE deleted_at IS NULL AND ${simulated}`);
    if (!last || !last.at) {
      console.log('gms-demo-fresh: no simulated visits in this database');
      return 3;
    }

    // 1. close what an earlier day left open
    const open = await one(
      `SELECT
         count(*) FILTER (WHERE status IN ('CHECKED_IN','IN_PROGRESS','ESCALATED'))::int AS active,
         count(*) FILTER (WHERE status = 'PENDING')::int AS pending,
         count(*) FILTER (WHERE status = 'APPROVED')::int AS approved
       FROM visits WHERE deleted_at IS NULL AND ${simulated} AND scheduled_start < :today`,
      { today },
    );
    console.log(`gms-demo-fresh: earlier days still open: ${open.active} active, ${open.pending} pending, ${open.approved} approved`);
    if (!DRY) {
      await exec(
        `UPDATE visits SET status = 'COMPLETED', escalated_to_reception = FALSE,
                checked_in_at = COALESCE(checked_in_at, scheduled_start),
                checked_out_at = COALESCE(checked_out_at, scheduled_end), updated_at = NOW()
          WHERE deleted_at IS NULL AND ${simulated} AND scheduled_start < :today AND status IN ('CHECKED_IN','IN_PROGRESS','ESCALATED')`,
        { today },
      );
      await exec(
        `UPDATE visits SET status = 'EXPIRED', updated_at = NOW()
          WHERE deleted_at IS NULL AND ${simulated} AND scheduled_start < :today AND status = 'PENDING'`,
        { today },
      );
      await exec(
        `UPDATE visits SET status = 'NO_SHOW', updated_at = NOW()
          WHERE deleted_at IS NULL AND ${simulated} AND scheduled_start < :today AND status = 'APPROVED'`,
        { today },
      );
    }

    // 2. let today's visits follow the clock (id % 4 decides who turns up, so a visit never flips between runs)
    const due = await one(
      `SELECT
         count(*) FILTER (WHERE status = 'APPROVED' AND scheduled_start <= :now AND scheduled_end > :now AND id % 4 <> 0)::int AS arriving,
         count(*) FILTER (WHERE status IN ('CHECKED_IN','IN_PROGRESS') AND scheduled_end <= :now)::int AS leaving
       FROM visits WHERE deleted_at IS NULL AND ${simulated} AND scheduled_start >= :today`,
      { now, today },
    );
    console.log(`gms-demo-fresh: today: ${due.arriving} to check in, ${due.leaving} to complete`);
    if (!DRY) {
      await exec(
        `UPDATE visits SET status = CASE WHEN id % 2 = 0 THEN 'IN_PROGRESS' ELSE 'CHECKED_IN' END::enum_visits_status,
                checked_in_at = COALESCE(checked_in_at, scheduled_start + ((id % 8) || ' minutes')::interval), updated_at = NOW()
          WHERE deleted_at IS NULL AND ${simulated} AND scheduled_start >= :today
            AND status = 'APPROVED' AND scheduled_start <= :now AND scheduled_end > :now AND id % 4 <> 0`,
        { now, today },
      );
      await exec(
        `UPDATE visits SET status = 'COMPLETED', checked_out_at = COALESCE(checked_out_at, scheduled_end), updated_at = NOW()
          WHERE deleted_at IS NULL AND ${simulated} AND scheduled_start >= :today
            AND status IN ('CHECKED_IN','IN_PROGRESS') AND scheduled_end <= :now`,
        { now, today },
      );
    }

    // 3 and 4. fill the missing days with the product's own engine
    const gap = planGap(new Date(last.at), now);
    if (gap === null) {
      console.log('gms-demo-fresh: today already has simulated visits; nothing to add');
    } else {
      console.log(`gms-demo-fresh: last simulated visit ${new Date(last.at).toISOString()}; filling ${gap + 1} day(s) up to today`);
      if (!DRY) {
        const run = spawnSync(process.execPath, [path.join(APP, 'scripts/simulation-engine.js')], {
          cwd: APP,
          stdio: 'inherit',
          env: {
            ...process.env,
            SIMULATION_HISTORY_DAYS: String(gap),
            SIMULATION_TARGET_VISITS: String((gap + 1) * VISITS_PER_DAY),
            SIMULATION_GUEST_POOL: String(GUEST_POOL),
            SIMULATION_LIVE_MODE: 'false',
          },
          windowsHide: true,
        });
        if (run.status !== 0) {
          console.error(`gms-demo-fresh: the simulation engine failed (exit code ${run.status})`);
          return run.status || 1;
        }
      }
    }

    // 5. nothing may be dated in the future (see the header). The offset depends on the row's id, so rows keep a plausible order.
    const future = await one(
      `SELECT
         (SELECT count(*)::int FROM visits WHERE created_at > NOW() AND ${simulated}) AS visits,
         (SELECT count(*)::int FROM audit_logs WHERE created_at > NOW() AND entity = 'Visit') AS audit,
         (SELECT count(*)::int FROM notifications WHERE created_at > NOW()) AS notifications`,
    );
    console.log(`gms-demo-fresh: dated in the future: ${future.visits} visits, ${future.audit} audit entries, ${future.notifications} notifications`);
    if (!DRY) {
      await exec(`UPDATE visits SET created_at = NOW() - (((id % 600) + 5) * INTERVAL '1 minute') WHERE created_at > NOW() AND ${simulated}`);
      await exec(`UPDATE audit_logs SET created_at = NOW() - (((id % 600) + 5) * INTERVAL '1 minute') WHERE created_at > NOW() AND entity = 'Visit'`);
      await exec(`UPDATE notifications SET created_at = NOW() - (((id % 600) + 5) * INTERVAL '1 minute') WHERE created_at > NOW()`);
    }

    // 6. undo the availability the engine repeats on every run (kept: the oldest row; never a booked slot, never one a visit uses)
    const dupSlots = await one(
      `SELECT count(*)::int AS n FROM (
         SELECT row_number() OVER (PARTITION BY host_id, office_id, start_time, end_time ORDER BY id) AS rn
           FROM time_slots WHERE is_booked = FALSE) d WHERE rn > 1`,
    );
    const dupRules = await one(
      `SELECT count(*)::int AS n FROM (
         SELECT row_number() OVER (PARTITION BY host_id, office_id, recurrence_type, day_of_week, start_time, end_time ORDER BY id) AS rn
           FROM recurring_availability) d WHERE rn > 1`,
    );
    console.log(`gms-demo-fresh: repeated availability: ${dupSlots.n} slots, ${dupRules.n} weekly rules`);
    if (!DRY) {
      await exec(
        `DELETE FROM time_slots WHERE id IN (
           SELECT id FROM (
             SELECT id, row_number() OVER (PARTITION BY host_id, office_id, start_time, end_time ORDER BY id) AS rn
               FROM time_slots WHERE is_booked = FALSE) d
            WHERE rn > 1)
           AND NOT EXISTS (SELECT 1 FROM visits v WHERE v.time_slot_id = time_slots.id)`,
      );
      await exec(
        `DELETE FROM recurring_availability WHERE id IN (
           SELECT id FROM (
             SELECT id, row_number() OVER (PARTITION BY host_id, office_id, recurrence_type, day_of_week, start_time, end_time ORDER BY id) AS rn
               FROM recurring_availability) d
            WHERE rn > 1)`,
      );
    }
    return 0;
  } finally {
    await sequelize.close().catch(() => undefined);
  }
}

if (require.main === module) {
  main().then(
    (code) => process.exit(code),
    (error) => {
      console.error('gms-demo-fresh: failed:', error && error.message ? error.message : error);
      process.exit(1);
    },
  );
}

module.exports = { planGap, startOfDay };
