// TFT 1v1 rules: shared pool, shop, economy, star merging, traits and a tick-based combat simulation.
// Everything here is plain data in / data out so the server stays thin and the rules can be tested.
import { championState, combatProfile } from './battle.js';

export const MAX_HP = 70;
export const BENCH_SIZE = 9;
export const MAX_LEVEL = 9;
export const MAX_ITEMS_PER_UNIT = 3;
export const REROLL_COST = 2;
export const XP_COST = 4;
export const XP_PER_BUY = 4;
export const AUTO_XP = 2;
export const POOL_COPIES = { 1: 30, 2: 25, 3: 18, 4: 10, 5: 9 };
export const SHOP_ODDS = {
  1: [100, 0, 0, 0, 0],
  2: [100, 0, 0, 0, 0],
  3: [75, 25, 0, 0, 0],
  4: [55, 30, 15, 0, 0],
  5: [45, 33, 20, 2, 0],
  6: [30, 40, 25, 5, 0],
  7: [16, 30, 43, 10, 1],
  8: [15, 20, 32, 30, 3],
  9: [9, 15, 30, 32, 14],
};
// XP needed to leave a level.
export const XP_TO_NEXT = { 2: 2, 3: 6, 4: 10, 5: 16, 6: 24, 7: 32, 8: 48 };
export const START_GOLD = 10;
// TFT Rich: 200 starting gold, at least 20 gold every round, and fights only cost 1-5 health (35 hp pool).
export const RICH = { startGold: 200, minIncome: 20, maxHp: 35, minDamage: 1, maxDamage: 5 };
export const DUPLICATOR = 'dup'; // special loot: copies a champion
export const SHOVEL = 'shovel'; // special loot: while a champion holds it the team gets +1 board slot (luck: 0-2 per player a game)
export const shovelsOn = (player) => player.units.reduce((sum, unit) => sum + unit.items.filter((item) => item === SHOVEL).length, 0);
export const hasThirdRow = (player) => shovelsOn(player) > 0;
export const boardCap = (player) => Math.min(CELLS.length, player.level + shovelsOn(player));
export const PAN = 'pan'; // special loot: +1 item slot on a champion (once per champion)
export const EMBLEM = 'emb:'; // special loot 'emb:<Trait>': gives the champion that trait, uses an item slot
export const itemSlots = (unit) => MAX_ITEMS_PER_UNIT + (unit.pans ?? 0);
export const isSpecialItem = (id) => id === DUPLICATOR || id === PAN || id === SHOVEL || String(id).startsWith(EMBLEM);
export const ROWS = ['a', 'b', 'c']; // a = front line, b/c = back lines; row c only opens while a shovel is equipped
export const COLUMNS = 5;
export const CELLS = ROWS.flatMap((row) => Array.from({ length: COLUMNS }, (_, index) => `${row}${index + 1}`));
export const BENCH_CELLS = Array.from({ length: BENCH_SIZE }, (_, index) => `z${index + 1}`);

// Like TFT: stage 1 is three monster rounds, and every later stage is five fights against players followed by a
// monster round. From stage 5 on the game is in sudden death (heavier damage) and keeps the same pattern.
export const SCHEDULE = [
  ...['1-1', '1-2', '1-3'].map((id, index) => ({ id, type: 'pve', plan: 15, loot: index === 2 ? 2 : 1 })),
  ...[2, 3, 4].flatMap((stage) => [
    ...[1, 2, 3, 4, 5].map((n) => ({ id: `${stage}-${n}`, type: 'pvp', plan: 25 })),
    { id: `${stage}-6`, type: 'pve', plan: 25, loot: 2 },
  ]),
];


export const TRAIT_EFFECTS = {
  // region traits
  Demacia: { at: [2, 4, 6], scope: 'team', eff: [{ hp: 0.1 }, { hp: 0.22 }, { hp: 0.38 }], text: ['+10% hp', '+22% hp', '+38% hp'] },
  Noxus: { at: [2, 4, 6], scope: 'members', eff: [{ dmg: 0.15 }, { dmg: 0.3 }, { dmg: 0.55 }], text: ['+15% dmg', '+30% dmg', '+55% dmg'] },
  Ionia: { at: [2, 4, 6], scope: 'members', eff: [{ spellRate: 0.2 }, { spellRate: 0.4 }, { spellRate: 0.7 }], text: ['skill cd -17%', 'skill cd -29%', 'skill cd -41%'] },
  Freljord: { at: [2, 4, 6], scope: 'members', eff: [{ hp: 0.2 }, { hp: 0.4 }, { hp: 0.7 }], text: ['+20% hp', '+40% hp', '+70% hp'] },
  Zaun: { at: [2, 4, 6], scope: 'team', eff: [{ dmg: 0.08 }, { dmg: 0.18 }, { dmg: 0.3 }], text: ['+8% dmg', '+18% dmg', '+30% dmg'] },
  'Shadow-isles': { at: [2, 4, 6], scope: 'members', eff: [{ resist: 0.25 }, { resist: 0.5 }, { resist: 0.85 }], text: ['+25% resist', '+50% resist', '+85% resist'] },
  Piltover: { at: [2, 4, 6], scope: 'members', eff: [{ spell: 0.2 }, { spell: 0.4 }, { spell: 0.65 }], text: ['+20% skill', '+40% skill', '+65% skill'] },
  Void: { at: [2, 4, 6], scope: 'members', eff: [{ pen: 0.15 }, { pen: 0.3 }, { pen: 0.5 }], text: ['pen 15%', 'pen 30%', 'pen 50%'] },
  // class traits
  Fighter: { at: [2, 4, 6], scope: 'members', eff: [{ hp: 0.15 }, { hp: 0.35 }, { hp: 0.6 }], text: ['+15% hp', '+35% hp', '+60% hp'] },
  Tank: { at: [2, 4], scope: 'members', eff: [{ resist: 0.35 }, { resist: 0.8 }], text: ['+35% resist', '+80% resist'] },
  Mage: { at: [2, 4, 6], scope: 'members', eff: [{ spell: 0.3 }, { spell: 0.6 }, { spell: 1 }], text: ['+30% skill', '+60% skill', '+100% skill'] },
  Marksman: { at: [2, 4], scope: 'members', eff: [{ dmg: 0.18 }, { dmg: 0.4 }], text: ['+18% dmg', '+40% dmg'] },
  Assassin: { at: [2, 4], scope: 'members', eff: [{ dmg: 0.2 }, { dmg: 0.45 }], text: ['+20% dmg', '+45% dmg'] },
  Support: { at: [2, 4], scope: 'team', eff: [{ hp: 0.12 }, { hp: 0.28 }], text: ['+12% hp', '+28% hp'] },
};

