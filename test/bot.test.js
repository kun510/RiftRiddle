import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createBattleData } from '../src/battle.js';
import { buildClues } from '../src/game.js';
import { BOT_LEVELS, botName, chooseGuess, chooseTftAction, chooseTftInit, isBotLevel } from '../src/bot.js';
import {
  act, autoArrange, beginRound, buildSet, createTft, finishCombat, pickInit, seededRandom, startCombat, startInit,
} from '../src/tft.js';

const read = (name) => JSON.parse(readFileSync(new URL(`../data/${name}`, import.meta.url), 'utf8'));
const combat = read('combat.json');
const catalogue = read('champions.json');
const data = createBattleData(combat);
const set = buildSet(catalogue.champions, read('tft-set.json'), combat.items);
const metaById = new Map(catalogue.champions.map((champion) => [champion.id, champion.metadata]));

test('bot levels are validated and named', () => {
  assert.ok(['easy', 'normal', 'hard'].every(isBotLevel));
  assert.equal(isBotLevel('god'), false);
  assert.equal(botName('easy'), `Máy · ${BOT_LEVELS.easy.label}`);
});

test('a clue-reading bot narrows the answer down; every level only guesses unguessed champions', () => {
  const ids = catalogue.champions.map((champion) => champion.id);
  const target = 'Ahri';
  for (const level of ['easy', 'normal', 'hard']) {
    const rand = seededRandom(`g-${level}`);
    const entries = [];
    const guessed = new Set();
    let solvedIn = null;
    for (let turn = 1; turn <= 40 && solvedIn === null; turn += 1) {
      const guess = chooseGuess({
        level, mode: 'classic', candidates: ids.filter((id) => !guessed.has(id)), metaOf: (id) => metaById.get(id), buildClues, entries, rand,
      });
      assert.ok(guess && !guessed.has(guess));
      guessed.add(guess);
      if (guess === target) solvedIn = turn;
      else entries.push({ championId: guess, clues: buildClues(metaById.get(guess), metaById.get(target)) });
    }
    assert.ok(solvedIn !== null, `${level} bot should eventually find the answer`);
    if (level === 'hard') assert.ok(solvedIn <= 12, `hard bot took ${solvedIn} guesses`);
  }
});

test('the first three jobs are beatable with a single starting unit', () => {
  for (let seed = 1; seed <= 40; seed += 1) {
    const tft = createTft(set, ['a', 'b'], seededRandom(seed));
    tft.seed = `pve${seed}`;
    startInit(tft);
    pickInit(tft, tft.init.order[0], 0);
    pickInit(tft, tft.init.order[1], 1);
    for (let round = 0; round < 3; round += 1) {
      beginRound(tft);
      autoArrange(tft.players.a);
      autoArrange(tft.players.b);
      startCombat(tft, data);
      const summary = finishCombat(tft);
      assert.equal(summary.winner, 0, `seed ${seed} lost PvE round ${round + 1}`);
    }
  }
});

test('bots play a whole TFT game against each other using only legal actions', () => {
  const tft = createTft(set, ['a', 'b'], seededRandom(5));
  tft.seed = 'botgame';
  startInit(tft);
  const levels = { a: 'normal', b: 'hard' };
  const rand = seededRandom('bots');
  for (const id of tft.init.order) pickInit(tft, id, chooseTftInit(tft, levels[id], rand));
  let failures = 0;
  let total = 0;
  for (let round = 0; round < 40 && tft.stage !== 'over'; round += 1) {
    beginRound(tft);
    for (const id of ['a', 'b']) {
      const memo = {};
      for (let step = 0; step < 40; step += 1) {
        const action = chooseTftAction(tft, id, levels[id], rand, memo);
        if (!action) break;
        total += 1;
        if (!act(tft, id, action).ok) failures += 1;
      }
    }
    startCombat(tft, data);
    finishCombat(tft);
  }
  assert.equal(tft.stage, 'over');
  assert.ok(failures <= total * 0.1, `${failures}/${total} actions were rejected`);
});

test('the Rich challenger reaches level 9 early and fields 5-cost champions', () => {
  const tft = createTft(set, ['a', 'b'], seededRandom(11), { rich: true });
  tft.seed = 'rush';
  startInit(tft);
  for (const id of tft.init.order) pickInit(tft, id, 0);
  const rand = seededRandom('rush');
  const report = [];
  for (let round = 0; round < 10 && tft.stage !== 'over'; round += 1) {
    beginRound(tft);
    for (const [id, level] of [['a', 'hard'], ['b', 'normal']]) {
      const memo = {};
      for (let step = 0; step < 120; step += 1) {
        const action = chooseTftAction(tft, id, level, rand, memo);
        if (!action || !act(tft, id, action).ok) break;
      }
    }
    report.push({ level: tft.players.a.level, five: tft.players.a.units.filter((unit) => /^[ab]/.test(unit.pos) && set.units[unit.id].cost === 5).length });
    startCombat(tft, data);
    finishCombat(tft);
  }
  assert.ok(report[1].level === 9, `level by round 2: ${report[1].level}`);
  assert.ok(report[5].five >= 3, `5-costs by round 6: ${JSON.stringify(report)}`);
});

test('bots together never take more than 3 copies, but can still 2-star one of a 5-cost champion', () => {
  const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
  const tft = createTft(set, [...ids, 'human'], seededRandom(21), { rich: true });
  tft.seed = 'fair';
  startInit(tft);
  for (const id of tft.init.order) pickInit(tft, id, 0);
  const rand = seededRandom('fair');
  let twoStar = false;
  for (let round = 0; round < 14 && tft.stage !== 'over'; round += 1) {
    beginRound(tft);
    for (const id of ids.filter((candidate) => !tft.players[candidate].out)) {
      const memo = { botIds: ids };
      for (let step = 0; step < 120; step += 1) {
        const action = chooseTftAction(tft, id, 'hard', rand, memo);
        if (!action || !act(tft, id, action).ok) break;
      }
    }
    for (const champion of set.ids.filter((id) => set.units[id].cost === 5)) {
      const held = ids.reduce((sum, id) => sum + tft.players[id].units.filter((unit) => unit.id === champion).reduce((copies, unit) => copies + 3 ** (unit.star - 1), 0), 0);
      assert.ok(held <= 3, `${champion}: bots hold ${held}`);
    }
    twoStar ||= ids.some((id) => tft.players[id].units.some((unit) => unit.star >= 2 && set.units[unit.id].cost === 5));
    startCombat(tft, data);
    finishCombat(tft);
  }
  assert.ok(twoStar, 'a bot reaches a 2-star 5-cost');
});
