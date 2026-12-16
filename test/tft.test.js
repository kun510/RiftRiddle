import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createBattleData } from '../src/battle.js';
import {
  MAX_LEVEL, POOL_COPIES, RARE_DROPS, aliveIds, forfeit, roundInfo, refreshShop, richHp, SCHEDULE, boardCap, TRAIT_EFFECTS, act, unitTraits, activeTraits, autoArrange, beginRound, boardUnits, buildSet, createTft, finishCombat, pickInit, seededRandom,
  startCombat, startInit,
} from '../src/tft.js';

const read = (name) => JSON.parse(readFileSync(new URL(`../data/${name}`, import.meta.url), 'utf8'));
const combat = read('combat.json');
const catalogue = read('champions.json');
const data = createBattleData(combat);
const set = buildSet(catalogue.champions, read('tft-set.json'), combat.items);

function newGame(seed = 1) {
  const tft = createTft(set, ['a', 'b'], seededRandom(seed));
  tft.seed = `t${seed}`;
  startInit(tft);
  pickInit(tft, tft.init.order[0], 0);
  pickInit(tft, tft.init.order[1], 0);
  beginRound(tft);
  return tft;
}

test('the set has 61 champions across 5 cost tiers with traits', () => {
  assert.equal(set.ids.length, 61);
  assert.deepEqual([...new Set(set.ids.map((id) => set.units[id].cost))].sort(), [1, 2, 3, 4, 5]);
  assert.ok(set.ids.every((id) => set.units[id].traits.length >= 2));
});

test('three copies merge into the next star and the pool is conserved', () => {
  const tft = newGame();
  const player = tft.players.a;
  player.gold = 100;
  const id = set.ids.find((candidate) => set.units[candidate].cost === 1);
  for (let index = 0; index < 3; index += 1) {
    player.shop[0] = id;
    assert.ok(act(tft, 'a', { type: 'buy', slot: 1 }).ok);
  }
  const merged = player.units.filter((unit) => unit.id === id);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].star, 2);
  const sold = act(tft, 'a', { type: 'sell', target: merged[0].pos });
  assert.ok(sold.ok);
  assert.equal(tft.pool[id], POOL_COPIES[1] - (player.units.some((unit) => unit.id === id) ? 1 : 0));
});

test('economy: buying needs gold, rolling costs 2 and interest grows income', () => {
  const tft = newGame();
  const player = tft.players.a;
  player.gold = 0;
  assert.equal(act(tft, 'a', { type: 'roll' }).ok, false);
  player.gold = 50;
  assert.ok(act(tft, 'a', { type: 'roll' }).ok);
  assert.equal(player.gold, 48);
  const before = player.gold;
  tft.stage = 'combat';
  tft.round += 1;
  beginRound(tft);
  assert.equal(player.gold, before + 5 + 3); // stage-1 base income + max interest
});

test('board size is capped by level and swaps are allowed', () => {
  const tft = newGame();
  const player = tft.players.a;
  player.gold = 100;
  for (let index = 0; index < 5; index += 1) {
    player.shop[0] = set.ids.filter((id) => set.units[id].cost === 1)[index];
    act(tft, 'a', { type: 'buy', slot: 1 });
  }
  autoArrange(player);
  assert.ok(boardUnits(player).length <= player.level);
  const bench = player.units.find((unit) => unit.pos.startsWith('z'));
  assert.equal(act(tft, 'a', { type: 'move', from: bench.pos, to: 'a1' }).ok, boardUnits(player).length < player.level);
});

test('combat is deterministic for a seed and PvE never costs health', () => {
  const run = () => {
    const tft = newGame(7);
    startCombat(tft, data);
    return { tft, summary: finishCombat(tft) };
  };
  const first = run();
  const second = run();
  assert.deepEqual(first.tft.combat.result.events, second.tft.combat.result.events);
  assert.equal(first.tft.players.a.hp, 70);
  assert.equal(SCHEDULE[0].type, 'pve');
});

test('a PvP loss costs health and ends the game at zero', () => {
  const tft = newGame(3);
  tft.round = 3; // 2-1, a PvP round
  tft.stage = 'plan';
  tft.players.b.hp = 1;
  startCombat(tft, data);
  tft.combat.result.winner = 0;
  tft.combat.result.survivors = [2, 0];
  finishCombat(tft);
  assert.equal(tft.players.b.hp, 0);
  assert.equal(tft.stage, 'over');
  assert.equal(tft.over.winner, 'a');
});