// ---------- Set ----------

// champions: the catalogue (id, name, tags, metadata); setData: data/tft-set.json; items: combat items.
export function buildSet(champions, setData, combatItems) {
  const byId = new Map(champions.map((champion) => [champion.id, champion]));
  const units = {};
  for (const [id, cost] of setData.champions) {
    const champion = byId.get(id);
    if (!champion) continue;
    const region = champion.metadata?.regions?.[0] ?? 'Runeterra';
    const traits = [region, ...(champion.tags ?? []).slice(0, 2)].filter((trait) => TRAIT_EFFECTS[trait]);
    units[id] = { id, name: champion.name, cost, traits: [...new Set(traits)] };
  }
  const loot = combatItems
    .filter((item) => !item.boots && ['ad', 'ap', 'tank'].includes(item.category))
    .map((item) => String(item.id));
  return { units, ids: Object.keys(units), loot, name: setData.name };
}

// ---------- Random ----------

export function seededRandom(seed) {
  let a = 2166136261;
  for (let index = 0; index < String(seed).length; index += 1) {
    a ^= String(seed).charCodeAt(index);
    a = Math.imul(a, 16777619);
  }
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pickOne = (list, rand) => list[Math.floor(rand() * list.length)];

// ---------- State ----------

// TFT Rich lobbies: the hp pool grows with the number of players.
export const MAX_LOBBY = 8;
export const richHp = (count) => (count >= 7 ? 50 : count >= 5 ? 40 : RICH.maxHp);

export function createTft(set, scoreIds, rand = Math.random, options = {}) {
  const rich = Boolean(options.rich);
  const pool = Object.fromEntries(set.ids.map((id) => [id, POOL_COPIES[set.units[id].cost]]));
  const players = {};
  for (const scoreId of scoreIds) {
    players[scoreId] = {
      hp: rich ? richHp(scoreIds.length) : MAX_HP, maxHp: rich ? richHp(scoreIds.length) : MAX_HP, gold: rich ? RICH.startGold : START_GOLD, xp: 0, level: 2, shop: Array(5).fill(null), locked: false, units: [], items: [],
      streak: 0, ready: false, nextUid: 1, last: null, out: false, met: [],
    };
  }
  return { set, pool, players, rich, scoreIds: [...scoreIds], pairs: [], placements: [], round: -1, stage: 'init', rand, init: null, combat: null, over: null };
}

export function roundInfo(round) {
  if (SCHEDULE[round]) return SCHEDULE[round];
  const past = round - SCHEDULE.length;
  const id = `${5 + Math.floor(past / 6)}-${(past % 6) + 1}`;
  if (past % 6 === 5) return { id, type: 'pve', plan: 20, loot: 2 };
  return { id, type: 'pvp', plan: 20, suddenDeath: past - Math.floor(past / 6) + 1 };
}

export const aliveIds = (tft) => tft.scoreIds.filter((scoreId) => !tft.players[scoreId].out);

const shuffled = (list, rand) => {
  const copy = [...list];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const other = Math.floor(rand() * (index + 1));
    [copy[index], copy[other]] = [copy[other], copy[index]];
  }
  return copy;
};

// How many recent opponents to avoid: 4 in a full lobby, narrowing as players drop, none for the last three.
export const avoidWindow = (alive) => Math.min(4, Math.max(0, alive - 3));

// Pairs the living players. With an odd number, one of them fights a ghost: a copy of another board whose
// owner neither gains nor loses anything from that fight.
export function makePairs(tft) {
  const alive = aliveIds(tft);
  const order = (first, second) => (tft.scoreIds.indexOf(first) < tft.scoreIds.indexOf(second) ? [first, second] : [second, first]);
  for (let window = avoidWindow(alive.length); window >= 0; window -= 1) {
    const recent = (first, second) => window > 0 && (tft.players[first].met.slice(-window).includes(second) || tft.players[second].met.slice(-window).includes(first));
    for (let attempt = 0; attempt < 60; attempt += 1) {
      const queue = shuffled(alive, tft.rand);
      const pairs = [];
      let ok = true;
      while (queue.length >= 2 && ok) {
        const first = queue.shift();
        const index = queue.findIndex((second) => !recent(first, second));
        if (index < 0) ok = false;
        else {
          const [a, b] = order(first, queue.splice(index, 1)[0]);
          pairs.push({ a, b, ghost: false });
        }
      }
      if (!ok) continue;
      if (queue.length) {
        const others = alive.filter((scoreId) => scoreId !== queue[0]);
        const fresh = others.filter((scoreId) => !recent(queue[0], scoreId));
        const pool = fresh.length ? fresh : others;
        pairs.push({ a: queue[0], b: pool[Math.floor(tft.rand() * pool.length)], ghost: true });
      }
      return pairs;
    }
  }
  return [];
}

export const opponentOf = (tft, scoreId) => {
  for (const pair of tft.pairs) {
    if (pair.a === scoreId) return { scoreId: pair.b, ghost: pair.ghost };
    if (pair.b === scoreId && !pair.ghost) return { scoreId: pair.a, ghost: false };
  }
  return null;
};

export function startInit(tft) {
  const options = [];
  const ones = tft.set.ids.filter((id) => tft.set.units[id].cost === 1);
  const picked = new Set();
  const count = Math.min(10, Math.max(4, tft.scoreIds.length + 2));
  while (options.length < count && picked.size < ones.length) {
    const id = pickOne(ones, tft.rand);
    if (picked.has(id)) continue;
    picked.add(id);
    options.push({ id, item: pickOne(tft.set.loot, tft.rand) });
  }
  const order = shuffled(tft.scoreIds, tft.rand);
  tft.init = { options, order, turn: 0 };
}

export const initPicker = (tft) => tft.init?.order[tft.init.turn] ?? null;

