// Computer opponents for every game mode. Pure decision functions: the server feeds them the room
// state and performs the returned action through the normal socket handlers, so a bot plays by
// exactly the same rules (and validation) as a person.
import { BENCH_CELLS, BENCH_SIZE, CELLS, boardCap, boardUnits, isSpecialItem, itemSlots, roundInfo } from './tft.js';

export const BOT_LEVELS = {
  easy: { label: 'Gà', think: [4500, 9500], act: [1400, 3000] },
  normal: { label: 'Bình thường', think: [2500, 6000], act: [900, 1800] },
  hard: { label: 'Thách đấu', think: [1500, 4000], act: [500, 1100] },
};

export const isBotLevel = (value) => typeof value === 'string' && Object.hasOwn(BOT_LEVELS, value);
export const botName = (level) => `Máy · ${BOT_LEVELS[level].label}`;
const between = (rand, [low, high]) => low + rand() * (high - low);
export const thinkDelay = (level, rand) => between(rand, BOT_LEVELS[level].think);
export const actionDelay = (level, rand) => between(rand, BOT_LEVELS[level].act);
const pickOne = (list, rand) => list[Math.floor(rand() * list.length)];

// ---------- Guessing games ----------

const signature = (clues) => clues.map((clue) => clue.status).join('|');

// entries: [{ championId, clues }] already seen about the answer. Returns the champion to guess.
export function chooseGuess({
  level, mode, candidates, metaOf, buildClues, entries, targetId, wrongGuesses = 0, revealed = 0, rand,
}) {
  if (!candidates.length) return null;
  if (mode === 'classic' || mode === 'random') {
    // A normal bot misreads a third of the clues; easy and hard are handled below.
    const usable = level === 'normal' ? entries.filter(() => rand() > 0.35) : entries;
    const consistent = candidates.filter((target) => usable.every((entry) => (
      signature(buildClues(metaOf(entry.championId), metaOf(target))) === signature(entry.clues))));
    const pool = consistent.length ? consistent : candidates;
    if (level === 'easy') return rand() < 0.75 ? pickOne(candidates, rand) : pickOne(pool, rand);
    if (level === 'normal' || pool.length <= 2) return pickOne(pool, rand);
    // hard: pick the guess that splits the remaining possibilities most evenly
    if (rand() < 0.2) return pickOne(pool, rand);
    const sample = pool.length > 12 ? Array.from({ length: 12 }, () => pickOne(pool, rand)) : pool;
    let best = sample[0];
    let bestCost = Infinity;
    for (const guess of sample) {
      const buckets = new Map();
      for (const target of pool) {
        const key = signature(buildClues(metaOf(guess), metaOf(target)));
        buckets.set(key, (buckets.get(key) ?? 0) + 1);
      }
      let cost = 0;
      for (const size of buckets.values()) cost += size * size;
      if (cost < bestCost) { bestCost = cost; best = guess; }
    }
    return best;
  }
  // emoji / splash / ability: the bot "recognises" the answer with a chance that grows with hints.
  const base = { easy: 0.03, normal: 0.09, hard: 0.2 }[level];
  const chance = Math.min(0.7, base + 0.02 * wrongGuesses + (mode === 'emoji' ? 0.05 * revealed : 0));
  if (targetId && candidates.includes(targetId) && rand() < chance) return targetId;
  const others = candidates.filter((id) => id !== targetId);
  return pickOne(others.length ? others : candidates, rand);
}

// ---------- BO5 draft ----------

const POSITION_LANE = { Top: 'top', Jungle: 'jungle', Mid: 'mid', Middle: 'mid', Bottom: 'bottom', Support: 'support' };
const LANE_LIST = ['top', 'jungle', 'mid', 'bottom', 'support'];
const lanesOf = (positions) => (positions ?? []).map((position) => POSITION_LANE[position]).filter(Boolean);

export function chooseDraft({ level, action, available, ownPicks, power, positionsOf, rand }) {
  if (!available.length) return null;
  if (level === 'easy') return pickOne(available, rand);
  const needed = new Set(LANE_LIST);
  for (const id of ownPicks) {
    const lane = lanesOf(positionsOf(id)).find((candidate) => needed.has(candidate));
    if (lane) needed.delete(lane);
  }
  const scored = available.map((id) => {
    const fits = lanesOf(positionsOf(id)).some((lane) => needed.has(lane));
    const noise = level === 'normal' ? 0.75 + rand() * 0.5 : 0.95 + rand() * 0.1;
    return { id, score: power(id) * noise * (action === 'pick' && !fits ? 0.6 : 1) };
  }).sort((first, second) => second.score - first.score);
  return scored[0].id;
}