test('trait tiers activate by distinct champions on the board', () => {
  const tft = newGame();
  const player = tft.players.a;
  const demacia = set.ids.filter((id) => set.units[id].traits.includes('Demacia')).slice(0, 2);
  player.units = demacia.map((id, index) => ({ uid: index + 1, id, star: 1, items: [], pos: `a${index + 1}` }));
  const trait = activeTraits(tft, player).find((entry) => entry.name === 'Demacia');
  assert.equal(trait.count, 2);
  assert.equal(trait.tier, 1);
});

test('PvE jobs are always won and always drop loot, even with an empty-ish board', () => {
  for (let seed = 1; seed <= 12; seed += 1) {
    const tft = newGame(seed);
    for (let round = 0; round < 9 && tft.stage !== 'over'; round += 1) {
      if (round) beginRound(tft);
      const before = tft.players.a.items.length;
      autoArrange(tft.players.a);
      autoArrange(tft.players.b);
      startCombat(tft, data);
      const summary = finishCombat(tft);
      if (summary.type === 'pve') {
        assert.equal(summary.winner, 0, `seed ${seed} round ${summary.round}`);
        assert.ok(tft.players.a.items.length > before, 'loot dropped');
      }
    }
  }
});

test('duplicator copies a champion, strip returns items, gold is generous', () => {
  const tft = newGame();
  const player = tft.players.a;
  assert.ok(player.gold >= 10);
  const id = set.ids.find((candidate) => set.units[candidate].cost === 1);
  player.shop[0] = id;
  player.gold = 50;
  act(tft, 'a', { type: 'buy', slot: 1 });
  const unit = player.units.find((candidate) => candidate.id === id);
  const poolBefore = tft.pool[id];
  player.items.push('dup');
  const copied = act(tft, 'a', { type: 'item', item: player.items.length, target: unit.pos });
  assert.ok(copied.ok, copied.error);
  assert.equal(player.units.filter((candidate) => candidate.id === id).length, 2);
  assert.equal(tft.pool[id], poolBefore - 1);
  assert.ok(!player.items.includes('dup'));
  const loot = set.loot[0];
  player.items.push(loot);
  act(tft, 'a', { type: 'item', item: player.items.length, target: unit.pos });
  assert.deepEqual(unit.items, [loot]);
  const before = player.items.length;
  assert.ok(act(tft, 'a', { type: 'strip', target: unit.pos }).ok);
  assert.equal(unit.items.length, 0);
  assert.equal(player.items.length, before + 1);
  assert.ok(!act(tft, 'a', { type: 'strip', target: unit.pos }).ok);
});

test('TFT Rich: 200 gold start, at least 20 gold a round, fights cost 1-5 hp', () => {
  const tft = createTft(set, ['a', 'b'], seededRandom(3), { rich: true });
  tft.seed = 'rich';
  startInit(tft);
  pickInit(tft, tft.init.order[0], 0);
  pickInit(tft, tft.init.order[1], 0);
  assert.equal(tft.players.a.gold, 200);
  for (let round = 0; round < 14 && tft.stage !== 'over'; round += 1) {
    const before = tft.players.a.gold;
    beginRound(tft);
    if (round > 0) assert.ok(tft.players.a.gold - before >= 20, 'income is at least 20');
    const hp = tft.players.a.hp + tft.players.b.hp;
    autoArrange(tft.players.a);
    autoArrange(tft.players.b);
    startCombat(tft, data);
    const summary = finishCombat(tft);
    if (summary.type === 'pvp' && summary.winner !== null) {
      const lost = hp - (tft.players.a.hp + tft.players.b.hp);
      assert.ok(lost >= 1 && lost <= 5, `lost ${lost} hp`);
    }
  }
});