export function pickInit(tft, scoreId, index) {
  if (tft.stage !== 'init' || initPicker(tft) !== scoreId) return fail('Chưa đến lượt chọn của bạn.');
  const option = tft.init.options[index];
  if (!option) return fail('Lựa chọn không hợp lệ.');
  tft.init.options.splice(index, 1);
  tft.init.turn += 1;
  const player = tft.players[scoreId];
  tft.pool[option.id] -= 1;
  const unit = newUnit(tft, player, option.id, 'b3');
  unit.items.push(option.item);
  return { ok: true, message: `picked ${tft.set.units[option.id].name} + ${option.item}`, done: tft.init.turn >= tft.init.order.length };
}

const fail = (error) => ({ ok: false, error });

function newUnit(tft, player, id, pos) {
  const unit = { uid: player.nextUid, id, star: 1, items: [], pos: freeCell(player, pos) ?? 'tmp' };
  player.nextUid += 1;
  player.units.push(unit);
  return unit;
}

const boardOrder = (player) => [
  'b3', 'b2', 'b4', 'b1', 'b5', 'a3', 'a2', 'a4', 'a1', 'a5',
  ...(hasThirdRow(player) ? ['c3', 'c2', 'c4', 'c1', 'c5'] : []),
];

// After a shovel (or a champion) leaves: row c closes and the board shrinks back to its cap; extras go to the bench.
export function fixPlacement(player) {
  const taken = () => new Set(player.units.map((unit) => unit.pos));
  const move = (unit) => {
    const cell = BENCH_CELLS.find((candidate) => !taken().has(candidate));
    if (cell) unit.pos = cell;
  };
  if (!hasThirdRow(player)) for (const unit of player.units.filter((candidate) => candidate.pos[0] === 'c')) move(unit);
  const board = boardUnits(player);
  while (board.length > boardCap(player)) move(board.pop());
}

function freeCell(player, preferred) {
  const taken = new Set(player.units.map((unit) => unit.pos));
  if (preferred && !taken.has(preferred)) return preferred;
  const boardCount = player.units.filter((unit) => CELLS.includes(unit.pos)).length;
  if (boardCount < boardCap(player)) {
    const cell = boardOrder(player).find((candidate) => !taken.has(candidate));
    if (cell) return cell;
  }
  return BENCH_CELLS.find((cell) => !taken.has(cell)) ?? null;
}

// ---------- Rounds ----------

export function incomeFor(player, info, rich = false) {
  const base = rich ? RICH.minIncome : info.id.startsWith('1-') ? 5 : 8;
  const interest = Math.min(3, Math.floor(player.gold / 10));
  const run = Math.abs(player.streak);
  const streak = run >= 5 ? 3 : run >= 4 ? 2 : run >= 2 ? 1 : 0;
  return { base, interest, streak, total: base + interest + streak };
}

export function beginRound(tft) {
  tft.round += 1;
  const info = roundInfo(tft.round);
  tft.stage = 'plan';
  tft.combat = null;
  tft.pairs = info.type === 'pvp' ? makePairs(tft) : [];
  for (const scoreId of aliveIds(tft)) {
    const player = tft.players[scoreId];
    player.ready = false;
    if (tft.round > 0) {
      const income = incomeFor(player, info, tft.rich);
      player.gold += income.total;
      player.income = income;
      addXp(player, AUTO_XP);
    } else {
      player.income = null;
      addXp(player, 0);
    }
    if (!player.locked || player.shop.every((slot) => !slot)) refreshShop(tft, player);
    player.locked = false;
  }
  return info;
}

function addXp(player, amount) {
  player.xp += amount;
  while (player.level < MAX_LEVEL && player.xp >= XP_TO_NEXT[player.level]) {
    player.xp -= XP_TO_NEXT[player.level];
    player.level += 1;
  }
  if (player.level >= MAX_LEVEL) player.xp = 0;
}

// One shop champion of the wanted cost. When that tier is empty it falls back to cheaper tiers, then dearer ones.
function rollChampion(tft, wanted) {
  const order = [...Array.from({ length: wanted }, (_, index) => wanted - index), ...Array.from({ length: 5 - wanted }, (_, index) => wanted + 1 + index)];
  for (const attempt of order) {
    const candidates = tft.set.ids.filter((id) => tft.set.units[id].cost === attempt && tft.pool[id] > 0);
    if (!candidates.length) continue;
    const total = candidates.reduce((sum, id) => sum + tft.pool[id], 0);
    let pick = tft.rand() * total;
    for (const id of candidates) {
      pick -= tft.pool[id];
      if (pick < 0) return id;
    }
    return candidates.at(-1);
  }
  return null;
}

export function refreshShop(tft, player) {
  const odds = SHOP_ODDS[player.level];
  player.shop = Array.from({ length: 5 }, () => {
    let roll = tft.rand() * 100;
    let cost = 1;
    for (let index = 0; index < odds.length; index += 1) {
      roll -= odds[index];
      if (roll < 0) { cost = index + 1; break; }
    }
    return rollChampion(tft, cost);
  });
}

// A champion whose last copy was just taken disappears from both shops and is replaced by another one of the same tier.
function refillDepleted(tft) {
  for (const scoreId of aliveIds(tft)) {
    const player = tft.players[scoreId];
    player.shop = player.shop.map((id) => (id && tft.pool[id] <= 0 ? rollChampion(tft, tft.set.units[id].cost) : id));
  }
}

// ---------- Player actions (plan phase) ----------

const sellValue = (set, unit) => {
  const cost = set.units[unit.id].cost;
  return unit.star === 1 ? cost : cost * 3 ** (unit.star - 1) - 1;
};

export const boardUnits = (player) => player.units.filter((unit) => CELLS.includes(unit.pos));