// Easy bots wander off the recommended build; stronger ones keep it. Returns a loadout payload or null.
export function chooseLoadout({ level, picks, loadout, items, rand }) {
  if (level !== 'easy') return null;
  const pool = items.filter((item) => !item.boots).map((item) => String(item.id));
  const next = {};
  for (const id of picks) {
    const build = [...loadout.items[id]];
    for (const slot of [2, 4, 5]) {
      const choices = pool.filter((itemId) => !build.includes(itemId));
      build[slot] = pickOne(choices, rand);
    }
    next[id] = build;
  }
  return { lanes: loadout.lanes, items: next };
}

// ARAM: stronger bots spend their rerolls on the weakest champion of the roll.
export function chooseAramReroll({ level, roll, rerollsLeft, power }) {
  if (level === 'easy' || rerollsLeft <= 0) return null;
  const powers = roll.map((id) => power(id));
  const average = powers.reduce((sum, value) => sum + value, 0) / Math.max(1, powers.length);
  const worst = powers.indexOf(Math.min(...powers));
  const threshold = level === 'hard' ? 0.95 : 0.8;
  return powers[worst] < average * threshold ? worst : null;
}

// ---------- TFT ----------

const rowOf = (set, id) => {
  const traits = set.units[id].traits;
  return traits.includes('Tank') || traits.includes('Fighter') || traits.includes('Assassin') ? 'a' : 'b';
};
const ROW_ORDER = { a: ['a3', 'a2', 'a4', 'a1', 'a5'], b: ['b3', 'b2', 'b4', 'b1', 'b5', 'c3', 'c2', 'c4', 'c1', 'c5'] };

// Fairness with the humans sharing the pool: all bots together hold at most 3 of the 9 copies of a 5-cost
// champion (6 stay for people) - enough for one 2-star - and one bot buys only a few 5-costs a round.
// Only one bot collects a given champion, so the 3 copies are not scattered. An eliminated bot's copies go
// back to the pool.
export const BOT_FIVE_CAP = 3;
export const BOT_FIVE_PER_ROUND = { easy: 1, normal: 1, hard: 2 };

// Returns the next action for the plan phase, or null when the bot is done (it then readies up).
export function chooseTftAction(tft, scoreId, level, rand, memo) {
  const action = planAction(tft, scoreId, level, rand, memo);
  if (action?.type === 'buy' && tft.set.units[tft.players[scoreId].shop[action.slot - 1]]?.cost === 5) memo.fives = (memo.fives ?? 0) + 1;
  return action;
}

