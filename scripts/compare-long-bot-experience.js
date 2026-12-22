#!/usr/bin/env node
'use strict';

// Each pair keeps the tested color (dark in live games), the opponent and
// both dice streams fixed. Unlike a color-swapped league, only advice changes.
// node scripts/compare-long-bot-experience.js --experience private.jsonl \
//   --pairs 12 --workers 4 --seed 20261222 --output long-bot-paired-results.json
const fs = require('node:fs');
const { compileFunction } = require('node:vm');
const { Worker, isMainThread, workerData, parentPort } = require('node:worker_threads');
const {
  parseCliTokens, playGame, readRuntimeSnapshot, validateDerivedStreamSeeds,
} = require('./simulate-long-bot-regression');

function readExperience(file) {
  const raw = fs.readFileSync(file, 'utf8').trim();
  let snapshot;
  try {
    snapshot = JSON.parse(raw);
  } catch {
    // Journal exports can contain multiple games, but not different cohorts.
    const entries = raw.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line))
      .filter(row => row.experience?.patterns).map(row => row.experience);
    snapshot = entries[0];
    if (entries.some(ex => !ex.fingerprint || ex.fingerprint !== snapshot.fingerprint
        || ex.patterns.length !== snapshot.patterns.length)) throw Error('Mixed experience cohorts');
  }
  snapshot = snapshot?.experience || snapshot;
  const patterns = Array.isArray(snapshot) ? snapshot : snapshot?.patterns;
  if (!Array.isArray(patterns) || !patterns.length) throw Error('Missing experience patterns');
  return { patterns, fingerprint: snapshot.fingerprint };
}

function createRuntimeFactory(snapshot) {
  // Compile only the three local production sources. Each call creates fresh
  // window/engine closures. No browser storage, learning or unseeded draws.
  const scripts = snapshot.entries.map(([filename, bytes]) => compileFunction(
    Buffer.from(bytes).toString('utf8'), ['window', 'NarduGame', 'Math'], { filename },
  ));
  const math = Object.create(Math);
  math.random = () => { throw Error('Unexpected unseeded draw'); };
  return ({ patterns = [], fingerprint } = {}) => {
    const w = {};
    for (const script of scripts) script(w, w.NarduGame, math);
    const engine = w.NarduLongBotEngine;
    engine.setExperience(patterns, 'server');
    const frozen = engine.freezeExperience();
    if (frozen.size !== patterns.length || (fingerprint && frozen.fingerprint !== fingerprint)) {
      throw Error('Experience not accepted by this build or fingerprint mismatch');
    }
    return { game: w.NarduGame, engine, hardBot: w.NarduStrongBot, frozen };
  };
}

function runGame(factory, experience, seed, index) {
  const bot = factory(experience);
  const opponent = factory();
  const result = playGame(index, 1, {
    ...bot, controlEngine: opponent.engine, controlHardBot: opponent.hardBot,
  }, { seed, maxPlies: 320, productionDispatch: true, sidecarAnalysis: true });
  const score = { normal: 1, mars: 2, koks: 3 }[result.resultType];
  if (!score || result.off[result.winner] !== 15) throw Error('Invalid terminal result');
  const decisions = result._state.analysis.botMemory.decisions;
  if (decisions.length === 0 || decisions.some(d => !d.experienceFrozen
    || d.experienceFingerprint !== bot.frozen.fingerprint
    || d.experienceSize !== bot.frozen.size) || opponent.engine.experienceSize()) {
    throw Error('Drift in frozen experience');
  }
  return {
    win: result.botWon,
    points: result.botWon ? score : 0,
    // Swapping the order of the same two steps is not a different position.
    trajectory: JSON.stringify(decisions.map(d => d.selected.after)),
    decisions: decisions.length,
    changedDecisions: decisions.every(d => [0, 1].includes(d.selected.features.experienceChangedDecision))
      ? decisions.filter(d => d.selected.features.experienceChangedDecision === 1).length : null,
  };
}