function mergeAll(tft, player) {
  let merged = true;
  const messages = [];
  while (merged) {
    merged = false;
    for (const id of new Set(player.units.map((unit) => unit.id))) {
      for (const star of [1, 2]) {
        const group = player.units.filter((unit) => unit.id === id && unit.star === star);
        if (group.length < 3) continue;
        const rank = (unit) => (CELLS.includes(unit.pos) ? 2 : unit.pos === 'tmp' ? 0 : 1);
        const keep = group.sort((first, second) => rank(second) - rank(first))[0];
        const rest = group.filter((unit) => unit !== keep).slice(0, 2);
        for (const unit of rest) {
          for (const item of unit.items) {
            if (keep.items.length < itemSlots(keep)) keep.items.push(item);
            else player.items.push(item);
          }
          if (unit.pans) {
            if (!keep.pans) keep.pans = 1;
            else player.items.push(PAN);
          }
          player.units.splice(player.units.indexOf(unit), 1);
        }
        keep.star += 1;
        messages.push(`merged: ${tft.set.units[id].name} ×3 → ${tft.set.units[id].name} ${keep.star}`);
        merged = true;
        break;
      }
      if (merged) break;
    }
  }
  return messages;
}

const findUnit = (player, ref) => {
  if (ref == null) return null;
  const text = String(ref).toLowerCase();
  return player.units.find((unit) => unit.pos === text) ?? player.units.find((unit) => unit.uid === Number(text)) ?? null;
};

export function act(tft, scoreId, action) {
  const player = tft.players[scoreId];
  if (!player) return fail('Không tìm thấy người chơi.');
  if (player.out) return fail('Bạn đã bị loại.');
  if (tft.stage !== 'plan') return fail('Chỉ thao tác được trong pha chuẩn bị.');
  switch (action?.type) {
    case 'buy': {
      const slot = Number(action.slot) - 1;
      const id = player.shop[slot];
      if (!id) return fail('Ô shop trống.');
      const info = tft.set.units[id];
      if (player.gold < info.cost) return fail(`Không đủ vàng (cần ${info.cost}).`);
      if (tft.pool[id] <= 0) { refillDepleted(tft); return fail('Tướng này đã hết trong kho chung, shop đã đổi sang tướng khác.'); }
      const hasRoom = player.units.length < CELLS.length + BENCH_SIZE && freeCell(player) !== null;
      const willMerge = player.units.filter((unit) => unit.id === id && unit.star === 1).length >= 2;
      if (!hasRoom && !willMerge) return fail('Hàng chờ đã đầy.');
      player.gold -= info.cost;
      tft.pool[id] -= 1;
      player.shop[slot] = null;
      refillDepleted(tft);
      const unit = newUnit(tft, player, id, null);
      const messages = mergeAll(tft, player);
      return { ok: true, message: `bought ${info.name} (-${info.cost})`, extra: messages };
    }
    case 'roll': {
      if (player.gold < REROLL_COST) return fail('Không đủ vàng để làm mới.');
      player.gold -= REROLL_COST;
      player.locked = false;
      refreshShop(tft, player);
      return { ok: true, message: 'shop refreshed (-2)' };
    }
    case 'xp': {
      if (player.level >= MAX_LEVEL) return fail('Đã đạt cấp tối đa.');
      if (player.gold < XP_COST) return fail(`Không đủ vàng (cần ${XP_COST}).`);
      // `times` buys several packs in one go (used by bots), never past the gold or the level cap
      let times = Math.max(1, Math.floor(Number(action.times) || 1));
      do {
        player.gold -= XP_COST;
        addXp(player, XP_PER_BUY);
        times -= 1;
      } while (times > 0 && player.gold >= XP_COST && player.level < MAX_LEVEL);
      return { ok: true, message: `level ${player.level} (+${XP_PER_BUY}xp)` };
    }
    case 'lock':
      player.locked = !player.locked;
      return { ok: true, message: player.locked ? 'shop locked' : 'shop unlocked' };
    case 'sell': {
      const unit = findUnit(player, action.target);
      if (!unit) return fail('Không có tướng ở vị trí này.');
      const value = sellValue(tft.set, unit);
      player.gold += value;
      tft.pool[unit.id] += 3 ** (unit.star - 1);
      player.items.push(...unit.items);
      if (unit.pans) player.items.push(PAN);
      player.units.splice(player.units.indexOf(unit), 1);
      fixPlacement(player);
      return { ok: true, message: `sold ${tft.set.units[unit.id].name} (+${value})` };
    }
    case 'move': {
      const from = String(action.from ?? '').toLowerCase();
      const to = String(action.to ?? '').toLowerCase();
      if (![...CELLS, ...BENCH_CELLS].includes(from) || ![...CELLS, ...BENCH_CELLS].includes(to)) return fail('Vị trí không hợp lệ (a1–b5, c1–c5 khi có xẻng, z1–z9).');
      if (to[0] === 'c' && !hasThirdRow(player)) return fail('Hàng c chỉ mở khi có xẻng gắn trên tướng.');
      const unit = findUnit(player, from);
      if (!unit) return fail('Ô nguồn đang trống.');
      const other = findUnit(player, to);
      if (!CELLS.includes(unit.pos) && CELLS.includes(to) && !other && boardUnits(player).length + 1 > boardCap(player)) {
        return fail(`Chỉ được đặt tối đa ${boardCap(player)} tướng trên bàn.`);
      }
      if (other) other.pos = unit.pos;
      unit.pos = to;
      return { ok: true, message: `moved ${tft.set.units[unit.id].name} → ${to}` };
    }
    case 'item': {
      const index = Number(action.item) - 1;
      const itemId = player.items[index];
      if (!itemId) return fail('Không có trang bị này.');
      const unit = findUnit(player, action.target);
      if (!unit) return fail('Không có tướng ở vị trí này.');
      if (itemId === DUPLICATOR) {
        if (player.units.length >= CELLS.length + BENCH_SIZE || freeCell(player) === null) return fail('Hàng chờ đã đầy, không thể nhân bản.');
        // a duplicator is outside the shared pool: it works even when every copy is taken
        tft.pool[unit.id] = Math.max(0, tft.pool[unit.id] - 1);
        refillDepleted(tft);
        newUnit(tft, player, unit.id);
        player.items.splice(index, 1);
        const merged = mergeAll(tft, player);
        return { ok: true, message: `duplicated ${tft.set.units[unit.id].name}${merged.length ? ` · ${merged.join(' ')}` : ''}` };
      }
      if (itemId === PAN) {
        if (unit.pans) return fail('Tướng này đã có chảo rồi.');
        unit.pans = 1;
        player.items.splice(index, 1);
        return { ok: true, message: `pan → ${tft.set.units[unit.id].name}: ${itemSlots(unit)} item slots` };
      }
      if (itemId.startsWith(EMBLEM) && unitTraits(tft, unit).includes(itemId.slice(EMBLEM.length))) return fail('Tướng này đã có hệ đó rồi.');
      if (unit.items.length >= itemSlots(unit)) return fail(`Tướng đã đủ ${itemSlots(unit)} trang bị.`);
      unit.items.push(itemId);
      player.items.splice(index, 1);
      return { ok: true, message: `equipped ${itemId} → ${tft.set.units[unit.id].name}` };
    }
    case 'strip': {
      const unit = findUnit(player, action.target);
      if (!unit) return fail('Không có tướng ở vị trí này.');
      if (!unit.items.length) return fail('Tướng này không có trang bị.');
      const count = unit.items.length;
      player.items.push(...unit.items);
      unit.items = [];
      fixPlacement(player);
      return { ok: true, message: `removed ${count} item(s) from ${tft.set.units[unit.id].name}` };
    }
    case 'ready':
      player.ready = !player.ready;
      return { ok: true, message: player.ready ? 'ready' : 'not ready', ready: player.ready };
    default:
      return fail('Lệnh không hợp lệ.');
  }
}