function planAction(tft, scoreId, level, rand, memo) {
  const player = tft.players[scoreId];
  const { set } = tft;
  memo.actions = (memo.actions ?? 0) + 1;
  // In Rich both real bots chase expensive champions: the challenger rushes level 9, the normal bot climbs steadily.
  const rush = level !== 'easy' && tft.rich;
  if (memo.actions > (rush ? 80 : level === 'normal' ? 40 : 30)) return null;
  const stage = Number(roundInfo(tft.round).id[0]);
  const taken = new Set(player.units.map((unit) => unit.pos));
  const board = boardUnits(player);
  const bench = player.units.filter((unit) => BENCH_CELLS.includes(unit.pos));
  const boardSlots = boardCap(player) - board.length;
  const hasSpace = boardSlots > 0 || BENCH_CELLS.some((cell) => !taken.has(cell));
  const cost = (id) => set.units[id].cost;
  const heldByBots = (id) => (memo.botIds ?? [scoreId]).reduce((sum, botId) => sum
    + (tft.players[botId]?.units ?? []).reduce((copies, unit) => copies + (unit.id === id ? 3 ** (unit.star - 1) : 0), 0), 0);
  const mayTake = (id) => {
    const own = player.units.reduce((copies, unit) => copies + (unit.id === id ? 3 ** (unit.star - 1) : 0), 0);
    return heldByBots(id) === own && own < BOT_FIVE_CAP; // no other bot is collecting it, and there is room
  };
  const shop = player.shop.map((id, index) => ({ id, slot: index + 1 })).filter((entry) => entry.id
    && (cost(entry.id) < 5 || (mayTake(entry.id) && (memo.fives ?? 0) < BOT_FIVE_PER_ROUND[level])));

  const gearIndex = player.items.findIndex((item) => !isSpecialItem(item)) + 1;
  const dupIndex = player.items.indexOf('dup') + 1;
  const shovelIndex = player.items.indexOf('shovel') + 1;
  const shovelHost = () => player.units.find((unit) => unit.items.length < itemSlots(unit));
  const copyBest = () => {
    // a duplicator must not take the bots past their share of a 5-cost either
    const best = player.units.filter((unit) => cost(unit.id) < 5 || mayTake(unit.id))
      .sort((first, second) => cost(second.id) * second.star - cost(first.id) * first.star)[0];
    return best ? { type: 'item', item: dupIndex, target: best.pos } : null;
  };

  if (level === 'easy') {
    if (shovelIndex && shovelHost()) return { type: 'item', item: shovelIndex, target: shovelHost().pos };
    if (dupIndex && hasSpace && rand() < 0.5 && copyBest()) return copyBest();
    if (gearIndex && rand() < 0.35) {
      const open = player.units.filter((unit) => unit.items.length < itemSlots(unit));
      if (open.length) return { type: 'item', item: gearIndex, target: pickOne(open, rand).pos };
    }
    const affordable = shop.filter((entry) => cost(entry.id) <= player.gold);
    if (affordable.length && hasSpace && rand() < 0.7) return { type: 'buy', slot: pickOne(affordable, rand).slot };
    if (player.gold >= 20 && player.level < 9 && rand() < 0.15) return { type: 'xp' };
    return null;
  }

  // equip every item on the units that matter most
  if (shovelIndex && shovelHost()) return { type: 'item', item: shovelIndex, target: shovelHost().pos };
  if (dupIndex && hasSpace && copyBest()) return copyBest();
  const panIndex = player.items.indexOf('pan') + 1;
  if (panIndex) {
    const full = player.units.find((unit) => !unit.pans && unit.items.length >= 3);
    if (full) return { type: 'item', item: panIndex, target: full.pos };
  }
  const emblemIndex = player.items.findIndex((item) => String(item).startsWith('emb:')) + 1;
  if (emblemIndex) {
    const trait = player.items[emblemIndex - 1].slice(4);
    const host = boardUnits(player).find((unit) => unit.items.length < itemSlots(unit) && !(set.units[unit.id].traits.includes(trait)) && !unit.items.includes(player.items[emblemIndex - 1]));
    if (host) return { type: 'item', item: emblemIndex, target: host.pos };
  }
  if (gearIndex) {
    const open = player.units.filter((unit) => unit.items.length < itemSlots(unit))
      .sort((first, second) => (CELLS.includes(second.pos) ? 1 : 0) - (CELLS.includes(first.pos) ? 1 : 0)
        || cost(second.id) - cost(first.id) || first.items.length - second.items.length);
    if (open.length) return { type: 'item', item: gearIndex, target: open[0].pos };
  }
  // fill the board from the bench, front/back by role
  if (boardSlots > 0 && bench.length) {
    const unit = [...bench].sort((first, second) => cost(second.id) * second.star - cost(first.id) * first.star)[0];
    const row = rowOf(set, unit.id);
    const cell = [...ROW_ORDER[row], ...ROW_ORDER[row === 'a' ? 'b' : 'a']].find((candidate) => !taken.has(candidate));
    if (cell) return { type: 'move', from: unit.pos, to: cell };
  }
  // swap a clearly better champion from the bench onto a full board
  const worth = (unit) => cost(unit.id) ** 2 * [0, 1, 2.6, 7][unit.star];
  if (!rush && boardSlots <= 0) {
    const weakest = [...board].sort((first, second) => worth(first) - worth(second))[0];
    const onBoard = new Set(board.map((unit) => unit.id));
    const upgrade = [...bench].sort((first, second) => worth(second) - worth(first)).find((unit) => !onBoard.has(unit.id));
    if (weakest && upgrade && worth(upgrade) > worth(weakest) * 1.5) return { type: 'move', from: upgrade.pos, to: weakest.pos };
  }
  {
    // line units up: tanks and fighters in front, damage dealers behind
    for (const unit of board) {
      const want = rowOf(set, unit.id);
      if (unit.pos[0] === want || (want === 'b' && unit.pos[0] === 'c')) continue;
      const cell = ROW_ORDER[want].find((candidate) => !taken.has(candidate));
      if (cell) return { type: 'move', from: unit.pos, to: cell };
    }
  }

  if (rush) return richChallengerAction({
    tft, player, board, bench, hasSpace, boardSlots, shop, cost, memo,
    // the challenger goes straight to 9; the normal bot reaches it around round 8 and digs less
    targetLevel: level === 'hard' ? 9 : Math.min(9, 4 + Math.floor(tft.round * 0.7)), maxRerolls: level === 'hard' ? 12 : 3,
  });

  const counts = {};
  for (const unit of board) for (const trait of set.units[unit.id].traits) counts[trait] = (counts[trait] ?? 0) + 1;
  const reserve = stage === 2 ? (level === 'hard' ? 20 : 10) : stage === 3 && level === 'hard' ? 10 : 0;
  const scoreOf = (id) => {
    const owned = player.units.filter((unit) => unit.id === id && unit.star === 1).length;
    const synergy = set.units[id].traits.reduce((sum, trait) => sum + (counts[trait] ? 1 : 0), 0);
    return (owned >= 2 ? 100 : owned === 1 ? 30 : 0) + synergy * 8 + cost(id) * 3 + rand() * 4;
  };
  const wanted = shop
    .filter((entry) => cost(entry.id) <= player.gold)
    .map((entry) => ({ ...entry, score: scoreOf(entry.id), merge: player.units.filter((unit) => unit.id === entry.id && unit.star === 1).length >= 2 }))
    .filter((entry) => entry.score >= 14 && (hasSpace || entry.merge))
    .filter((entry) => entry.merge || player.gold - cost(entry.id) >= reserve)
    .sort((first, second) => second.score - first.score);
  if (wanted.length) return { type: 'buy', slot: wanted[0].slot };

  const targetLevel = level === 'hard' ? Math.min(9, 3 + Math.floor(tft.round / 3)) : Math.min(9, 3 + Math.floor(tft.round / 4));
  if (player.level < targetLevel && player.gold - 4 >= reserve && stage >= 1) return { type: 'xp' };
  if (player.gold - 2 >= reserve + 10 && (memo.rerolls ?? 0) < (level === 'hard' ? 3 : 1) && player.level >= (level === 'hard' ? 4 : 5)) {
    memo.rerolls = (memo.rerolls ?? 0) + 1;
    return { type: 'roll' };
  }
  // a full bench of junk: sell the cheapest single copy to make room
  if (!hasSpace && bench.length) {
    const junk = [...bench].sort((first, second) => cost(first.id) * first.star - cost(second.id) * second.star)[0];
    if (junk.star === 1) return { type: 'sell', target: junk.pos };
  }
  return null;
}