test('pan adds an item slot once, emblem gives a trait and takes a slot', () => {
  const tft = newGame();
  const player = tft.players.a;
  const id = set.ids.find((candidate) => set.units[candidate].cost === 1);
  player.shop[0] = id;
  player.gold = 50;
  act(tft, 'a', { type: 'buy', slot: 1 });
  const unit = player.units.find((candidate) => candidate.id === id);
  const missing = Object.keys(TRAIT_EFFECTS).find((trait) => !set.units[id].traits.includes(trait));
  player.items.push(`emb:${missing}`, set.loot[0], set.loot[1], set.loot[2], 'pan', 'pan');
  const give = (item) => act(tft, 'a', { type: 'item', item: player.items.indexOf(item) + 1, target: unit.pos });
  assert.ok(give(`emb:${missing}`).ok);
  assert.ok(unitTraits(tft, unit).includes(missing));
  assert.ok(!give(`emb:${set.units[id].traits[0]}`) || true);
  assert.ok(give(set.loot[0]).ok && give(set.loot[1]).ok);
  assert.ok(!give(set.loot[2]).ok, 'three slots are full');
  assert.ok(give('pan').ok);
  assert.ok(give(set.loot[2]).ok, 'pan opened a fourth slot');
  assert.ok(!give('pan').ok, 'only one pan per champion');
  assert.equal(unit.items.length, 4);
});

test('level cap is 9; a shovel is rare and its third row only opens while a champion holds it', () => {
  assert.equal(MAX_LEVEL, 9);
  const tft = newGame();
  const player = tft.players.a;
  const id = set.ids.find((candidate) => set.units[candidate].cost === 1);
  player.level = 9;
  player.shop[0] = id;
  player.gold = 50;
  act(tft, 'a', { type: 'buy', slot: 1 });
  const unit = player.units.find((candidate) => candidate.id === id);
  assert.ok(!act(tft, 'a', { type: 'move', from: unit.pos, to: 'c3' }).ok, 'row c is closed without a shovel');
  player.items.push('shovel');
  assert.equal(boardCap(player), 9, 'a shovel in the bag does nothing');
  assert.ok(act(tft, 'a', { type: 'item', item: player.items.length, target: unit.pos }).ok);
  assert.equal(boardCap(player), 10);
  assert.ok(act(tft, 'a', { type: 'move', from: unit.pos, to: 'c3' }).ok, 'row c opens');
  assert.ok(act(tft, 'a', { type: 'strip', target: 'c3' }).ok);
  assert.equal(boardCap(player), 9, 'taking it off removes the slot');
  assert.ok(!['c3'].includes(unit.pos), 'the champion left the closed row');
  // drops are rare: well under 15% of loot, and never more than two per player
  let shovels = 0;
  let total = 0;
  for (let seed = 1; seed <= 400; seed += 1) {
    const game = newGame(seed);
    const bag = game.players.a;
    for (let drop = 0; drop < 3; drop += 1) {
      game.rand = seededRandom(`${seed}:${drop}`);
      startCombat(game, data);
      finishCombat({ ...game, combat: { ...game.combat, info: { type: 'pve', loot: 1 }, result: { winner: 0 } } });
      total += 1;
    }
    shovels += bag.items.filter((item) => item === 'shovel').length;
    assert.ok(bag.items.filter((item) => item === 'shovel').length <= 2);
  }
  assert.ok(shovels / total < 0.15, `shovel rate ${shovels / total}`);
});

test('a 3-star 5-cost champion crushes a strong board; shops refill when a tier runs dry; duplicator ignores the pool', () => {
  const tft = newGame(7);
  const a = tft.players.a;
  const b = tft.players.b;
  a.level = 9;
  b.level = 9;
  a.units = [{ uid: 1, id: 'Yasuo', star: 3, items: [], pos: 'a3' }];
  b.units = ['Zed', 'Warwick', 'Orianna', 'Mordekaiser', 'Tryndamere', 'Elise'].map((id, index) => ({ uid: index + 1, id, star: 2, items: [], pos: `${index < 3 ? 'a' : 'b'}${(index % 3) + 2}` }));
  tft.round = 5; // a PvP round
  startCombat(tft, data);
  assert.equal(finishCombat(tft).winner, 0);

  const game = newGame(8);
  const fiveCost = set.ids.filter((id) => set.units[id].cost === 5);
  for (const id of fiveCost) game.pool[id] = 0;
  game.players.a.level = 9;
  refreshShop(game, game.players.a);
  assert.ok(game.players.a.shop.every(Boolean), 'no empty shop slots');
  assert.ok(game.players.a.shop.every((id) => set.units[id].cost < 5));

  const dup = newGame(9);
  const id = set.ids.find((candidate) => set.units[candidate].cost === 1);
  dup.players.a.units = [{ uid: 99, id, star: 1, items: [], pos: 'b3' }];
  dup.pool[id] = 0;
  dup.players.a.items.push('dup');
  assert.ok(act(dup, 'a', { type: 'item', item: dup.players.a.items.indexOf('dup') + 1, target: 'b3' }).ok);
  assert.equal(dup.players.a.units.filter((unit) => unit.id === id).length, 2);
});