// Fill empty board slots from the bench and drop extras, so an idle player still fields a team.
export function autoArrange(player) {
  const taken = () => new Set(player.units.map((unit) => unit.pos));
  const board = boardUnits(player);
  fixPlacement(player);
  board.length = 0;
  board.push(...boardUnits(player));
  for (const unit of player.units.filter((candidate) => BENCH_CELLS.includes(candidate.pos))) {
    if (boardUnits(player).length >= boardCap(player)) break;
    const cell = boardOrder(player).find((candidate) => !taken().has(candidate));
    if (cell) unit.pos = cell;
  }
}

// ---------- Traits ----------

export function traitCounts(tft, player) {
  const counts = {};
  const seen = new Set();
  for (const unit of boardUnits(player)) {
    if (seen.has(unit.id)) continue;
    seen.add(unit.id);
    for (const trait of unitTraits(tft, unit)) counts[trait] = (counts[trait] ?? 0) + 1;
  }
  return counts;
}

export const unitTraits = (tft, unit) => [...new Set([
  ...tft.set.units[unit.id].traits,
  ...unit.items.filter((item) => String(item).startsWith(EMBLEM)).map((item) => String(item).slice(EMBLEM.length)),
])];

export function activeTraits(tft, player) {
  return Object.entries(traitCounts(tft, player))
    .map(([name, count]) => {
      const def = TRAIT_EFFECTS[name];
      const tier = def.at.filter((need) => count >= need).length;
      return { name, count, tier, at: def.at, text: tier ? def.text[tier - 1] : null };
    })
    .sort((first, second) => second.tier - first.tier || second.count - first.count);
}

// ---------- Combat ----------

const STAR_LEVEL = { 1: 8, 2: 12, 3: 16 };
// HP x1.8 and damage x1.5 per star; a 3-star 5-cost champion fires a skill worth ~18x (12x the 2-star) at the whole enemy team.
const HP_STAR = { 1: 1, 2: 1.8, 3: 3.24 };
const DMG_STAR = { 1: 1, 2: 1.5, 3: 2.25 };
const NUKE_MULT = 18;
// Standard resist formula is 100/(100+d); RAW_SCALE keeps overall damage in the range the board was balanced for.
const RAW_SCALE = 1.5;
const NUKE_STUN = 8;
// Counter matrix: [attacker trait, target trait, factor]
const COUNTERS = [['Marksman', 'Tank', 1.2], ['Mage', 'Marksman', 1.2], ['Mage', 'Assassin', 1.2], ['Assassin', 'Marksman', 1.15], ['Tank', 'Mage', 1.15], ['Fighter', 'Assassin', 1.15]];
const counterFactor = (attacker, target) => COUNTERS.reduce((best, [from, to, factor]) => (attacker.traits?.includes(from) && target.traits?.includes(to) ? Math.max(best, factor) : best), 1);
const COST_POWER = { 1: 0.85, 2: 0.95, 3: 1.05, 4: 1.2, 5: 1.4 };
const DUMMY = { hp: 2000, armor: 60, mr: 50, mobility: 0, abilities: [], effects: new Set(), tenacity: 0, spell: 'flash', profile: { melee: true }, level: 10, range: 175, moveSpeed: 340 };

function effectsFor(tft, player) {
  const totals = { members: {}, team: {} };
  const bonuses = {};
  for (const trait of activeTraits(tft, player)) {
    if (!trait.tier) continue;
    const def = TRAIT_EFFECTS[trait.name];
    bonuses[trait.name] = { scope: def.scope, eff: def.eff[trait.tier - 1] };
  }
  return { bonuses, totals };
}