// Level 9 first, then dig for 5-cost champions and keep swapping the weakest board unit out for them.
function richChallengerAction({ tft, player, board, bench, hasSpace, boardSlots, shop, cost, memo, targetLevel, maxRerolls }) {
  if (player.level < targetLevel && player.gold >= 4) return { type: 'xp', times: targetLevel === 9 && maxRerolls > 3 ? Math.floor(player.gold / 4) : 1 };
  const worth = (unit) => cost(unit.id) ** 2 * [0, 1, 2.6, 7][unit.star];
  const weakest = [...board].sort((first, second) => worth(first) - worth(second))[0];
  const strongest = [...bench].sort((first, second) => worth(second) - worth(first))[0];
  const onBoard = new Set(board.map((unit) => unit.id));
  // a second copy on the board adds no trait, so only swap in champions the board does not have yet
  const upgrade = [...bench].sort((first, second) => worth(second) - worth(first)).find((unit) => !onBoard.has(unit.id));
  if (boardSlots <= 0 && weakest && upgrade && worth(upgrade) > worth(weakest)) return { type: 'move', from: upgrade.pos, to: weakest.pos };

  const copies = (id) => player.units.filter((unit) => unit.id === id && unit.star === 1).length;
  const wanted = shop
    .filter((entry) => cost(entry.id) <= player.gold)
    .map((entry) => ({ ...entry, merge: copies(entry.id) >= 2, owned: player.units.some((unit) => unit.id === entry.id) }))
    // 5-costs always; 4-costs as pairs or to complete the board; anything while the board has holes
    .filter((entry) => (entry.merge || hasSpace)
      && (cost(entry.id) === 5 || (cost(entry.id) === 4 && (entry.owned || player.units.length < 12)) || entry.merge
        || (boardSlots > 0 && !strongest)))
    .sort((first, second) => Number(second.merge) - Number(first.merge) || cost(second.id) - cost(first.id));
  if (wanted.length) return { type: 'buy', slot: wanted[0].slot };

  if (!hasSpace && bench.length) {
    const junk = [...bench].sort((first, second) => worth(first) - worth(second))[0];
    if (cost(junk.id) < 5) return { type: 'sell', target: junk.pos };
  }
  if (player.level >= targetLevel && player.gold >= 12 && (memo.rerolls ?? 0) < maxRerolls && tft.round > 0) {
    memo.rerolls = (memo.rerolls ?? 0) + 1;
    return { type: 'roll' };
  }
  return null;
}

export function chooseTftInit(tft, level, rand) {
  const count = tft.init.options.length;
  return level === 'easy' ? 1 : 1 + Math.floor(rand() * count);
}