function comparePair(factory, experience, seed, index) {
  // Run both terminal games independently. In particular, never infer the
  // control result from a "lesson applied" flag in the treatment trajectory.
  const warm = runGame(factory, experience, seed, index);
  const cold = runGame(factory, undefined, seed, index);
  const changed = warm.trajectory !== cold.trajectory;
  if (!changed && (warm.win !== cold.win || warm.points !== cold.points)) {
    throw Error('Different results with identical treatment moves');
  }
  return { changed, warm: warm.points, cold: cold.points,
    decisions: warm.decisions, changedDecisions: warm.changedDecisions };
}

function aggregate(pairs) {
  const totals = key => ({
    wins: pairs.filter(p => p[key] > 0).length,
    points: pairs.reduce((sum, p) => sum + p[key], 0),
  });
  return {
    pairs: pairs.length, withExperience: totals('warm'), withoutExperience: totals('cold'),
    decisions: pairs.reduce((sum, p) => sum + p.decisions, 0),
    changedDecisions: pairs.every(p => p.changedDecisions !== null)
      ? pairs.reduce((sum, p) => sum + p.changedDecisions, 0) : null,
    winsOnlyWith: pairs.filter(p => p.warm && !p.cold).length,
    winsOnlyWithout: pairs.filter(p => !p.warm && p.cold).length,
    changedPairs: pairs.filter(p => p.changed).length,
  };
}

async function main(argv) {
  const { values } = parseCliTokens(argv,
    new Set(['experience', 'seed', 'pairs', 'workers', 'output']), new Set());
  function positive(name, fallback, max) {
    const n = Number(values.get(name) ?? fallback);
    if (!Number.isSafeInteger(n) || n < 1 || n > max) throw Error('Invalid --' + name);
    return n;
  }
  const seed = positive('seed', 20261222, 0xffffffff);
  const pairs = positive('pairs', 1, 100000);
  const workers = Math.min(pairs, positive('workers', 1, 32));
  validateDerivedStreamSeeds([seed], pairs);
  if (!values.get('experience')) throw Error('Expected --experience <snapshot.json or journal.jsonl>');
  const experience = readExperience(values.get('experience'));
  const runtime = readRuntimeSnapshot();
  const { engine, frozen } = createRuntimeFactory(runtime)(experience);
  const cohort = { version: 1, engineVersion: engine.version, policyId: engine.policyImplementationId,
    experienceSize: frozen.size, fingerprint: frozen.fingerprint, opponent: 'hard-cold',
    budget: 'production', seed };
  console.error(JSON.stringify(cohort));
  const jobs = Array.from({ length: workers }, (_, start) => new Worker(__filename,
    { workerData: { runtime, experience, seed, pairs, workers, start } }));
  const results = [];
  try {
    await Promise.all(jobs.map(worker => new Promise((resolve, reject) => {
      worker.on('message', row => {
        results.push(row);
        console.error('Pair', row.index + 1, JSON.stringify(row));
      });
      worker.on('error', reject);
      worker.on('exit', code => code ? reject(Error('Worker exited ' + code)) : resolve());
    })));
  } finally {
    await Promise.all(jobs.map(worker => worker.terminate()));
  }
  if (new Set(results.map(r => r.index)).size !== pairs) throw Error('Incomplete series');
  const summary = { ...cohort, ...aggregate(results), generatedAt: new Date().toISOString() };
  const json = JSON.stringify(summary, null, 2);
  if (values.has('output')) fs.writeFileSync(values.get('output'), json + '\n');
  console.log(json);
}

if (require.main === module) {
  if (isMainThread) main(process.argv.slice(2)).catch(err => {
    console.error(err.message);
    process.exitCode = 1;
  });
  else {
    const { runtime, experience, seed, pairs, workers, start } = workerData;
    const factory = createRuntimeFactory(runtime);
    for (let index = start; index < pairs; index += workers) {
      parentPort.postMessage({ index, ...comparePair(factory, experience, seed, index) });
    }
  }
}

module.exports = { aggregate, readExperience, createRuntimeFactory, comparePair };