function fighterFrom(tft, data, player, unit, sideIndex, bonuses) {
  const info = tft.set.units[unit.id];
  const items = unit.items.map(String).filter((item) => !isSpecialItem(item));
  const gold = 500 + items.reduce((sum, id) => sum + (data.itemsById.get(id)?.cost ?? 0), 0);
  const state = championState(data, { championId: unit.id, lane: 'mid', items }, STAR_LEVEL[unit.star], gold);
  const profile = combatProfile(state, { ...DUMMY });
  const mods = { hp: 0, dmg: 0, spell: 0, spellRate: 0, resist: 0, pen: 0 };
  for (const [name, bonus] of Object.entries(bonuses)) {
    if (bonus.scope === 'members' && !unitTraits(tft, unit).includes(name)) continue;
    for (const [key, value] of Object.entries(bonus.eff)) mods[key] += value;
  }
  const power = COST_POWER[info.cost];
  const nuke = info.cost === 5 && unit.star === 3;
  const spellStar = nuke ? NUKE_MULT : DMG_STAR[unit.star];
  const physical = state.profile.damageType !== 'magic';
  // A 3-star 5-cost champion is a boss: at least 9999 hp (or +4500), +100 armor and magic resist so it survives to cast.
  const hp = nuke
    ? Math.max(9999, state.hp * power * HP_STAR[unit.star] * (1 + mods.hp) + 4500)
    : state.hp * power * HP_STAR[unit.star] * (1 + mods.hp);
  const bossResist = nuke ? 100 : 0;
  const tags = state.profile.roles ?? [];
  return {
    id: unit.id, side: sideIndex, name: `${info.name} ${unit.star}`, pos: unit.pos,
    row: unit.pos[0], col: Number(unit.pos[1]), hp, maxHp: hp,
    armor: state.armor * (1 + mods.resist) + bossResist, mr: state.mr * (1 + mods.resist) + bossResist,
    auto: profile.auto * state.attackSpeed * power * DMG_STAR[unit.star] * (1 + mods.dmg) * RAW_SCALE,
    spell: profile.combo * power * spellStar * (1 + mods.dmg) * (1 + mods.spell) * RAW_SCALE, nuke,
    interval: 7 / (1 + mods.spellRate) / (1 + Math.min(60, state.haste ?? 0) / 100), clock: 0,
    traits: unitTraits(tft, unit),
    // item passives: percent pen, flat lethality, armor/magic shred (-30%), omnivamp, anti-heal, crit
    penAr: Math.min(0.8, mods.pen + (state.armorPen ?? 0) / 100), penMr: Math.min(0.8, mods.pen + (state.magicPenPercent ?? 0) / 100),
    lethality: state.lethality ?? 0, shred: state.effects.has('armorShred') || state.effects.has('magicShred'), antiHeal: state.effects.has('antiHeal'),
    omni: ((state.omnivamp ?? 0) + (state.lifesteal ?? 0)) / 100, critChance: Math.max(25, state.crit ?? 0) / 100, critMult: 1.4 + ((state.critDamage ?? 1.75) - 1.75),
    ranged: state.range >= 350, assassin: tags.includes('assassin'), aoe: state.abilities.some(({ ability }) => ability.aoe && ability.damage.length),
    physical, pen: mods.pen, alive: true,
  };
}

// Easy first jobs so even a bare two-unit board clears them; later jobs grow with the stage.
const PVE_TABLE = [
  { count: 1, hp: 450, auto: 24, armor: 20 },
  { count: 2, hp: 420, auto: 24, armor: 20 },
  { count: 2, hp: 560, auto: 30, armor: 22 },
  { count: 3, hp: 1100, auto: 58, armor: 35 },
  { count: 4, hp: 1800, auto: 90, armor: 48 },
];

// The monsters of each stage, as in TFT.
const MONSTERS = { 1: 'Minion', 2: 'Krug', 3: 'Wolf', 4: 'Raptor', 5: 'Dragon' };

function monsterTeam(round, pveIndex, scale = 1) {
  const monster = MONSTERS[Number(roundInfo(round).id.split('-')[0])] ?? 'Herald';
  const row = PVE_TABLE[pveIndex] ?? (() => {
    const extra = pveIndex - PVE_TABLE.length + 1;
    const last = PVE_TABLE.at(-1);
    return { count: Math.min(6, last.count + extra), hp: last.hp * (1 + 0.5 * extra), auto: last.auto * (1 + 0.4 * extra), armor: last.armor + 8 * extra };
  })();
  return Array.from({ length: row.count }, (_, index) => ({
    id: 'monster', side: 1, name: `${monster} ${index + 1}`,
    pos: `${index < 3 ? 'a' : 'b'}${(index % 3) + 2}`, row: index < 3 ? 'a' : 'b', col: (index % 3) + 2,
    hp: row.hp * scale, maxHp: row.hp * scale, armor: row.armor, mr: row.armor,
    auto: row.auto * scale, spell: 0, interval: 99, clock: 0, ranged: false, assassin: false, aoe: false, physical: true, pen: 0, alive: true,
    traits: [], penAr: 0, penMr: 0, lethality: 0, shred: false, antiHeal: false, omni: 0, critChance: 0, critMult: 1.4,
  }));
}

const resistFactor = (target, attacker, physical) => {
  let defense = physical ? target.armor : target.mr;
  if (attacker.shred) defense *= 0.7;
  defense *= 1 - (physical ? attacker.penAr : attacker.penMr);
  if (physical) defense -= attacker.lethality ?? 0;
  const reduction = defense >= 0 ? 100 / (100 + defense) : 2 - 100 / (100 - defense);
  return reduction * counterFactor(attacker, target);
};