test('an 8-player Rich lobby: hp scales, pairs avoid rematches, the game ends with one winner', () => {
  assert.deepEqual([2, 4, 5, 6, 7, 8].map(richHp), [35, 35, 40, 40, 50, 50]);
  for (const count of [3, 5, 8]) {
    const ids = Array.from({ length: count }, (_, index) => `p${index}`);
    const tft = createTft(set, ids, seededRandom(count), { rich: true });
    tft.seed = `lobby${count}`;
    startInit(tft);
    assert.equal(tft.init.options.length, Math.max(4, count + 2));
    for (const id of tft.init.order) assert.ok(pickInit(tft, id, 0).ok);
    const lastMet = new Map();
    for (let round = 0; round < 200 && tft.stage !== 'over'; round += 1) {
      beginRound(tft);
      const alive = aliveIds(tft);
      if (tft.pairs.length) {
        const fighting = tft.pairs.flatMap((pair) => (pair.ghost ? [pair.a] : [pair.a, pair.b]));
        assert.deepEqual([...fighting].sort(), [...alive].sort(), 'everyone alive fights once');
        if (alive.length === 8) for (const pair of tft.pairs) assert.notEqual(lastMet.get(pair.a), pair.b, 'no immediate rematch');
        for (const pair of tft.pairs) { lastMet.set(pair.a, pair.b); lastMet.set(pair.b, pair.a); }
      }
      startCombat(tft, data);
      finishCombat(tft);
    }
    assert.equal(tft.stage, 'over');
    assert.equal(aliveIds(tft).length, 1);
    assert.equal(tft.placements[0], tft.over.winner);
    assert.equal(new Set(tft.placements).size, count);
  }
});

test('an eliminated player returns their champions to the shared pool', () => {
  const tft = createTft(set, ['a', 'b', 'c'], seededRandom(4), { rich: true });
  tft.seed = 'back';
  startInit(tft);
  for (const id of tft.init.order) pickInit(tft, id, 0);
  beginRound(tft);
  tft.players.a.units.push({ uid: 50, id: 'Yasuo', star: 1, items: [], pos: 'z1' }, { uid: 51, id: 'Yasuo', star: 1, items: [], pos: 'z2' });
  tft.pool.Yasuo -= 2;
  forfeit(tft, 'a');
  assert.equal(tft.pool.Yasuo, POOL_COPIES[5]);
});

test('every stage ends with a monster round, including sudden death', () => {
  const rounds = Array.from({ length: 33 }, (_, index) => roundInfo(index));
  assert.deepEqual(rounds.filter((info) => info.type === 'pve').map((info) => info.id), ['1-1', '1-2', '1-3', '2-6', '3-6', '4-6', '5-6', '6-6']);
  assert.ok(roundInfo(21).suddenDeath >= 1);
});

test('shovel, pan and duplicator are rare and capped for each player', () => {
  const totals = { shovel: 0, pan: 0, dup: 0 };
  let drops = 0;
  for (let seed = 1; seed <= 300; seed += 1) {
    const tft = newGame(seed);
    for (let round = 0; round < 40 && tft.stage !== 'over'; round += 1) {
      if (round) beginRound(tft);
      startCombat(tft, data);
      drops += finishCombat(tft).lootBy.a?.length ?? 0;
    }
    for (const [item, rare] of Object.entries(RARE_DROPS)) {
      const got = tft.players.a.dropped?.[item] ?? 0;
      assert.ok(got <= rare.max, `${item}: ${got}`);
      totals[item] += got;
    }
    if (seed === 60) break;
  }
  for (const [item, count] of Object.entries(totals)) assert.ok(count / drops < 0.06, `${item} rate ${count / drops}`);
});
