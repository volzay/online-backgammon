'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('state-conflict upgrade covers every legacy application-raised serialization failure', () => {
  const migration = read('supabase/room-state-conflicts-v1.sql');
  const expected = new Map([...migration.matchAll(
    /\('public\.(\w+)\([^']*\)'::regprocedure,\s*(\d+)\)/g
  )].map(([,name,n]) => [name, Number(n)]));
  const sources = ['fair-dice-v36', 'individual-opening-dice-v1', 'manual-opening-recovery-v1'];
  const legacy = new Map();
  for (const source of sources) {
    const sql = read('supabase/' + source + '.sql');
    for (const [,name,body] of sql.matchAll(
      /create or replace function public\.(\w+)\([^;]*?as\s+\$\$([\s\S]*?)\$\$;/gi
    )) {
      const count = (body.match(/errcode\s*=\s*'40001'/gi) || []).length;
      if (count) legacy.set(name, count);
    }
  }
  assert.equal(legacy.size, 4);
  assert.deepEqual(expected, legacy);
  assert.match(migration, /\\1'PT409'/);
  assert.match(migration, /pg_get_functiondef\(target.fn\) <> patched/);
});

test('legacy refresh finishes within its scheduling interval and allows a second cache key', () => {
  const migration = read('supabase/long-bot-refresh-budget-v1.sql');
  assert.match(migration, /cron\.alter_job\(job.jobid, schedule := '\* \* \* \* \*'/);
  const [,seconds] = migration.match(/statement_timeout = '(\d+)s'/);
  assert.ok(+seconds > 0 && +seconds < 60);
  assert.match(migration, /private\.refresh_long_bot_experience_cache\(2\)/);
  assert.doesNotMatch(migration, /unschedule|truncate|delete from/i);
});

test('training services together stay under one core without changing the worker commands', () => {
  const dir = 'ops/timeweb/training-budget';
  const units = fs.readdirSync(path.join(root, dir)).filter(unit => unit.endsWith('.service.d'));
  assert.equal(units.length, 5);
  let percent = 0;
  for (const unit of units) {
    const config = read(path.join(dir,unit,'90-training-budget.conf'));
    const [,quota] = config.match(/^\[Service\]\nCPUQuota=(\d+)%\nCPUWeight=5\nNice=19\n$/);
    assert.ok(+quota > 0);
    percent += Number(quota);
  }
  assert.ok(percent <= 90);
});