// Simulates one fight. `sides` = [fighters of side 0, fighters of side 1]. Returns events + survivors.
export function simulateFight(sides, seed) {
  const rand = seededRandom(seed);
  const all = sides.flat();
  for (const unit of all) unit.clock = rand() * 3;
  const events = [];
  const dt = 0.5;
  let lastReport = 0;
  const alive = (side) => sides[side].filter((unit) => unit.alive);
  const pickTarget = (unit, time) => {
    const enemies = alive(1 - unit.side);
    if (!enemies.length) return null;
    if (unit.assassin && time >= 1.5) {
      const back = enemies.filter((enemy) => enemy.row !== 'a');
      if (back.length) return back.reduce((low, enemy) => (enemy.hp < low.hp ? enemy : low));
    }
    const front = enemies.filter((enemy) => enemy.row === 'a');
    const pool = !unit.ranged && front.length ? front : enemies;
    return pool.reduce((best, enemy) => {
      // tanks taunt: melee attackers prefer them
      const distance = Math.abs(enemy.col - unit.col) + (enemy.row !== 'a' ? 0.5 : 0) + (!unit.ranged && enemy.traits?.includes('Tank') ? -1.5 : 0) + rand() * 0.1;
      return !best || distance < best.distance ? { enemy, distance } : best;
    }, null).enemy;
  };
  let time = 0;
  while (time < 45 && alive(0).length && alive(1).length) {
    time += dt;
    const damage = new Map();
    const dealt = new Map();
    const add = (target, amount, from) => {
      damage.set(target, (damage.get(target) ?? 0) + amount);
      dealt.set(from, (dealt.get(from) ?? 0) + amount);
      if (from.antiHeal) target.healCutUntil = time + 5;
    };
    for (const unit of all) {
      if (!unit.alive || (unit.stunUntil ?? 0) > time) continue;
      const target = pickTarget(unit, time);
      if (!target) continue;
      if (!unit.ranged && unit.row !== 'a' && time < 1) continue;
      const autoDamage = unit.auto * dt * resistFactor(target, unit, unit.physical) * (rand() < unit.critChance ? unit.critMult : 1);
      add(target, autoDamage, unit);
      unit.acc = (unit.acc ?? 0) + autoDamage;
      unit.hitClock = (unit.hitClock ?? rand() * 2) + dt;
      if (unit.hitClock >= 3 && unit.auto > 0) {
        events.push({ t: Math.round(time * 10) / 10, k: 'hit', s: unit.side, a: unit.name, b: target.name, d: Math.round(unit.acc) });
        unit.hitClock = 0;
        unit.acc = 0;
      }
      unit.clock += dt;
      if (unit.spell > 0 && unit.clock >= unit.interval) {
        unit.clock = 0;
        const amount = unit.spell * resistFactor(target, unit, unit.physical);
        add(target, amount, unit);
        if (unit.nuke) {
          for (const enemy of alive(1 - unit.side).filter((candidate) => candidate !== target)) add(enemy, unit.spell * resistFactor(enemy, unit, unit.physical), unit);
          for (const enemy of alive(1 - unit.side)) enemy.stunUntil = time + NUKE_STUN;
        } else if (unit.aoe) {
          const nearby = alive(1 - unit.side).filter((enemy) => enemy !== target).slice(0, 2);
          for (const enemy of nearby) add(enemy, amount * 0.5, unit);
        }
        events.push({ t: Math.round(time * 10) / 10, k: 'skill', s: unit.side, a: unit.name, b: target.name, d: Math.round(amount) });
      }
    }
    for (const [attacker, total] of dealt) {
      if (!attacker.omni || !attacker.alive) continue;
      const cut = (attacker.healCutUntil ?? 0) > time ? 0.67 : 1;
      attacker.hp = Math.min(attacker.maxHp, attacker.hp + total * attacker.omni * cut);
    }
    for (const [target, amount] of damage) {
      target.hp -= amount;
      if (target.hp <= 0 && target.alive) {
        target.alive = false;
        events.push({ t: Math.round(time * 10) / 10, k: 'kill', s: 1 - target.side, a: target.name, b: target.name });
      }
    }
    if (time - lastReport >= 5) {
      lastReport = time;
      const pct = (side) => Math.round((sides[side].reduce((sum, unit) => sum + Math.max(0, unit.hp), 0) / Math.max(1, sides[side].reduce((sum, unit) => sum + unit.maxHp, 0))) * 100);
      events.push({ t: Math.round(time * 10) / 10, k: 'status', s: 0, a: `${pct(0)}`, b: `${pct(1)}`, c: `${alive(0).length}`, d: `${alive(1).length}` });
    }
  }
  const survivors = [alive(0).length, alive(1).length];
  const left = (side) => sides[side].reduce((sum, unit) => sum + Math.max(0, unit.hp), 0) / Math.max(1, sides[side].reduce((sum, unit) => sum + unit.maxHp, 0));
  let winner = null;
  if (survivors[0] && !survivors[1]) winner = 0;
  else if (survivors[1] && !survivors[0]) winner = 1;
  else if (survivors[0] !== survivors[1]) winner = survivors[0] > survivors[1] ? 0 : 1;
  else if (Math.abs(left(0) - left(1)) > 0.02) winner = left(0) > left(1) ? 0 : 1;
  return { events, survivors, winner, duration: time };
}

export function pveIndexOf(round) {
  return Array.from({ length: round + 1 }, (_, index) => roundInfo(index)).filter((info) => info.type === 'pve').length - 1;
}

// Locks every board and runs the round's fights. tft.combat.fights holds what each player watches.
export function startCombat(tft, data) {
  const info = roundInfo(tft.round);
  tft.stage = 'combat';
  const alive = aliveIds(tft);
  const build = (scoreId, side) => {
    const player = tft.players[scoreId];
    autoArrange(player);
    const effects = effectsFor(tft, player).bonuses;
    return boardUnits(player).map((unit) => fighterFrom(tft, data, player, unit, side, effects));
  };
  const seed = `${tft.seed ?? 'tft'}:${tft.round}`;
  const lineupOf = (sides) => sides.map((side) => side.map((unit) => ({ name: unit.name, pos: unit.pos })));
  const durationOf = (fight) => Math.round(Math.min(16000, Math.max(7000, ((fight.events.at(-1)?.t ?? 5) / 2) * 1000)));
  const fights = {};
  if (info.type === 'pve') {
    // Each player fights their own monsters. A job is always cleared: if the board still loses, the monsters
    // are softened and the fight replayed.
    for (const scoreId of alive) {
      let sides;
      let result;
      for (const scale of [1, 0.7, 0.5, 0.35, 0.22, 0.12, 0.06, 0.02]) {
        sides = [build(scoreId, 0), monsterTeam(tft.round, pveIndexOf(tft.round), scale)];
        result = simulateFight(sides, `${seed}:${scoreId}`);
        if (result.winner === 0) break;
      }
      if (result.winner !== 0) result = { ...result, winner: 0, survivors: [Math.max(1, result.survivors[0]), 0] };
      fights[scoreId] = { result, lineup: lineupOf(sides), side: 0 };
    }
  } else {
    if (!tft.pairs.length) tft.pairs = makePairs(tft);
    tft.pairs.forEach((pair, index) => {
      const sides = [build(pair.a, 0), build(pair.b, 1)];
      const result = simulateFight(sides, index ? `${seed}:${index}` : seed);
      const lineup = lineupOf(sides);
      fights[pair.a] = { result, lineup, side: 0 };
      if (!pair.ghost) fights[pair.b] = { result, lineup, side: 1 };
    });
  }
  const first = fights[alive[0]];
  const playbackMs = Math.max(...Object.values(fights).map((fight) => durationOf(fight.result)));
  tft.combat = { info, fights, result: first.result, lineup: first.lineup, playbackMs };
  return tft.combat;
}

// The rare drops: chance per loot item, and how many one player can receive in a whole game.
export const RARE_DROPS = {
  [SHOVEL]: { chance: 0.02, max: 2 },
  [PAN]: { chance: 0.02, max: 1 },
  [DUPLICATOR]: { chance: 0.03, max: 2 },
};
const EMBLEM_CHANCE = 0.1;
const lootDrop = (tft, player) => {
  let roll = tft.rand();
  for (const [item, rare] of Object.entries(RARE_DROPS)) {
    if (roll < rare.chance) {
      // the count includes used ones; past the limit the roll gives an ordinary item instead
      player.dropped ??= {};
      if ((player.dropped[item] ?? 0) >= rare.max) return pickOne(tft.set.loot, tft.rand);
      player.dropped[item] = (player.dropped[item] ?? 0) + 1;
      return item;
    }
    roll -= rare.chance;
  }
  if (roll < EMBLEM_CHANCE) return `${EMBLEM}${pickOne(Object.keys(TRAIT_EFFECTS), tft.rand)}`;
  return pickOne(tft.set.loot, tft.rand);
};

// A player who leaves mid-game is out at once; the others play on.
export function forfeit(tft, scoreId) {
  const player = tft.players[scoreId];
  if (!player || player.out || tft.stage === 'over') return;
  for (const unit of player.units) tft.pool[unit.id] += 3 ** (unit.star - 1);
  Object.assign(player, { out: true, hp: 0, units: [], shop: Array(5).fill(null), ready: false });
  tft.placements.unshift(scoreId);
  if (tft.stage === 'init' && tft.init) {
    const at = tft.init.order.indexOf(scoreId);
    if (at >= tft.init.turn) tft.init.order.splice(at, 1);
  }
  if (tft.stage === 'plan' && tft.pairs.length) tft.pairs = makePairs(tft);
  const alive = aliveIds(tft);
  if (alive.length <= 1) {
    tft.stage = 'over';
    tft.over = { winner: alive[0] ?? null, loser: scoreId };
    if (alive[0]) tft.placements.unshift(alive[0]);
  }
}

// Applies the stored results: damage, streaks, loot, eliminations. Returns a summary and sets tft.over when
// only one player is left.
export function finishCombat(tft) {
  const { info, result } = tft.combat;
  const summary = { round: info.id, type: info.type, winner: result.winner, damage: {}, loot: [], lootBy: {}, outcome: {}, dealt: {}, eliminated: [] };
  const alive = aliveIds(tft);
  const before = Object.fromEntries(alive.map((scoreId) => [scoreId, tft.players[scoreId].hp]));
  const overkill = {};
  if (info.type === 'pve') {
    for (const scoreId of alive) {
      const player = tft.players[scoreId];
      summary.outcome[scoreId] = 'win';
      player.last = { winner: true };
      for (let count = 0; count < (info.loot ?? 1); count += 1) {
        const item = lootDrop(tft, player);
        player.items.push(item);
        (summary.lootBy[scoreId] ??= []).push(item);
      }
    }
    summary.loot = summary.lootBy[alive[0]] ?? [];
    // PvE never costs health.
  } else {
    for (const pair of tft.pairs) {
      const fight = tft.combat.fights[pair.a].result;
      const sides = pair.ghost ? [pair.a] : [pair.a, pair.b];
      for (const [side, scoreId] of sides.entries()) {
        const player = tft.players[scoreId];
        if (player.out) continue;
        const outcome = fight.winner === null ? 'draw' : fight.winner === side ? 'win' : 'loss';
        summary.outcome[scoreId] = outcome;
        player.last = { winner: outcome === 'win' ? true : outcome === 'loss' ? false : null };
        player.met.push(side === 0 ? pair.b : pair.a);
        if (outcome === 'draw') {
          player.streak = 0;
        } else if (outcome === 'win') {
          player.streak = player.streak > 0 ? player.streak + 1 : 1;
        } else {
          const survivors = fight.survivors[1 - side];
          const stage = Number(info.id.split('-')[0]);
          const base = info.suddenDeath ? 5 + info.suddenDeath * 3 : stage === 2 ? 2 : stage === 3 ? 3 : 5;
          let damage = base + survivors;
          if (tft.rich) damage = Math.min(RICH.maxDamage, Math.max(RICH.minDamage, Math.ceil(survivors / 2)));
          overkill[scoreId] = player.hp - damage;
          player.hp = Math.max(0, player.hp - damage);
          summary.damage[scoreId] = damage;
          player.streak = player.streak < 0 ? player.streak - 1 : -1;
        }
      }
    }
    for (const pair of tft.pairs) {
      summary.dealt[pair.a] = pair.ghost ? 0 : summary.damage[pair.b] ?? 0;
      if (!pair.ghost) summary.dealt[pair.b] = summary.damage[pair.a] ?? 0;
    }
  }
  // Eliminations: the lowest goes out first. Their champions return to the shared pool.
  const dead = alive.filter((scoreId) => tft.players[scoreId].hp <= 0)
    .sort((first, second) => (overkill[first] ?? before[first]) - (overkill[second] ?? before[second]));
  const survivors = alive.filter((scoreId) => !dead.includes(scoreId));
  // if everybody left falls in the same round, the one who fell least far wins
  const champion = survivors.length ? null : dead.pop();
  for (const scoreId of dead) {
    const player = tft.players[scoreId];
    for (const unit of player.units) tft.pool[unit.id] += 3 ** (unit.star - 1);
    Object.assign(player, { out: true, units: [], shop: Array(5).fill(null), ready: false });
    tft.placements.unshift(scoreId);
    summary.eliminated.push(scoreId);
  }
  const left = champion ? [champion] : survivors;
  if (left.length <= 1) {
    tft.stage = 'over';
    tft.over = { winner: left[0] ?? null, loser: tft.placements[0] ?? null };
    if (left[0] && tft.placements[0] !== left[0]) tft.placements.unshift(left[0]);
  }
  return summary;
}

// What the opponent may see: board, bench and level; never gold or shop.
export function publicPlayer(tft, scoreId, full) {
  const player = tft.players[scoreId];
  const base = {
    hp: player.hp, maxHp: player.maxHp, out: player.out, level: player.level, cap: boardCap(player), rows: hasThirdRow(player) ? 3 : 2, streak: player.streak, ready: player.ready,
    units: player.units.map((unit) => ({ uid: unit.uid, id: unit.id, star: unit.star, items: unit.items, pans: unit.pans ?? 0, pos: unit.pos })),
    traits: activeTraits(tft, player),
  };
  if (!full) return base;
  return { ...base, gold: player.gold, xp: player.xp, xpNeeded: XP_TO_NEXT[player.level] ?? null, shop: player.shop, locked: player.locked, items: player.items, income: player.income };
}
