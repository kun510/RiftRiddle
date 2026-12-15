// Match timelines for the team-battle modes: Summoner's Rift (simulateGame) and ARAM (simulateAram).
// Who wins every lane, fight and objective comes from the champions' kits, levels, items and runes
// (src/battle.js), plus a dose of luck: execution in each fight, a dodged skill shot, a missed
// minion. The stronger draft wins more often, not always, and a team that falls behind can turn the
// game around. A seed made from the drafts and the game number drives that luck and the flavour
// (side-events, timings, last hits, jokes), so a replay of the same game tells the same story.
import { LANES, LANE_LABELS } from './draft.js';
import {
  GROUPS, ARCHETYPE_LABELS, CC_LABELS, LANE_INCOME,
  championState, combatProfile, curveText, frontline, groupTable, itemsOwned, laneCurve, laneGroups,
  LEVEL_BY_MINUTE, maxRange, phaseOf, scalingLabel, strategyGroup, teamGroups, topReasons, weighted,
  clamp, ratioScore, formatTime,
} from './battle.js';

const round = (value) => Math.round(value);

// Experience: total XP needed for each level (index = level), as in the real game.
const XP_TOTAL = [0, 0, 280, 660, 1140, 1720, 2400, 3180, 4060, 5040, 6120, 7300, 8580, 9960, 11440, 13020, 14700, 16480, 18360];
const xpForLevel = (level) => {
  const low = clamp(Math.floor(level), 1, 18);
  return low >= 18 ? XP_TOTAL[18] : XP_TOTAL[low] + (XP_TOTAL[low + 1] - XP_TOTAL[low]) * (level - low);
};
const levelForXp = (xp) => {
  let level = 1;
  while (level < 18 && XP_TOTAL[level + 1] <= xp) level += 1;
  return level;
};
// Fractional level of a solo laner who never dies and never leaves lane.
const riftLevelCurve = (minute) => {
  for (let index = LEVEL_BY_MINUTE.length - 1; index >= 0; index -= 1) {
    const [at, level] = LEVEL_BY_MINUTE[index];
    if (minute < at) continue;
    const next = LEVEL_BY_MINUTE[index + 1];
    return next ? level + (minute - at) / (next[0] - at) : 18;
  }
  return 1;
};
// Shared lanes split the minion XP; the jungle earns a little less than a solo lane.
const XP_SHARE = { top: 1, mid: 1, jungle: 0.95, bottom: 0.9, support: 0.84 };
const SIDES = ['blue', 'red'];
const other = (side) => (side === 'blue' ? 'red' : 'blue');

const DRAGONS = {
  infernal: { name: 'Hỏa Long', soul: 'Linh Hồn Hỏa Long', effect: 'tăng sức tấn công' },
  mountain: { name: 'Thổ Long', soul: 'Linh Hồn Thổ Long', effect: 'tăng giáp và kháng phép' },
  ocean: { name: 'Thủy Long', soul: 'Linh Hồn Thủy Long', effect: 'hồi máu liên tục' },
  cloud: { name: 'Phong Long', soul: 'Linh Hồn Phong Long', effect: 'tăng tốc chạy' },
  hextech: { name: 'Long Hextech', soul: 'Linh Hồn Hextech', effect: 'tăng tốc đánh và điểm hồi kỹ năng' },
  chemtech: { name: 'Long Hóa Kỹ', soul: 'Linh Hồn Hóa Kỹ', effect: 'tăng kháng hiệu ứng và hồi phục' },
};

// ---------- Seeded flavour ----------

function hashString(text) {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function createRng(seed) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    pick: (list) => list[Math.floor(next() * list.length)],
    chance: (probability) => next() < probability,
    between: (low, high) => low + next() * (high - low),
    // Bell curve around 0 (Box–Muller): small surprises often, big ones rarely.
    normal: () => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next()),
    shuffle: (list) => {
      const copy = [...list];
      for (let index = copy.length - 1; index > 0; index -= 1) {
        const swap = Math.floor(next() * (index + 1));
        [copy[index], copy[swap]] = [copy[swap], copy[index]];
      }
      return copy;
    },
  };
}

function seedOf(setup) {
  return hashString(JSON.stringify([
    setup.seed ?? 0,
    SIDES.map((side) => [setup[side].lanes, setup[side].items, setup[side].runes ?? null]),
  ]));
}

const fill = (template, values) => template.replace(/\{(\w+)\}/g, (_, key) => values[key] ?? '');

// ---------- Shared match state ----------

function createMatch(data, setup, mode) {
  const rng = createRng(seedOf(setup));
  const aram = mode === 'aram';
  const label = { blue: setup.blue.name, red: setup.red.name };
  const wardName = { blue: setup.blue.ward ?? 'Mắt Mặc Định', red: setup.red.ward ?? 'Mắt Mặc Định' };
  const units = {};
  for (const side of SIDES) {
    units[side] = LANES.map((lane) => {
      const championId = setup[side].lanes[lane];
      const skinNum = Number(setup[side].skins?.[championId] ?? 0);
      const skin = (data.skins?.[championId] ?? []).find((entry) => entry.num === skinNum);
      return {
        championId,
        lane,
        items: setup[side].items[championId],
        runes: setup[side].runes?.[championId],
        spell: aram ? 'mark' : undefined,
        skin: skin && skin.num ? skin.name : null,
        name: data.champions[championId].name,
        bonusGold: 0,
        xpBonus: 0,
        kills: 0,
        deaths: 0,
        assists: 0,
        streak: 0,
        csBonus: 0,
        // How cleanly this player last-hits today: nobody farms a perfect game.
        farm: rng.between(0.8, 1.02),
      };
    });
  }
  const match = {
    data,
    rng,
    mode,
    aram,
    label,
    wardName,
    units,
    events: [],
    kills: { blue: 0, red: 0 },
    towers: { blue: 0, red: 0 },
    dragons: { blue: [], red: [] },
    soul: null,
    grubs: { blue: 0, red: 0 },
    heralds: { blue: 0, red: 0 },
    barons: { blue: 0, red: 0 },
    elders: { blue: 0, red: 0 },
    baronUntil: { blue: -1, red: -1 },
    elderUntil: { blue: -1, red: -1 },
    wards: { blue: 0, red: 0 },
    wardsCleared: { blue: 0, red: 0 },
    buffs: { blue: 1, red: 1 },
    // Form on the day: a slight edge that changes from game to game.
    form: { blue: rng.normal() * 0.025, red: rng.normal() * 0.025 },
    shownReasons: new Map(),
    firstBlood: null,
    result: null,
    noteStep: aram ? 0.25 : 1 / 3,
  };
  const startGold = aram ? 1400 : 500;
  const income = (unit) => (aram ? 520 : LANE_INCOME[unit.lane]);
  // Levels come from experience: time in lane, minus time spent dead or zoned, plus kills,
  // assists and objectives. Fed champions out-level their opponents, feeding ones fall behind.
  match.baseXp = (unit, minute) => (aram
    ? xpForLevel(Math.min(18, 3 + minute / 1.25))
    : xpForLevel(riftLevelCurve(minute)) * XP_SHARE[unit.lane]);
  match.xpRate = (unit, minute) => match.baseXp(unit, minute + 0.5) - match.baseXp(unit, Math.max(0, minute - 0.5));
  match.levelAt = (unit, minute) => levelForXp(Math.max(0, match.baseXp(unit, minute) + unit.xpBonus));
  match.gainXp = (side, indexes, amount) => {
    for (const index of indexes) units[side][index].xpBonus += amount;
  };
  const csRate = (unit) => (aram ? 5.6 : { top: 7.6, jungle: 6, mid: 8, bottom: 8.6, support: 1.3 }[unit.lane]) * unit.farm;
  match.csRate = csRate;
  // Lane income assumes perfect farming; missed and lost minions (csBonus < 0) cost ~20 gold each.
  match.unitGold = (side, index, minute) => {
    const unit = units[side][index];
    const farmLoss = (1 - unit.farm) * minute * (aram ? 5.6 : 6) * 20;
    return Math.max(startGold, startGold + income(unit) * minute + unit.bonusGold + unit.csBonus * 20 - farmLoss);
  };
  match.teamGold = (side, minute) => units[side].reduce((sum, _, index) => sum + match.unitGold(side, index, minute), 0);
  match.states = (side, minute, indexes = [0, 1, 2, 3, 4]) => indexes.map((index) => {
    const unit = units[side][index];
    const buff = match.buffs[side] * (minute <= match.elderUntil[side] ? 1.06 : 1);
    return championState(data, unit, match.levelAt(unit, minute), match.unitGold(side, index, minute), buff);
  });
  match.award = (side, indexes, gold) => {
    for (const index of indexes) units[side][index].bonusGold += gold / indexes.length;
  };
  match.name = (side, index, withSkin = false) => {
    const unit = units[side][index];
    return withSkin && unit.skin ? unit.skin : unit.name;
  };
  match.tagged = (side, index) => `${match.name(side, index)} (${label[side]})`;
  match.cs = (side, index, minute) => {
    const unit = units[side][index];
    // Minions arrive from 1:05; the jungle opens at 1:30.
    const start = aram ? 0.4 : unit.lane === 'jungle' ? 1.5 : 1.1;
    return Math.max(0, round(Math.max(0, minute - start) * csRate(unit) + unit.csBonus));
  };
  match.hud = (minute) => ({
    time: formatTime(minute),
    kills: { ...match.kills },
    towers: { ...match.towers },
    gold: { blue: round(match.teamGold('blue', minute)), red: round(match.teamGold('red', minute)) },
    dragons: { blue: [...match.dragons.blue], red: [...match.dragons.red] },
    soul: match.soul ? { ...match.soul } : null,
    grubs: { ...match.grubs },
    heralds: { ...match.heralds },
    barons: { ...match.barons },
    elders: { ...match.elders },
    baron: SIDES.filter((side) => minute < match.baronUntil[side]).map((side) => ({ side, remaining: formatTime(match.baronUntil[side] - minute) }))[0] ?? null,
    elder: SIDES.filter((side) => minute < match.elderUntil[side]).map((side) => ({ side, remaining: formatTime(match.elderUntil[side] - minute) }))[0] ?? null,
    wards: { ...match.wards },
    // Objective clocks as on a broadcast: "up" when alive, otherwise time until it spawns.
    objectives: Object.fromEntries(Object.entries(match.timers ?? {})
      .filter(([key, at]) => Number.isFinite(at) && (key !== 'grubs' || minute < 13.75) && (key !== 'herald' || minute < 19.75))
      .map(([key, at]) => [key, at <= minute ? 'up' : formatTime(at - minute)])),
    players: Object.fromEntries(SIDES.map((side) => [side, units[side].map((unit, index) => ({
      championId: unit.championId,
      name: unit.name,
      skin: unit.skin,
      lane: unit.lane,
      level: match.levelAt(unit, minute),
      kills: unit.kills,
      deaths: unit.deaths,
      assists: unit.assists,
      cs: match.cs(side, index, minute),
      gold: round(match.unitGold(side, index, minute)),
      items: itemsOwned(data, unit.items ?? [], match.unitGold(side, index, minute)).filter(({ fraction }) => fraction >= 1).map(({ item }) => item.id),
    }))])),
  });

  // Commentary between the big events describes the game as it stood after the earlier one.
  const snapshot = () => ({
    kills: { ...match.kills },
    towers: { ...match.towers },
    units: SIDES.flatMap((side) => units[side].map((unit) => [unit.bonusGold, unit.xpBonus, unit.kills, unit.deaths, unit.assists])),
    dragons: { blue: [...match.dragons.blue], red: [...match.dragons.red] },
  });
  const restore = (saved) => {
    Object.assign(match.kills, saved.kills);
    Object.assign(match.towers, saved.towers);
    match.dragons.blue = saved.dragons.blue;
    match.dragons.red = saved.dragons.red;
    SIDES.flatMap((side) => units[side]).forEach((unit, index) => {
      [unit.bonusGold, unit.xpBonus, unit.kills, unit.deaths, unit.assists] = saved.units[index];
    });
  };
  let lastSnapshot = snapshot();
  let noteCursor = 0;
  match.push = (event, minute) => {
    const current = snapshot();
    restore(lastSnapshot);
    fillNotes(match, noteCursor, minute, event);
    restore(current);
    noteCursor = Math.max(noteCursor, minute);
    match.events.push({
      reasons: [],
      groups: [],
      highlights: [],
      matchup: '',
      ...event,
      time: formatTime(minute),
      minute: Math.round(minute * 100) / 100,
      kills: { ...match.kills },
      towers: { ...match.towers },
      gold: { blue: round(match.teamGold('blue', minute)), red: round(match.teamGold('red', minute)) },
      hud: match.hud(minute),
    });
    lastSnapshot = snapshot();
  };
  match.pushNote = (text, minute) => {
    match.events.push({
      kind: 'note', title: '', matchup: '', winner: null, score: 0, outcome: text, reasons: [], groups: [], highlights: [],
      time: formatTime(minute), minute: Math.round(minute * 100) / 100,
      kills: { ...match.kills }, towers: { ...match.towers },
      gold: { blue: round(match.teamGold('blue', minute)), red: round(match.teamGold('red', minute)) },
      hud: match.hud(minute),
    });
  };
  // Which side a value favours; an exact tie is a coin flip, never a free win for blue.
  match.sideOf = (value) => (value > 0 ? 'blue' : value < 0 ? 'red' : rng.pick(SIDES));
  match.winnerOf = (score) => (score > 0.02 ? 'blue' : score < -0.02 ? 'red' : null);
  return match;
}

// ---------- Kills: who dies, who gets the last hit, who assists ----------

const MULTI = { 2: 'DOUBLE KILL', 3: 'TRIPLE KILL', 4: 'QUADRA KILL', 5: 'PENTAKILL' };
const KS_LINES = [
  '{killer} chen vào ăn mạng của {helper}. {helper}: "…"',
  '{helper} dồn gần hết máu, {killer} đến đúng lúc lấy mạng. Cướp mạng kinh điển!',
  'Bình luận viên: "Mạng này đáng lẽ của {helper}, nhưng {killer} không biết nhường là gì."',
  '{killer} lấy mạng, {helper} gõ "?" vào khung chat.',
];
const KILL_LINES = [
  '{killer} hạ gục {victim}{help}.',
  '{killer} tiễn {victim} về bệ đá{help}.',
  '{victim} gục ngã trước {killer}{help}.',
  '{killer} kết liễu {victim}{help}.',
  '{victim} cố Tốc Biến nhưng {killer} vẫn đuổi kịp{help}.',
  '{killer} xử lý gọn {victim}{help}.',
];
const SHUTDOWN_LINES = [
  '{killer} chấm dứt chuỗi hạ gục của {victim}, ăn trọn tiền thưởng!',
  'Tiền thưởng {bounty} vàng trên đầu {victim} đã thuộc về {killer}.',
];

function killScene(match, { winner, winIdx, loseIdx, count, minute }) {
  const loser = other(winner);
  const winStates = match.states(winner, minute, winIdx);
  const loseStates = match.states(loser, minute, loseIdx);
  const lines = [];
  const victims = loseIdx
    .map((index, position) => ({ index, state: loseStates[position] }))
    .map((entry) => ({ ...entry, frailty: (entry.state.hp * (1 + (entry.state.armor + entry.state.mr) / 200)) * match.rng.between(0.75, 1.25) }))
    .sort((first, second) => first.frailty - second.frailty)
    .slice(0, Math.max(0, Math.min(count, loseIdx.length)));
  const tally = new Map();
  for (const victim of victims) {
    const hunters = winIdx.map((index, position) => ({
      index,
      threat: combatProfile(winStates[position], victim.state).burst,
    }));
    const best = hunters.reduce((top, hunter) => (hunter.threat > top.threat ? hunter : top), hunters[0]);
    const roll = hunters.map((hunter) => ({ ...hunter, roll: hunter.threat * match.rng.between(0.35, 1.65) }));
    const killer = roll.reduce((top, hunter) => (hunter.roll > top.roll ? hunter : top), roll[0]);
    const killerUnit = match.units[winner][killer.index];
    const victimUnit = match.units[loser][victim.index];
    const bounty = victimUnit.streak >= 3 ? Math.min(1000, 150 * (victimUnit.streak - 1)) : 0;
    // Kill XP grows with the victim's level, with a catch-up bonus for killing a higher level.
    const victimLevel = match.levelAt(victimUnit, minute);
    const killXp = (40 + 15 * victimLevel) * (1 + 0.15 * Math.max(0, victimLevel - match.levelAt(killerUnit, minute)));
    const deathMinutes = (0.15 + minute * 0.025) * (match.aram ? 0.6 : 1);
    killerUnit.xpBonus += killXp;
    victimUnit.xpBonus -= match.xpRate(victimUnit, minute) * deathMinutes * 0.6;
    killerUnit.kills += 1;
    killerUnit.streak += 1;
    victimUnit.deaths += 1;
    victimUnit.streak = 0;
    // Waves crash while the victim waits to respawn.
    victimUnit.csBonus -= round(match.csRate(victimUnit) * deathMinutes);
    match.kills[winner] += 1;
    const helpers = winIdx.filter((index) => index !== killer.index);
    for (const index of helpers) {
      match.units[winner][index].assists += 1;
      match.units[winner][index].xpBonus += (killXp * 0.6) / helpers.length;
    }
    match.award(winner, [killer.index], 300 + bounty + (match.firstBlood ? 0 : 100));
    if (helpers.length) match.award(winner, helpers, 150);
    const helperText = !helpers.length ? '' : helpers.length >= 3
      ? match.rng.pick(['', '', ' giữa vòng vây', ' sau khi cả đội dồn chiêu'])
      : ` (hỗ trợ: ${helpers.map((index) => match.name(winner, index)).join(', ')})`;
    lines.push(fill(match.rng.pick(KILL_LINES), { killer: match.name(winner, killer.index, true), victim: match.name(loser, victim.index), help: helperText }));
    if (!match.firstBlood) {
      match.firstBlood = { side: winner, killer: killer.index };
      lines.push(`CHIẾN CÔNG ĐẦU TIÊN cho ${match.tagged(winner, killer.index)}!`);
    }
    if (bounty) lines.push(fill(match.rng.pick(SHUTDOWN_LINES), { killer: match.name(winner, killer.index), victim: match.name(loser, victim.index), bounty }));
    if (killer.index !== best.index && helpers.includes(best.index) && match.rng.chance(0.35)) {
      lines.push(fill(match.rng.pick(KS_LINES), { killer: match.name(winner, killer.index), helper: match.name(winner, best.index) }));
    }
    if (killerUnit.streak === 3) lines.push(`${match.name(winner, killer.index)} đang có chuỗi hạ gục, bắt đầu "gánh team"!`);
    if (killerUnit.streak === 5) lines.push(`${match.name(winner, killer.index)} THỐNG TRỊ! Đội ${match.label[loser]} cần ai đó dừng con quái vật này lại.`);
    tally.set(killer.index, (tally.get(killer.index) ?? 0) + 1);
  }
  for (const [index, amount] of tally) {
    if (MULTI[amount]) lines.push(`${MULTI[amount]} cho ${match.tagged(winner, index)}!${amount === 5 ? ' Khán giả đứng dậy vỗ tay!' : ''}`);
  }
  return { lines, count: victims.length };
}

// ---------- Commentary between events ----------

const SPOTS_RIFT = ['bụi rồng', 'bụi tam giác đường dưới', 'sông trên', 'sông dưới', 'cửa hang Baron', 'rừng đối phương', 'bụi giữa đường', 'bãi Bùa Đỏ đối phương'];
const SPOTS_ARAM = ['bụi cầu giữa', 'chân trụ ngoài', 'cạnh bãi máu', 'đầu cầu'];
const CAMPS = ['Bùa Xanh', 'Bùa Đỏ', 'bãi Chim', 'bãi Sói', 'bãi Golem', 'bãi Cóc'];
const RIFT_JOKES = [
  '{name} đứng farm một mình, có vẻ không biết đồng đội đang cần mình.',
  '{name} chạy vào bụi kiểm tra… không có ai. Lần này thôi.',
  '{name} ping "đang trên đường" lần thứ ba nhưng vẫn ở nhà.',
  'Camera lia qua {name} đang múa quanh lính, bình luận viên: "Tự tin quá!"',
  '{name} giật quái rừng giúp đồng đội rồi… quên trả.',
  '{name} về nhà mua đồ, tiện thể đứng ngắm tượng đài.',
  'Hai bên thả cảm xúc liên tục trên đường {lane}.',
  '{name} đẩy lính xong lặn vào vùng tối, đối phương bắt đầu bất an.',
  '{name} tốc biến qua tường… để chạy trốn một con quái rừng.',
  '{name} cố thủ trụ với 50 máu, tim khán giả đập thình thịch.',
];
const ARAM_JOKES = [
  '{name} ném tuyết trượt, trúng ngay một con lính. Đáng tiếc!',
  '{name} lao lên nhặt máu trong khi cả đội đối phương đang chờ sẵn.',
  'Poro được {name} cho ăn bánh, to thêm một vòng.',
  '{name} đứng sau lính cấu rỉa, đúng chất ARAM.',
  'Ai đó trong đội {team} vừa gõ "go go go".',
  '{name} chết rồi hồi sinh, mua đồ rồi lại lao lên như chưa có gì.',
];
const CHAMPION_QUIPS = {
  Yasuo: '{name} lướt qua hàng lính, khán giả hồi hộp: 0/10 hay 10/0?',
  Yone: '{name} tung E lao vào, linh hồn còn chưa kịp quay về.',
  Teemo: '{name} rải nấm khắp bụi, đối phương bắt đầu sợ cỏ.',
  Singed: '{name} chạy vòng tròn tỏa khói độc, ai đuổi theo người đó thiệt.',
  Shaco: '{name} đặt hộp hề trong bụi, ai bước vào là giật mình.',
  LeeSin: '{name} luyện cú "Insec" trong đầu, chỉ chờ cơ hội.',
  Thresh: '{name} quăng lồng đèn, đồng đội không chịu bấm. Thất vọng.',
  Blitzcrank: '{name} kéo hụt, tay máy cụp xuống buồn bã.',
  Jinx: '{name} đổi súng liên tục, chỉ chờ "Bùm!".',
  Draven: '{name} tung rìu bắt điệu nghệ, nhưng đánh rơi một cái.',
  MasterYi: '{name} ngồi thiền giữa đường, máu hồi đầy, đối phương bối rối.',
  Malphite: 'Cả đội đang nhìn {name}: "Bao giờ thì R?"',
  Zed: '{name} để lại bóng ở bụi, ai cắm mắt ở đó chắc chắn chết.',
  Nunu: '{name} lăn quả cầu tuyết to dần, đường đi đầy tuyết.',
  Rammus: '{name} lăn tròn: "OK."',
  Garen: '{name} xoay xoay… rồi lại xoay.',
  Ezreal: '{name} bắn Q từ rất xa, hầu như không trúng ai.',
  TwistedFate: '{name} xào bài, cả bản đồ biết sắp có Định Mệnh.',
  Pyke: '{name} đếm vàng chia cho đồng đội, ai cũng vui.',
  Sion: '{name} chết rồi vẫn đứng dậy đánh tiếp, cơn giận chưa nguôi.',
  Bard: '{name} đi nhặt chuông khắp bản đồ, quên mất đường dưới.',
  Zilean: '{name} đặt bom hẹn giờ lên chính đồng đội. Rất tin tưởng.',
  KogMaw: '{name} đứng sau cả đội như một khẩu pháo, chỉ cần được bảo vệ.',
  Kindred: '{name} đánh dấu mục tiêu, cừu và sói đều đói.',
  Katarina: '{name} chỉ chờ giao tranh để reset dao.',
  Akali: '{name} biến mất trong làn khói, đối phương xoay camera tìm mãi.',
  Sett: '{name} vỗ ngực, cười khẩy với đường đối diện.',
  Viego: '{name} chuẩn bị nhập xác, ai chết trước người đó "cho mượn".',
  Seraphine: '{name} hát vang, đồng đội tăng nhuệ khí.',
};
const RIFT_PREVIEWS = {
  dragon: ['{drake} đang ngủ ở hang Rồng, hai đội bắt đầu kéo về sông dưới…', 'Đếm ngược {drake}: ai nhanh tay hơn?'],
  baron: ['Baron Nashor đã xuất hiện! Hai đội tụ quanh hang…', 'Tầm nhìn quanh Baron đang bị dọn sạch, bầu không khí căng thẳng…'],
  elder: ['RỒNG NGÀN TUỔI xuất hiện! Ai thắng giao tranh này gần như thắng game…'],
  herald: ['Sứ Giả Khe Nứt đã xuất hiện, các đường trên dồn về sông…'],
  grubs: ['Ấu Trùng Hư Không đã xuất hiện ở sông trên…'],
  siege: ['{team} gom lính siêu cấp, chuẩn bị công trụ…'],
  pick: ['Hai đội tranh giành tầm nhìn, ai đó đang đứng quá xa đồng đội…', 'Bản đồ chìm trong vùng tối, một cú bắt lẻ đang được lên kế hoạch…'],
  split: ['{name} một mình đẩy đường bên, hai đội phải tính toán lại…'],
  teamfight: ['Hai đội dàn trận giữa bản đồ, giao tranh sắp nổ ra…'],
  gank: ['{name} lặng lẽ di chuyển trong rừng…', '{name} biến mất khỏi bản đồ, ba đường cẩn thận!'],
  lane: ['Lính đã tới đường, các tướng bắt đầu trao đổi chiêu.'],
  lane6: ['Các tướng sắp chạm cấp 6, chiêu cuối sẵn sàng.'],
  tower: ['Mảnh giáp trụ sắp hết hạn (14:00), các đường dồn lính lên trụ.'],
  scuttle: ['Cua Kỳ Cục xuất hiện ở hai bên sông, hai người đi rừng đều muốn lấy.'],
  invade: ['Cả đội {team} tụ lại ở cửa rừng đối phương… invade cấp 1?'],
  dive: ['{name} gọi người đi rừng: trụ đối phương đang yếu…'],
  roam: ['{name} đẩy lính xong và biến mất khỏi đường giữa…'],
  end: ['{team} dồn toàn lực tràn vào căn cứ đối phương…'],
  aramFight: ['Hai đội áp sát nhau trên cây cầu, giao tranh sắp nổ ra…'],
  aramSiege: ['{team} gom lính đẩy trụ…'],
};

function previewLine(match, event) {
  const key = event.preview ?? (event.kind === 'end' ? 'end' : null);
  if (!key || !RIFT_PREVIEWS[key]) return '';
  return fill(match.rng.pick(RIFT_PREVIEWS[key]), { team: match.label[event.previewSide ?? event.winner] ?? '', name: event.previewName ?? '', drake: event.previewDrake ?? 'Rồng' });
}

function fillNotes(match, from, until, upcoming) {
  const points = [];
  for (let at = from + match.noteStep; at < until - 0.15; at += match.noteStep) points.push(at);
  points.forEach((at, position) => {
    trackProgress(match, at);
    const preview = position === points.length - 1 ? previewLine(match, upcoming) : '';
    const queued = match.noteQueue.splice(0, match.noteQueue.length > 6 ? 3 : match.noteQueue.length > 3 ? 2 : 1).join(' ');
    const text = preview || queued || flavorLine(match, at);
    match.pushNote(text, at);
  });
}

function trackProgress(match, minute) {
  match.noteQueue ??= [];
  match.itemsDone ??= Object.fromEntries(SIDES.map((side) => [side, [0, 0, 0, 0, 0]]));
  match.levelsDone ??= Object.fromEntries(SIDES.map((side) => [side, [1, 1, 1, 1, 1]]));
  for (const side of SIDES) {
    match.units[side].forEach((unit, index) => {
      const done = itemsOwned(match.data, unit.items ?? [], match.unitGold(side, index, minute)).filter(({ fraction }) => fraction >= 1);
      done.slice(match.itemsDone[side][index]).forEach(({ item }, offset) => {
        const order = match.itemsDone[side][index] + offset + 1;
        match.noteQueue.push(item.boots ? `${match.tagged(side, index)} mua ${item.name}.` : `${match.tagged(side, index)} hoàn thành ${item.name} (món thứ ${order}).`);
      });
      match.itemsDone[side][index] = Math.max(match.itemsDone[side][index], done.length);
      const level = match.levelAt(unit, minute);
      for (const milestone of [6, 11, 16]) {
        if (match.levelsDone[side][index] < milestone && level >= milestone) {
          match.noteQueue.push(`${match.tagged(side, index)} lên cấp ${milestone}${milestone === 6 ? ', mở khoá chiêu cuối' : ', nâng cấp chiêu cuối'}.`);
        }
      }
      match.levelsDone[side][index] = Math.max(match.levelsDone[side][index], level);
    });
  }
}

function flavorLine(match, minute) {
  const { rng } = match;
  const side = rng.pick(SIDES);
  const index = Math.floor(rng.next() * 5);
  const unit = match.units[side][index];
  const name = match.name(side, index, rng.chance(0.3));
  const lead = match.teamGold('blue', minute) - match.teamGold('red', minute);
  const options = [];
  const spots = match.aram ? SPOTS_ARAM : SPOTS_RIFT;
  if (!match.aram) {
    const support = match.units[side][4];
    match.wards[side] += 1;
    options.push(() => `${support.name} cắm ${match.wardName[side]} ở ${rng.pick(spots)}.`);
    options.push(() => {
      match.wardsCleared[side] += 1;
      return `${match.name(side, rng.pick([1, 4]))} phá một con mắt của ${match.label[other(side)]} ở ${rng.pick(spots)}.`;
    });
    if (minute < 14) options.push(() => `${match.name(side, 1)} dọn ${rng.pick(CAMPS)}, lộ trình rừng đang ${rng.pick(['rất mượt', 'hơi chậm', 'đúng sách giáo khoa'])}.`);
    options.push(() => fill(rng.pick(RIFT_JOKES), { name, lane: LANE_LABELS[unit.lane === 'support' ? 'bottom' : unit.lane] }));
    if (unit.lane !== 'support' && minute > 2.5) {
      options.push(() => farmLine(match, side, index, minute, name));
      options.push(() => farmLine(match, side, index, minute, name));
    }
  } else {
    options.push(() => fill(rng.pick(ARAM_JOKES), { name, team: match.label[side] }));
    options.push(() => `${name} cấu rỉa từ ${rng.pick(spots)}.`);
  }
  if (CHAMPION_QUIPS[unit.championId]) options.push(() => fill(CHAMPION_QUIPS[unit.championId], { name }));
  options.push(() => (Math.abs(lead) < 600
    ? `Vàng hai đội gần như ngang nhau (${(match.teamGold('blue', minute) / 1000).toFixed(1)}k – ${(match.teamGold('red', minute) / 1000).toFixed(1)}k).`
    : `${match.label[lead > 0 ? 'blue' : 'red']} đang dẫn ${(Math.abs(lead) / 1000).toFixed(1)}k vàng.`));
  options.push(() => (match.kills.blue + match.kills.red
    ? `Tỉ số hạ gục: ${match.label.blue} ${match.kills.blue} – ${match.kills.red} ${match.label.red}. KDA nổi bật: ${standout(match)}.`
    : 'Chưa có mạng hạ gục nào, hai đội chơi chắc chắn.'));
  options.push(() => `${name} (${scalingLabel(match.data, unit.championId).toLowerCase()}) ${rng.pick(['đang chờ thời điểm của mình', 'cần thêm trang bị', 'đã sẵn sàng giao tranh'])}.`);
  return rng.pick(options)();
}

const MISSED_CS = [
  '{name} hụt {n} lính đại bác dưới trụ, khán giả ôm đầu.',
  '{name} bị cấu máu, phải đứng xa và để mất {n} lính.',
  '{name} về nhà sai thời điểm, cả đợt lính ({n} con) bị trụ ăn mất.',
  '{name} mải nhìn bản đồ, hụt {n} lính cuối.',
  '{name} bị gank hụt nhưng vẫn mất {n} lính vì phải lùi về.',
  '{name} đánh nhầm lính, last hit hụt {n} con liên tiếp.',
];
const FARM_GOOD = [
  '{name} last hit đều tay: {cs} lính ({rate}/phút).',
  '{name} lặng lẽ farm, đã {cs} lính ({rate}/phút). Ai đó nên để ý!',
  '{name} dọn sạch đợt lính rồi đi lấy thêm bãi quái, {cs} lính.',
];
const FARM_BAD = [
  '{name} mới có {cs} lính ({rate}/phút), đang thiếu tiền mua đồ.',
  '{name} chỉ {cs} lính, bình luận viên: "Lính đi đâu hết rồi?"',
  '{name} đang hụt lính nặng: {cs} lính ({rate}/phút).',
];
// Farming lines based on the real numbers; sometimes the player also misses a few minions now.
function farmLine(match, side, index, minute, name) {
  const { rng } = match;
  const unit = match.units[side][index];
  if (rng.chance(0.4) && unit.lane !== 'jungle') {
    const missed = 1 + Math.floor(rng.next() * (match.aram ? 3 : 5));
    unit.csBonus -= missed;
    return fill(rng.pick(MISSED_CS), { name, n: missed });
  }
  const cs = match.cs(side, index, minute);
  const rate = (cs / Math.max(1, minute - 1.1)).toFixed(1);
  const expected = match.aram ? 5 : { top: 7, jungle: 5.5, mid: 7.3, bottom: 7.8, support: 1.2 }[unit.lane];
  if (unit.lane === 'jungle') return `${name} đã dọn ${cs} quái/lính, ${Number(rate) >= expected ? 'lộ trình rừng rất hiệu quả' : 'rừng đang bị đối phương cướp khá nhiều'}.`;
  if (Number(rate) >= expected) return fill(rng.pick(FARM_GOOD), { name, cs, rate });
  if (Number(rate) < expected * 0.85) return fill(rng.pick(FARM_BAD), { name, cs, rate });
  return `${name}: ${cs} lính (${rate}/phút), ${rng.pick(['farm ổn định', 'không nổi bật nhưng không tệ', 'vừa đủ để theo kịp đồ'])}.`;
}

function standout(match) {
  let best = null;
  for (const side of SIDES) {
    match.units[side].forEach((unit, index) => {
      const value = unit.kills * 2 + unit.assists - unit.deaths * 1.5;
      if (!best || value > best.value) best = { value, text: `${match.tagged(side, index)} ${unit.kills}/${unit.deaths}/${unit.assists}` };
    });
  }
  return best?.text ?? '';
}

// ---------- Building blocks ----------

function laneScore(match, indexes, minute, context = 'lane') {
  const { data, label } = match;
  const blueStates = match.states('blue', minute, indexes);
  const redStates = match.states('red', minute, indexes);
  let groups;
  if (indexes.length === 1) {
    groups = laneGroups(data, blueStates[0], redStates[0], phaseOf(minute), context).groups;
  } else {
    const pairOne = laneGroups(data, blueStates[0], redStates[0], phaseOf(minute), context).groups;
    const pairTwo = laneGroups(data, blueStates[1], redStates[1], phaseOf(minute), context).groups;
    const twoVsTwo = teamGroups(data, blueStates, redStates, phaseOf(minute), context, { a: 1, b: 1 }, { a: label.blue, b: label.red });
    groups = {};
    for (const group of GROUPS) {
      const combined = (pairOne[group.key].score + pairTwo[group.key].score) / 2;
      const source = group.key === 'matchup' || group.key === 'strategy' ? twoVsTwo.groups[group.key]
        : Math.abs(pairOne[group.key].score) >= Math.abs(pairTwo[group.key].score) ? pairOne[group.key] : pairTwo[group.key];
      const score = group.key === 'matchup' ? twoVsTwo.groups.matchup.score : combined;
      groups[group.key] = { score, why: Math.sign(source.score) === Math.sign(score) ? source.why : '' };
    }
  }
  return {
    groups,
    // Small duels swing on a single skill shot.
    score: weighted(groups) + match.rng.normal() * 0.05,
    blueNames: blueStates.map((state) => state.name).join(' + '),
    redNames: redStates.map((state) => state.name).join(' + '),
  };
}

function towerCap(match, minute) {
  if (match.aram) return minute < 3 ? 1 : minute < 6 ? 2 : minute < 9 ? 3 : 5;
  return minute < 14 ? 3 : minute < 20 ? 5 : minute < 25 ? 8 : 11;
}

function towerTotal(match) {
  return match.aram ? 5 : 11;
}

function towerNeed(match, next) {
  if (match.aram) return next <= 1 ? 0 : 0.03 * (next - 1) + (next >= 4 ? 0.02 : 0);
  return next <= 3 ? 0 : 0.03 * (next - 3) + (next >= 10 ? 0.03 : 0);
}

function takeTowers(match, side, minute, count, margin = 1) {
  const before = match.towers[side];
  for (let index = 0; index < count; index += 1) {
    const next = match.towers[side] + 1;
    if (next > towerCap(match, minute) || margin < towerNeed(match, next)) break;
    match.towers[side] = next;
  }
  const taken = match.towers[side] - before;
  if (taken > 0) match.award(side, [0, 1, 2, 3, 4], taken * (match.aram ? 300 : 600));
  return taken;
}

function towerText(match, side, taken) {
  if (taken <= 0) return '';
  const after = match.towers[side];
  const total = towerTotal(match);
  if (after >= total) return ' Trụ nhà chính cuối cùng đã sụp đổ!';
  if (!match.aram && after >= 9) return ` Phá ${taken} trụ, nhà lính bị phá, lính siêu cấp tràn ra (đã phá ${after}/${total} công trình).`;
  return ` Phá ${taken} trụ (đã phá ${after}/${total} công trình).`;
}

const pushPower = (margin) => (margin >= 0.36 ? 3 : margin >= 0.24 ? 2 : margin >= 0.1 ? 1 : 0);

const OBJECTIVES = new Set(['dragon', 'grubs', 'herald', 'baron', 'elder']);

function nextDragon(match) {
  return DRAGONS[match.dragonOrder[match.dragons.blue.length + match.dragons.red.length]];
}

// Gives an objective to a side: buffs, gold, XP, respawn timers. Returns how to call it.
function grantObjective(match, side, reward, minute) {
  const { label } = match;
  const lines = [];
  // Objective bounty: the team that is behind gets extra gold for taking an objective.
  const behind = (match.teamGold(other(side), minute) - match.teamGold(side, minute)) / 1000;
  if (!match.aram && behind >= 3 && ['dragon', 'baron', 'herald', 'grubs'].includes(reward)) {
    const bounty = Math.min(1500, Math.round(behind * 120 / 50) * 50);
    match.award(side, [0, 1, 2, 3, 4], bounty);
    lines.push(`Tiền thưởng mục tiêu: ${label[side]} đang bị dẫn ${behind.toFixed(1)}k nên nhận thêm ${bounty} vàng.`);
  }
  const all = [0, 1, 2, 3, 4];
  const timers = match.timers ?? {};
  const reset = (key, at) => {
    timers[key] = at;
    if (match.setupDelay) delete match.setupDelay[key];
  };
  if (reward === 'dragon') {
    const drake = nextDragon(match);
    const element = match.dragonOrder[match.dragons.blue.length + match.dragons.red.length];
    match.dragons[side].push(element);
    match.buffs[side] += 0.02;
    match.gainXp(side, all, 120 + minute * 4);
    reset('dragon', minute + 5);
    if (match.dragons[side].length === 4) {
      match.soul = { side, element: match.riftElement };
      match.buffs[side] += 0.04;
      reset('dragon', Infinity);
      reset('elder', minute + 6);
      lines.push(`${label[side]} nhận ${DRAGONS[match.riftElement].soul}! Rồng Ngàn Tuổi sẽ xuất hiện sau 6 phút.`);
    } else if (match.dragons[side].length === 3) {
      lines.push(`${label[side]} đã có 3 rồng, chỉ còn một con nữa là có Linh Hồn Rồng!`);
    }
    return { name: `${drake.name} (${drake.effect})`, short: drake.name, lines };
  }
  if (reward === 'grubs') {
    match.grubs[side] += 3;
    match.award(side, [0, 1, 2], 300);
    match.gainXp(side, [0, 1, 2], 90);
    reset('grubs', Infinity);
    return { name: 'cả 3 Ấu Trùng Hư Không (công trụ nhanh hơn)', short: 'Ấu Trùng', lines };
  }
  if (reward === 'herald') {
    match.heralds[side] += 1;
    match.award(side, [0, 1, 2], 400);
    match.gainXp(side, [0, 1, 2], 200);
    reset('herald', Infinity);
    return { name: 'Sứ Giả Khe Nứt', short: 'Sứ Giả', lines };
  }
  if (reward === 'baron') {
    match.barons[side] += 1;
    match.baronUntil[side] = minute + 3;
    match.award(side, all, 1500);
    match.gainXp(side, all, 600);
    reset('baron', minute + 6);
    return { name: 'Baron Nashor (bùa 3 phút, lính được cường hoá)', short: 'Baron', lines };
  }
  // Elder: the team without Soul can turn the whole game around with it.
  match.elders[side] += 1;
  match.elderUntil[side] = minute + 2.5;
  match.gainXp(side, all, 300);
  reset('elder', minute + 6);
  if (match.soul && match.soul.side !== side) lines.push(`RỒNG NGÀN TUỔI vào tay ${label[side]}, đội không có Linh Hồn! Cơ hội lật kèo đã tới!`);
  return { name: 'Rồng Ngàn Tuổi (kết liễu đối thủ máu thấp)', short: 'Rồng Ngàn Tuổi', lines };
}

const FIGHT_OUTCOMES = [
  '{team} thắng giao tranh {score}',
  '{team} áp đảo, giao tranh kết thúc {score}',
  'Giao tranh nghiêng hẳn về {team} ({score})',
  '{team} dọn dẹp chiến trường {score}',
];
const UPSET_OUTCOMES = [
  'LẬT KÈO! {team} thắng giao tranh {score} dù bị đánh giá yếu hơn',
  'Bất ngờ lớn! {team} hạ {other} {score}',
  '{other} vào giao tranh với lợi thế nhưng {team} lật ngược {score}',
];
const UPSET_REASONS = [
  '{name} né được chiêu then chốt và phản công đúng lúc',
  '{name} vào giao tranh từ góc chết, đối phương không kịp xoay xở',
  'đội đang dẫn dàn trận sai vị trí, bị cắt đôi đội hình',
  '{name} bắt trúng mục tiêu quan trọng nhất ngay giây đầu tiên',
  'đội đang dẫn vào giao tranh khi chiêu cuối của tuyến chính còn hồi',
  'đội đang dẫn quá tham, đuổi theo vào vùng không có tầm nhìn',
];

// Who started the fight and how: the winner's champion with the most crowd control.
function fightOpener(match, side, indexes, minute, upset) {
  const { rng } = match;
  const states = match.states(side, minute, indexes);
  const foes = match.states(other(side), minute, indexes);
  const ranked = states
    .map((state, position) => {
      const cc = state.abilities.filter(({ ability }) => Object.keys(ability.cc ?? {}).length);
      return { state, position, cc, weight: cc.length + state.mobility * 0.5 + rng.next() * 1.5 };
    })
    .sort((first, second) => second.weight - first.weight);
  const lead = ranked[0];
  const target = rng.pick(foes);
  const ability = lead.cc.length ? rng.pick(lead.cc).ability : null;
  const spot = rng.pick(match.aram ? SPOTS_ARAM : SPOTS_RIFT);
  if (!ability) {
    return fill(rng.pick(upset ? [
      'Khi tưởng như sắp thua, {name} lao thẳng vào {target}. Cục diện đảo chiều!',
    ] : [
      '{name} lao vào dứt khoát, mở màn giao tranh với {target} ở {spot}.',
      '{name} đi vòng từ {spot} đánh úp {target}.',
    ]), { name: lead.state.name, target: target.name, spot });
  }
  const skill = ability.name;
  return fill(rng.pick(upset ? [
    'Khi tưởng như sắp thua, {name} tung {skill} trúng {target}. Cục diện đảo chiều!',
    '{name} chờ đúng thời điểm ở {spot} rồi tung {skill}, cả đội ùa vào theo!',
  ] : [
    '{name} mở giao tranh bằng {skill} vào {target}.',
    '{name} tung {skill} từ {spot}, {target} không kịp phản ứng.',
    'Giao tranh nổ ra ở {spot} khi {name} dùng {skill}.',
    '{target} bị {name} bắt bằng {skill} và cả đội dồn sát thương.',
    '{target} đứng lệch vị trí, {name} lập tức trừng phạt bằng {skill}.',
  ]), { name: lead.state.name, skill, target: target.name, spot });
}

// A few reasons per fight, rotating through the 13 groups so the same line is not repeated
// after every fight, plus what is new in this fight (buffs, gold, upsets).
function fightReasons(match, { groups, score, paper, swing, winner, upset, goldLead, minute }) {
  const reasons = [];
  if (upset) {
    const states = match.states(winner, minute);
    reasons.push(`Yếu tố bất ngờ: ${fill(match.rng.pick(UPSET_REASONS), { name: match.rng.pick(states).name })}`);
  } else if (Math.abs(swing) > 0.12) {
    reasons.push(`Phong độ: ${match.label[winner]} phối hợp ${match.rng.pick(['cực kỳ ăn ý', 'nhanh hơn một nhịp', 'chuẩn từng giây'])} trong pha này`);
  }
  const lead = winner === 'blue' ? goldLead : -goldLead;
  if (minute <= match.baronUntil[winner]) reasons.push(`Bùa Baron: ${match.label[winner]} đang có bùa, mạnh hơn khi giao tranh và đẩy trụ`);
  else if (minute <= match.elderUntil[winner]) reasons.push(`Rồng Ngàn Tuổi: ${match.label[winner]} kết liễu đối thủ máu thấp`);
  else if (match.soul?.side === winner && match.rng.chance(0.4)) reasons.push(`${DRAGONS[match.soul.element].soul}: ${match.label[winner]} có lợi thế chỉ số`);
  else if (Math.abs(lead) >= 3 && match.rng.chance(0.5)) reasons.push(lead > 0 ? `Vàng: ${match.label[winner]} dẫn ${lead.toFixed(1)}k, trang bị vượt trội` : `Phòng thủ: ${match.label[winner]} bị dẫn ${(-lead).toFixed(1)}k nhưng chơi chắc chắn và chờ đối thủ mắc lỗi`);
  const candidates = topReasons(groups, Math.sign(score) === Math.sign(paper) ? score : paper || score, 13);
  const pool = candidates.length ? candidates : topReasons(groups, score, 13);
  const label = (line) => line.split(':')[0];
  const fresh = [...pool].sort((first, second) => (match.shownReasons.get(label(first)) ?? 0) - (match.shownReasons.get(label(second)) ?? 0));
  for (const line of fresh.slice(0, Math.max(1, 3 - reasons.length))) {
    match.shownReasons.set(label(line), (match.shownReasons.get(label(line)) ?? 0) + 1);
    reasons.push(line);
  }
  return reasons;
}

// A full or partial team fight. Returns the score (positive favours blue).
function teamFight(match, options) {
  const { minute, title, context, reward, indexes = [0, 1, 2, 3, 4], decisive = false, attacker = null } = options;
  const { data, label, rng } = match;
  const blueStates = match.states('blue', minute, indexes);
  const redStates = match.states('red', minute, indexes);
  const homeTurf = (side) => 1 + (match.aram ? 0.09 : 0.07) * Math.max(0, match.towers[other(side)] - (match.aram ? 1 : 3));
  // Baron empowers the team; Elder's execute ends fights on anyone under ~20% health.
  const fightBuff = (side) => (minute <= match.baronUntil[side] ? 1.08 : 1) * (minute <= match.elderUntil[side] ? 1.18 : 1) * homeTurf(side);
  const fightBuffs = { a: fightBuff('blue'), b: fightBuff('red') };
  const { groups } = teamGroups(data, blueStates, redStates, phaseOf(minute), context, fightBuffs, { a: label.blue, b: label.red });
  const goldLead = (match.teamGold('blue', minute) - match.teamGold('red', minute)) / 1000;
  // On paper the stronger side is favoured, but a fight is played by people: a good engage, a
  // dodged skill shot or a bad position swings it. The team behind plays safer around its towers
  // and waits for the leader to overstep, so it gets a small comeback edge.
  const paper = weighted(groups);
  const swing = match.rng.normal() * (match.aram ? 0.12 : 0.11) * (options.swingScale ?? 1);
  const comeback = clamp(-goldLead * 0.006, -0.06, 0.06);
  // edge: the position before the fight (priority, vision, who is hitting the objective).
  let score = paper + swing + comeback + match.form.blue - match.form.red + (options.edge ?? 0);
  let winner = match.winnerOf(score);
  if (decisive && !winner) winner = match.sideOf(score);
  const favourite = Math.abs(paper) >= 0.04 ? (paper > 0 ? 'blue' : 'red') : null;
  const upset = Boolean(winner && favourite && winner !== favourite);
  const highlights = [];
  let outcome = rng.pick(['Hai đội đánh giằng co, không ai chiếm được mục tiêu.', 'Hai bên đổi chiêu rồi cùng rút lui, không ai dám vào trước.', 'Giao tranh hoà, cả hai đội về nhà hồi máu.']);
  if (winner) {
    const loser = other(winner);
    const margin = Math.abs(score);
    const victims = match.aram
      ? clamp(Math.round(2 + margin * 12), 1, indexes.length)
      : clamp(Math.round(1 + margin * 12), 1, indexes.length);
    const losses = match.aram
      ? clamp(Math.round((0.4 - margin) * 6) + 1, 0, victims - 1)
      : clamp(Math.round((0.3 - margin) * 6), 0, victims - 1);
    if (options.intro) highlights.push(options.intro);
    highlights.push(fightOpener(match, winner, indexes, minute, upset));
    if (losses) highlights.push(...killScene(match, { winner: loser, winIdx: indexes, loseIdx: indexes, count: losses, minute }).lines);
    highlights.push(...killScene(match, { winner, winIdx: indexes, loseIdx: indexes, count: victims, minute }).lines);
    if (victims === indexes.length && indexes.length === 5) highlights.push(`ACE! ${label[winner]} xoá sổ toàn bộ đối phương.`);
    // Bounties: the team that is behind earns extra gold for turning a fight around.
    const deficit = (match.teamGold(loser, minute) - match.teamGold(winner, minute)) / 1000;
    if (!match.aram && deficit >= 2.5) {
      const bounty = Math.min(1600, Math.round(deficit * 180 / 50) * 50);
      match.award(winner, indexes, bounty);
      highlights.push(`Tiền thưởng mục tiêu kích hoạt: ${label[winner]} đang bị dẫn ${deficit.toFixed(1)}k vàng nên nhận thêm ${bounty} vàng!`);
    }
    let objectiveSide = winner;
    // A close fight can still lose the objective to a Smite race.
    const objective = OBJECTIVES.has(reward);
    const stealChance = { elder: 0.4, baron: 0.32, dragon: 0.28 }[reward] ?? 0.2;
    // At Elder the desperate team throws its jungler at the pit even when the fight is lost.
    const desperate = reward === 'elder' && match.soul?.side === winner && margin < 0.3 && rng.chance(0.18);
    if (objective && !match.aram && (desperate || (margin < (reward === 'elder' ? 0.1 : 0.07) && rng.chance(stealChance)))) {
      objectiveSide = loser;
      highlights.push(rng.pick([
        `${match.name(loser, 1)} TRỪNG PHẠT CƯỚP MỤC TIÊU! ${label[winner]} thắng giao tranh nhưng mất trắng!`,
        `Không thể tin được! ${match.name(loser, 1)} lao vào hang và cướp mục tiêu ngay trước mũi ${label[winner]}!`,
        `Cuộc đua Trừng Phạt: ${match.name(loser, 1)} nhanh hơn ${match.name(winner, 1)} đúng một khung hình!`,
      ]));
    }
    let towersTaken = 0;
    let rewardText = '';
    if (objective) {
      const granted = grantObjective(match, objectiveSide, reward, minute);
      highlights.push(...granted.lines);
      rewardText = objectiveSide === winner ? `lấy ${granted.name}` : `nhưng ${granted.short} bị ${match.name(loser, 1)} cướp`;
      towersTaken = { dragon: margin >= 0.3 ? 1 : 0, grubs: margin >= 0.2 ? 1 : 0, herald: 1 + (margin >= 0.25 ? 1 : 0), baron: 1 + pushPower(margin), elder: 2 + pushPower(margin) }[reward];
    }
    if (reward === 'siege') {
      towersTaken = pushPower(margin) + (minute <= match.baronUntil[winner] ? 1 : 0) + (match.aram ? 1 : 0);
      rewardText = attacker && winner !== attacker ? 'thủ trụ thành công' : 'công trụ';
      if (attacker && winner !== attacker) towersTaken = 0;
    }
    if (reward === 'teamfight') {
      towersTaken = pushPower(margin) + (decisive ? 4 : 0) + (match.aram ? 1 : 0);
      rewardText = 'đẩy đường';
    }
    if (objectiveSide !== winner && objective) towersTaken = 0;
    const pushMargin = margin + (minute <= match.baronUntil[winner] ? 0.1 : 0) + (minute <= match.elderUntil[winner] ? 0.2 : 0) + (decisive ? 1 : 0);
    const taken = takeTowers(match, winner, minute, towersTaken, pushMargin);
    const held = !taken && ['siege', 'teamfight', 'baron', 'elder'].includes(reward) && !(attacker && winner !== attacker)
      ? ` ${label[loser]} vẫn giữ được trụ nhờ lợi thế phòng thủ.` : '';
    const joiner = rewardText.startsWith('nhưng') ? ', ' : ' và ';
    outcome = `${fill(rng.pick(upset ? UPSET_OUTCOMES : FIGHT_OUTCOMES), { team: label[winner], other: label[loser], score: `${victims}–${losses}` })}${joiner}${rewardText}.${towerText(match, winner, taken)}${held}`;
  }
  match.push({
    kind: 'fight',
    title,
    preview: options.preview,
    previewSide: options.previewSide,
    previewDrake: options.previewDrake,
    // Everyone is in a 5v5, so naming all ten champions again adds nothing.
    matchup: indexes.length === 5 ? '' : `${blueStates.map((state) => state.name).join(', ')} vs ${redStates.map((state) => state.name).join(', ')}`,
    winner,
    score: Math.round(score * 100) / 100,
    outcome,
    highlights,
    reasons: winner ? fightReasons(match, { groups, score, paper, swing, winner, upset, goldLead, minute }) : [],
    groups: groupTable(groups),
  }, minute);
  return score;
}

// The side with better catch tools finds a lone target in the fog of war.
function pickOff(match, minute, usedPicks) {
  const { rng } = match;
  const attempt = (side) => {
    const enemy = other(side);
    const team = match.states(side, minute);
    const foes = match.states(enemy, minute);
    let best = null;
    foes.forEach((target, targetIndex) => {
      const escape = target.mobility * 0.6 + combatProfile(target, team[0]).tricks.length * 0.3 + (frontline(target) ? 0.6 : 0);
      team.forEach((hunter, hunterIndex) => {
        if (usedPicks.has(`${hunter.name}>${target.name}`)) return;
        const profile = combatProfile(hunter, target);
        const power = profile.cc.seconds * 0.5 + profile.burst / target.hp + maxRange(hunter) / 2500 - escape;
        if (!best || power > best.power) best = { power, hunter, target, profile, hunterIndex, targetIndex };
      });
    });
    return best;
  };
  const blue = attempt('blue');
  const red = attempt('red');
  const diff = (blue?.power ?? -9) - (red?.power ?? -9) + rng.normal() * 0.2;
  const side = (!blue && !red) || Math.abs(diff) < (match.aram ? 0.06 : 0.15) ? null : diff > 0 ? 'blue' : 'red';
  let outcome = rng.pick(match.aram ? [
    'Quả cầu tuyết bay trượt, cả hai đội cùng cười.',
    'Một pha ném tuyết trúng nhưng đồng đội không theo kịp. Rút lui!',
  ] : [
    'Hai đội cắm mắt kiểm soát tầm nhìn cẩn thận, không ai bị bắt lẻ.',
    'Một pha phục kích trong bụi bị lộ vì ai đó bấm nhầm chiêu. Hai bên rút lui.',
  ]);
  const highlights = [];
  let reasons = [];
  if (side) {
    const pick = side === 'blue' ? blue : red;
    usedPicks.add(`${pick.hunter.name}>${pick.target.name}`);
    highlights.push(...killScene(match, { winner: side, winIdx: [pick.hunterIndex], loseIdx: [pick.targetIndex], count: 1, minute }).lines);
    const taken = minute >= 18 ? takeTowers(match, side, minute, 1, 0.15) : 0;
    outcome = `${fill(rng.pick(match.aram ? [
      '{hunter} ném tuyết trúng {target} và lao vào kết liễu!',
      '{target} lên nhặt máu, {hunter} đã chờ sẵn.',
    ] : [
      '{hunter} phục kích trong vùng tối, {target} đi một mình và trả giá.',
      '{target} đi cắm mắt một mình, {hunter} đã chờ sẵn trong bụi.',
      '{hunter} xuất hiện từ sương mù chiến tranh, {target} không kịp phản ứng.',
    ]), { hunter: pick.hunter.name, target: pick.target.name })}${taken ? ' Đội tận dụng lợi thế người để đẩy trụ.' : ''}${towerText(match, side, taken)}`;
    reasons = [
      `Khống chế: ${pick.hunter.name} ~${pick.profile.cc.seconds.toFixed(1)}s${pick.profile.cc.kinds.length ? ` (${pick.profile.cc.kinds.map((kind) => CC_LABELS[kind] ?? kind).join(', ')})` : ''}`,
      `Dồn sát thương: ${round(pick.profile.burst)} so với ${round(pick.target.hp)} máu của ${pick.target.name}`,
      `${pick.target.name} có ${pick.target.mobility} kỹ năng lướt${frontline(pick.target) ? ', là tuyến trước nhưng vẫn bị bắt' : ''}`,
    ];
  }
  match.push({ kind: 'pick', preview: 'pick', title: 'Bắt lẻ', matchup: side ? `${(side === 'blue' ? blue : red).hunter.name} vs ${(side === 'blue' ? blue : red).target.name}` : '', winner: side, score: side ? (side === 'blue' ? 0.4 : -0.4) : 0, outcome, reasons, highlights }, minute);
  return side;
}

function finish(match, side, minute, lastScore) {
  if (match.result) return;
  const dominance = clamp(Math.abs(lastScore) / 0.4, 0, 1);
  const end = minute + (match.aram ? 0.8 : 1) + (1 - dominance) * (match.aram ? 0.8 : 1.5);
  match.result = { winner: side, duration: formatTime(end) };
  match.push({
    kind: 'end',
    title: 'Phá nhà chính',
    winner: side,
    score: side === 'blue' ? 1 : -1,
    outcome: `${match.label[side]} phá hủy nhà chính và thắng game! MVP: ${mvp(match, side)}.`,
  }, end);
}

function mvp(match, side) {
  const best = match.units[side]
    .map((unit, index) => ({ index, value: unit.kills * 3 + unit.assists * 1.5 - unit.deaths, unit }))
    .sort((first, second) => second.value - first.value)[0];
  return `${match.tagged(side, best.index)} ${best.unit.kills}/${best.unit.deaths}/${best.unit.assists}`;
}

function checkEnd(match, minute, lastScore) {
  for (const side of SIDES) if (match.towers[side] >= towerTotal(match)) finish(match, side, minute, lastScore);
  return Boolean(match.result);
}

function summary(match) {
  return {
    winner: match.result.winner,
    duration: match.result.duration,
    minutes: match.events.at(-1).minute,
    kills: { ...match.kills },
    dragons: { blue: match.dragons.blue.length, red: match.dragons.red.length },
    events: match.events,
  };
}

// ---------- Objectives: who gets what, and how ----------

const OBJECTIVE_VALUE = { elder: 6, baron: 5, dragon: 3, herald: 2, grubs: 2 };
// Lanes whose priority lets a team move first to the objective (top side or bottom side).
const OBJECTIVE_LANES = { dragon: [2, 3, 4], elder: [2, 3, 4], grubs: [0, 2], herald: [0, 2], baron: [0, 2] };
const OBJECTIVE_FIGHTERS = { dragon: [1, 2, 3, 4], grubs: [0, 1, 2], herald: [0, 1, 2] };

function objectiveLabel(match, objective) {
  if (objective === 'dragon') return nextDragon(match).name;
  return { grubs: 'Ấu Trùng Hư Không', herald: 'Sứ Giả Khe Nứt', baron: 'Baron Nashor', elder: 'Rồng Ngàn Tuổi' }[objective];
}

// Priority around an objective (positive: blue). Lanes that won their matchup push first and walk
// over; the jungler who is ahead controls the river; vision and the overall gold lead count too.
function objectivePriority(match, objective, minute) {
  const lane = (index) => {
    const gold = (match.unitGold('blue', index, minute) - match.unitGold('red', index, minute)) / 1500;
    const level = (match.levelAt(match.units.blue[index], minute) - match.levelAt(match.units.red[index], minute)) * 0.12;
    return clamp(gold + level, -0.6, 0.6);
  };
  const lanes = OBJECTIVE_LANES[objective];
  const laneSide = lanes.reduce((sum, index) => sum + lane(index), 0) / lanes.length;
  const vision = clamp((match.wards.blue - match.wards.red) * 0.01, -0.1, 0.1);
  const gold = clamp((match.teamGold('blue', minute) - match.teamGold('red', minute)) / 16000, -0.12, 0.12);
  return laneSide * 0.4 + lane(1) * 0.25 + vision + gold + match.rng.normal() * 0.15;
}

// Objectives that both teams must fight for, whatever the odds: soul point, Elder, late Baron.
function mustContest(match, objective, minute) {
  if (objective === 'elder') return true;
  if (objective === 'dragon') {
    const most = Math.max(match.dragons.blue.length, match.dragons.red.length);
    return most === 3 || (most === 2 && match.rng.chance(0.5));
  }
  return objective === 'baron' && minute >= 28;
}

const SOLO_LINES = {
  dragon: [
    '{jungle} của {other} lộ diện ở {far}, {team} lập tức kéo xuống ăn lẻ {name}.',
    '{team} đẩy lính đường dưới xong, ăn {name} trong khi {other} còn đang về nhà.',
    '{team} đã dọn sạch mắt quanh hang rồng, ăn {name} mà {other} không hề hay biết.',
  ],
  grubs: [
    '{team} ăn lẻ {name} khi {jungle} của {other} đang ở {far}.',
    'Đường trên và đường giữa của {team} có ưu tiên, cả hai kéo vào hỗ trợ đi rừng ăn {name}.',
  ],
  herald: [
    '{team} ăn lẻ {name} khi {other} còn bận ở {far}.',
    '{team} có ưu tiên đường trên, đánh {name} nhanh gọn rồi mang đi phá trụ.',
  ],
  baron: [
    '{team} lén ăn {name} khi {other} không có tầm nhìn sông trên!',
    '{other} để mất một người ở {far}, {team} lập tức vào hang ăn {name}.',
    '{team} giả vờ đẩy đường dưới rồi quay về ăn lẻ {name}. Cú lừa hoàn hảo!',
  ],
  elder: ['{other} bị dồn về nhà, không thể ra tranh {name}. {team} ăn lẻ!'],
};
const FAR_SPOTS = ['đường trên', 'đường dưới', 'rừng phía trên', 'rừng phía dưới', 'nhà'];
const COMPENSATION = [
  (match, side, minute) => {
    const index = rng3(match);
    match.award(side, [index], 320);
    return `Đổi lại, ${match.name(side, index)} ăn ${2 + Math.floor(match.rng.next() * 3)} mảnh giáp trụ ở ${LANE_LABELS[match.units[side][index].lane]}.`;
  },
  (match, side) => {
    match.award(side, [1], 200);
    match.units[side][1].csBonus += 8;
    return `Đổi lại, ${match.name(side, 1)} vào rừng đối phương lấy ${match.rng.pick(CAMPS)}.`;
  },
  (match, side, minute) => {
    if (minute < 13) return null;
    const taken = takeTowers(match, side, minute, 1, 0.3);
    return taken ? `Đổi lại, ${match.label[side]} đổi trụ ở phía bên kia bản đồ.${towerText(match, side, taken)}` : null;
  },
  (match, side) => `${match.label[side]} chỉ biết đứng nhìn từ xa.`,
];
function rng3(match) {
  return match.rng.pick([0, 2, 3]);
}

// One objective taken with nobody contesting (maybe a lone jungler tries to steal it).
function takeAlone(match, side, objective, minute, { highlights, quiet = false }) {
  const { rng, label } = match;
  const enemy = other(side);
  const name = objectiveLabel(match, objective);
  const stealChance = { baron: 0.1, elder: 0.12 }[objective] ?? 0.07;
  const jungle = match.states(enemy, minute, [1])[0];
  if (rng.chance(stealChance * (jungle.mobility ? 1.3 : 1))) {
    const granted = grantObjective(match, enemy, objective, minute);
    highlights.push(rng.pick([
      `${match.name(enemy, 1)} một mình chui vào từ vùng tối, TRỪNG PHẠT CƯỚP ${name.toUpperCase()}!`,
      `Không ai ngờ ${match.name(enemy, 1)} đang nấp sau tường, ${name} bị cướp ngay trước mũi ${label[side]}!`,
    ]), ...granted.lines);
    if (rng.chance(0.5)) highlights.push(...killScene(match, { winner: side, winIdx: [0, 1, 2, 3, 4], loseIdx: [1], count: 1, minute }).lines);
    else highlights.push(`${match.name(enemy, 1)} thoát ra an toàn. Pha cướp để đời!`);
    return { stolen: true, side: enemy, name: granted.short, text: `${label[side]} định ăn ${name} nhưng bị ${match.name(enemy, 1)} cướp!` };
  }
  const granted = grantObjective(match, side, objective, minute);
  highlights.push(...granted.lines);
  if (objective === 'herald' || objective === 'baron' || objective === 'elder') {
    const towers = takeTowers(match, side, minute, objective === 'herald' ? 1 : 1 + (objective === 'elder' ? 1 : 0), 0.3);
    if (towers) highlights.push(`${label[side]} tận dụng ${granted.short} để đẩy đường.${towerText(match, side, towers)}`);
  }
  const text = quiet ? `${label[side]} lấy ${granted.name}.` : fill(rng.pick(SOLO_LINES[objective]), {
    team: label[side], other: label[enemy], name: granted.name, jungle: match.name(enemy, 1), far: rng.pick(FAR_SPOTS),
  });
  return { stolen: false, side, name: granted.name, text };
}

// A window when one or more objectives are up: the teams decide to fight, trade, take it alone or
// wait. Returns a score for pacing (positive: blue did well).
function objectiveWindow(match, minute, available) {
  const { rng, label } = match;
  const sorted = [...available].sort((first, second) => (OBJECTIVE_VALUE[second] + (mustContest(match, second, minute) ? 2 : 0))
    - (OBJECTIVE_VALUE[first] + (mustContest(match, first, minute) ? 2 : 0)));
  const main = sorted[0];
  const second = sorted[1];
  const prio = objectivePriority(match, main, minute);
  const leader = match.sideOf(prio);
  const sign = (side) => (side === 'blue' ? 1 : -1);
  const forced = mustContest(match, main, minute);

  // Two objectives up at once: take both, trade them, or fight for the bigger one.
  if (second && !forced) {
    const prioTwo = objectivePriority(match, second, minute);
    const leaderTwo = match.sideOf(prioTwo);
    const names = [objectiveLabel(match, main), objectiveLabel(match, second)];
    if (leader === leaderTwo && Math.min(Math.abs(prio), Math.abs(prioTwo)) > 0.3) {
      const highlights = [];
      const first = takeAlone(match, leader, main, minute, { highlights, quiet: true });
      const then = takeAlone(match, leader, second, minute + 0.4, { highlights, quiet: true });
      match.push({
        kind: 'objective', preview: main, previewDrake: names[0], title: `Ăn cả ${names[0]} lẫn ${names[1]}`, winner: leader, score: sign(leader) * 0.4,
        outcome: first.stolen || then.stolen
          ? `${label[leader]} muốn ăn cả hai mục tiêu. ${first.text} ${then.text}`
          : `${label[leader]} kiểm soát toàn bộ bản đồ: ${rng.pick(['ăn', 'lấy'])} ${first.name}, rồi xoay sang ${then.name}. ${label[other(leader)]} bị ép, không thể phản ứng.`,
        highlights,
        reasons: [`Ưu tiên đường: ${label[leader]} thắng cả hai phía bản đồ (đường, đi rừng, tầm nhìn)`, `Vàng: ${label[leader]} ${match.teamGold(leader, minute) >= match.teamGold(other(leader), minute) ? 'đang dẫn' : 'dù bị dẫn vẫn có ưu tiên đường'}`],
      }, minute + 0.4);
      return sign(leader) * 0.4;
    }
    if (leader !== leaderTwo ? rng.chance(0.8) : rng.chance(0.45)) {
      // Each team goes where it is stronger; if one team leads both sides, the other takes what it can.
      const mainSide = leader;
      const secondSide = leader !== leaderTwo ? leaderTwo : other(leader);
      const highlights = [];
      const first = takeAlone(match, mainSide, main, minute, { highlights, quiet: true });
      const then = takeAlone(match, secondSide, second, minute, { highlights, quiet: true });
      match.push({
        kind: 'objective', preview: main, previewDrake: names[0], title: `Đổi mục tiêu: ${names[0]} ↔ ${names[1]}`, winner: null, score: 0,
        outcome: `${rng.pick(['Không ai muốn giao tranh!', 'Hai đội chọn đổi mục tiêu thay vì đánh nhau.', 'Một pha đổi mục tiêu kinh điển!'])} ${first.text} Cùng lúc đó ở phía bên kia bản đồ: ${then.text}`,
        highlights,
        reasons: [
          `${label[mainSide]} có ưu tiên ${OBJECTIVE_LANES[main].includes(3) ? 'phía dưới' : 'phía trên'} bản đồ`,
          `${label[secondSide]} có ưu tiên ${OBJECTIVE_LANES[second].includes(3) ? 'phía dưới' : 'phía trên'} bản đồ`,
        ],
      }, minute);
      return 0;
    }
  }

  // One objective (or the bigger one of two): take it alone, wait, or fight.
  if (!forced && Math.abs(prio) > 0.36) {
    const highlights = [];
    const taken = takeAlone(match, leader, main, minute, { highlights });
    const loser = other(leader);
    const compensation = !taken.stolen && main !== 'baron' ? rng.pick(COMPENSATION)(match, loser, minute) : null;
    match.push({
      kind: 'objective', preview: main, previewDrake: objectiveLabel(match, main), title: taken.stolen ? `Cướp ${objectiveLabel(match, main)}!` : `Ăn lẻ ${objectiveLabel(match, main)}`,
      winner: taken.stolen ? loser : leader, score: sign(taken.stolen ? loser : leader) * 0.3,
      outcome: `${taken.text}${compensation ? ` ${compensation}` : ''}`,
      highlights,
      reasons: taken.stolen
        ? [`${match.name(loser, 1)} tính đúng thời điểm Trừng Phạt`, `${label[leader]} chủ quan, không cắm mắt quanh hang`]
        : [`Ưu tiên: ${label[leader]} thắng các đường gần ${objectiveLabel(match, main)} và kiểm soát tầm nhìn`, `${label[loser]} không đủ lực để ra tranh chấp`],
    }, minute);
    return sign(taken.stolen ? loser : leader) * 0.3;
  }
  if (!forced && Math.abs(prio) < 0.08 && rng.chance(0.45)) {
    match.push({
      kind: 'note', title: '', winner: null, score: 0,
      outcome: rng.pick([
        `Hai đội dàn trận quanh ${objectiveLabel(match, main)} nhưng không ai dám vào trước. Mục tiêu vẫn còn đó…`,
        `${label.blue} và ${label.red} cắm mắt quanh ${objectiveLabel(match, main)}, chờ đối phương sơ hở.`,
      ]),
    }, minute);
    match.retry[main] = minute + rng.between(0.9, 1.5);
    return 0;
  }
  const late = minute >= 14 || forced || main === 'baron' || main === 'elder';
  const indexes = late ? [0, 1, 2, 3, 4] : OBJECTIVE_FIGHTERS[main];
  const name = objectiveLabel(match, main);
  let edge = clamp(prio * 0.35, -0.12, 0.12);
  let intro = null;
  let title = late ? `Giao tranh tổng ở ${name}` : `Tranh ${name}`;
  // Baron bait: the team on Baron is hit from behind while the boss still hits them.
  if (main === 'baron' && rng.chance(0.3)) {
    edge = -sign(leader) * 0.07;
    intro = rng.pick([
      `${label[leader]} vào ăn Baron khi chưa đủ tầm nhìn, ${label[other(leader)]} bọc hậu!`,
      `${label[leader]} đánh Baron, máu Baron còn một nửa thì ${label[other(leader)]} ập tới từ hai phía!`,
    ]);
    title = 'Baron bị đánh úp';
  }
  if (main === 'elder') {
    intro = match.soul && rng.chance(0.6)
      ? `${label[other(match.soul.side)]} không còn gì để mất: thua là thua game, thắng là có cơ hội lật kèo.`
      : 'Giao tranh sinh tử ở Rồng Ngàn Tuổi!';
  }
  const before = match.timers[main];
  const score = teamFight(match, {
    minute, title, context: late ? 'teamfight' : 'objective', reward: main, indexes, edge, intro,
    swingScale: main === 'elder' ? 2 : main === 'baron' ? 1.2 : 1,
    preview: main, previewDrake: name,
  });
  if (match.timers[main] === before) match.retry[main] = minute + rng.between(0.8, 1.4);
  // A clean win lets the winner rotate to the second objective as well.
  if (second && Math.abs(score) >= 0.22 && match.timers[second] <= minute + 0.5 && Math.max(match.towers.blue, match.towers.red) < towerTotal(match)) {
    const side = score > 0 ? 'blue' : 'red';
    const highlights = [];
    const taken = takeAlone(match, side, second, minute + 0.5, { highlights, quiet: true });
    match.push({
      kind: 'objective', preview: null, title: `Xoay sang ${objectiveLabel(match, second)}`, winner: taken.stolen ? other(side) : side, score: sign(side) * 0.2,
      outcome: taken.stolen ? taken.text : `Thắng giao tranh xong, ${label[side]} xoay sang lấy luôn ${taken.name}. ${label[other(side)]} còn đang chờ hồi sinh.`,
      highlights,
      reasons: [`${label[side]} thắng giao tranh nên đối phương không thể ra tranh chấp`],
    }, minute + 0.5);
  }
  return score;
}

// ---------- Summoner's Rift ----------

export function simulateGame(data, setup) {
  const match = createMatch(data, setup, 'rift');
  const { rng, label } = match;
  const elements = rng.shuffle(Object.keys(DRAGONS));
  match.riftElement = elements[2];
  match.dragonOrder = [elements[0], elements[1], ...Array(20).fill(elements[2])];
  const laneIndexes = { top: [0], jungle: [1], mid: [2], bottom: [3, 4] };
  const laneResults = {};
  const usedPicks = new Set();

  // 0:00 Overview.
  {
    const blueStates = match.states('blue', 18);
    const redStates = match.states('red', 18);
    const strategy = strategyGroup(blueStates, redStates, label.blue, label.red);
    const timing = (side) => {
      const value = match.units[side].reduce((sum, unit) => sum + (data.scaling.get(unit.championId) ?? data.scalingMedian), 0) / 5;
      return value <= data.scalingLow * 1.04 ? 'đầu trận' : value >= data.scalingHigh * 0.97 ? 'cuối trận' : 'giữa trận';
    };
    const reasons = SIDES.map((side, index) => `${label[side]}: đội hình ${ARCHETYPE_LABELS[strategy.archetypes[index]]}, mạnh nhất ${timing(side)} (${match.units[side].map((unit) => `${unit.skin ?? unit.name} – ${scalingLabel(data, unit.championId).toLowerCase()}`).join(', ')})`);
    reasons.push(`Chiến thuật: ${strategy.why}`);
    reasons.push(`Bản đồ: ${DRAGONS[elements[0]].name} xuất hiện đầu tiên, Khe Nứt sẽ biến đổi theo ${DRAGONS[match.riftElement].name}.`);
    match.push({ kind: 'info', title: 'Trận đấu bắt đầu', matchup: `${blueStates.map((state) => state.name).join(', ')} vs ${redStates.map((state) => state.name).join(', ')}`, winner: null, score: 0, outcome: rng.pick(['Hai đội rời bệ đá cổ, lính đầu tiên xuất hiện lúc 0:30.', 'Chào mừng đến với Summoner\'s Rift! Hai đội đã vào vị trí.', 'Trận đấu bắt đầu, khán giả đã sẵn sàng.']), reasons }, 0);
  }

  // ~1:00 Level 1 invade: only aggressive early teams try it.
  {
    const minute = rng.between(0.9, 1.2);
    const { score, groups } = (() => {
      const blueStates = match.states('blue', 1.5, [0, 1, 2, 3, 4]);
      const redStates = match.states('red', 1.5, [0, 1, 2, 3, 4]);
      const result = teamGroups(data, blueStates, redStates, 'early', 'skirmish', { a: 1, b: 1 }, { a: label.blue, b: label.red });
      return { score: weighted(result.groups), groups: result.groups };
    })();
    if (Math.abs(score) > 0.05 && rng.chance(0.55)) {
      const side = score > 0 ? 'blue' : 'red';
      const margin = Math.abs(score);
      const highlights = margin > 0.1 ? killScene(match, { winner: side, winIdx: [0, 1, 2, 3, 4], loseIdx: [0, 1, 2, 3, 4], count: 1, minute }).lines : [];
      match.award(side, [1], 120);
      match.push({
        kind: 'skirmish', preview: 'invade', previewSide: side, title: 'Invade cấp 1', winner: side, score: side === 'blue' ? 0.3 : -0.3,
        outcome: margin > 0.1 ? `${label[side]} invade thành công và lấy luôn mạng đầu!` : `${label[side]} invade, cướp một bãi quái rồi rút về an toàn.`,
        highlights, reasons: topReasons(groups, score, 2),
      }, minute);
    } else {
      match.push({ kind: 'note', title: '', winner: null, score: 0, outcome: rng.pick([
        'Hai đội cắm mắt cửa rừng, không ai dám invade cấp 1.',
        'Cả hai đội chọn đánh dây quái an toàn, không có pha invade nào.',
      ]) }, minute);
    }
  }

  // 1:30 Jungle start and route.
  {
    const camp = { hp: 1500, armor: 20, mr: 20 };
    const clear = (side) => {
      const state = match.states(side, 3, [1])[0];
      const target = { ...camp, mobility: 0, abilities: [], effects: new Set(), tenacity: 0, spell: 'flash', profile: { melee: true } };
      const offense = combatProfile(state, target);
      const aoe = state.abilities.filter(({ ability }) => ability.aoe && ability.damage.length).length;
      return { state, power: (offense.dps * (1 + 0.25 * aoe) + offense.burst / 6) * (1 + offense.heal / 200), aoe };
    };
    const blue = clear('blue');
    const red = clear('red');
    const score = ratioScore(blue.power, red.power, 2.5) * 0.5;
    const winner = match.winnerOf(score);
    if (winner) {
      match.award(winner, [1], 150);
      match.gainXp(winner, [1], 120);
    }
    const fast = winner === 'blue' ? blue : red;
    const slow = winner === 'blue' ? red : blue;
    const route = (side) => (rng.chance(0.5) ? `${match.name(side, 1)} bắt đầu ở Bùa ${rng.pick(['Đỏ', 'Xanh'])}, hướng về phía ${rng.pick(['đường trên', 'đường dưới'])}` : `${match.name(side, 1)} dọn full rừng`);
    match.push({
      kind: 'jungle',
      title: 'Khởi đầu rừng',
      matchup: `${blue.state.name} vs ${red.state.name}`,
      winner,
      score: Math.round(score * 100) / 100,
      outcome: winner ? `${fast.state.name} dọn bãi quái nhanh hơn, lên cấp 3 trước ${slow.state.name}.` : 'Hai người đi rừng dọn rừng với tốc độ ngang nhau.',
      reasons: [
        `Lộ trình: ${route('blue')}; ${route('red')}.`,
        ...(winner ? [`Tốc độ dọn rừng: ${fast.state.name} ~${round(fast.power)} so với ~${round(slow.power)} sát thương/giây lên quái`] : []),
      ],
    }, 1.5);
  }

  const laneEvents = (minute, title, withKills) => {
    for (const [lane, indexes] of Object.entries(laneIndexes)) {
      const context = lane === 'jungle' ? 'skirmish' : 'lane';
      const { groups, score, blueNames, redNames } = laneScore(match, indexes, minute, context);
      const winner = match.winnerOf(score);
      const highlights = [];
      let outcome;
      if (!winner) {
        outcome = rng.pick(['Kèo cân bằng, hai bên chia đều lính và kinh nghiệm.', 'Hai bên đổi máu qua lại, chưa ai chiếm ưu thế.']);
      } else {
        const loser = other(winner);
        const winnerNames = winner === 'blue' ? blueNames : redNames;
        const loserNames = winner === 'blue' ? redNames : blueNames;
        const margin = Math.abs(score);
        if (withKills && margin >= 0.12) {
          highlights.push(...killScene(match, { winner, winIdx: indexes, loseIdx: indexes, count: 1, minute }).lines);
          outcome = lane === 'jungle'
            ? `${winnerNames} thắng giao tranh trong rừng.`
            : rng.pick([`${winnerNames} tung chiêu cuối đè bẹp ${loserNames}.`, `${winnerNames} tất tay cấp 6, ${loserNames} không kịp tốc biến.`]);
        } else {
          outcome = lane === 'jungle'
            ? `${winnerNames} dọn rừng nhanh hơn và cướp bãi quái của ${loserNames}.`
            : rng.pick([`${winnerNames} ép đường, ăn nhiều lính hơn ${loserNames}.`, `${winnerNames} cấu máu liên tục, ${loserNames} phải đứng sau lính.`]);
        }
        match.award(winner, indexes, 200 * margin + 80);
        for (const index of indexes) {
          match.units[winner][index].csBonus += round(margin * 18 + match.rng.between(0, 4));
          match.units[loser][index].csBonus -= round(margin * 22 + match.rng.between(0, 5));
        }
        // The winner pushes the wave and soaks XP; the loser is zoned away from it.
        match.gainXp(winner, indexes, margin * 350);
        match.gainXp(loser, indexes, -margin * 350);
      }
      laneResults[lane] = (laneResults[lane] ?? 0) + score;
      const curve = withKills && indexes.length === 1 ? laneCurve(data, match.units.blue[indexes[0]], match.units.red[indexes[0]]) : null;
      match.push({
        kind: 'lane',
        preview: withKills ? 'lane6' : 'lane',
        curve,
        curveText: curve ? curveText(curve, blueNames, redNames) : null,
        title: `${title} · ${lane === 'bottom' ? 'Đường dưới' : LANE_LABELS[lane]}`,
        matchup: `${blueNames} vs ${redNames}`,
        winner,
        score: Math.round(score * 100) / 100,
        outcome,
        highlights,
        reasons: winner ? topReasons(groups, score) : [],
        groups: groupTable(groups),
      }, minute);
      minute += 0.25;
    }
  };

  const gank = (side, minute) => {
    const enemy = other(side);
    const jungler = match.states(side, minute, [1])[0];
    let best = null;
    for (const [index, lane] of [[0, 'top'], [2, 'mid'], [3, 'bottom']]) {
      const ally = match.states(side, minute, [index])[0];
      const target = match.states(enemy, minute, [index])[0];
      const allyCc = combatProfile(ally, target).cc.seconds;
      const gankProfile = combatProfile(jungler, target);
      const escape = target.mobility * 0.6 + (target.profile.melee ? 0 : 0.2) + combatProfile(target, jungler).tricks.length * 0.3;
      const killTime = target.hp / Math.max(1, combatProfile(ally, target).dps + gankProfile.dps);
      const vision = (match.wards[enemy] - match.wards[side]) * 0.02;
      const power = (gankProfile.cc.seconds + allyCc) * 0.6 + gankProfile.burst / target.hp - escape - killTime / 8 + jungler.mobility * 0.2 - vision;
      if (!best || power > best.power) best = { power, index, lane, ally, target, gank: gankProfile, escape };
    }
    const success = best.power + rng.normal() * 0.35 > 0.6;
    const highlights = [];
    let outcome;
    if (success) {
      highlights.push(...killScene(match, { winner: side, winIdx: [1, best.index], loseIdx: [best.index], count: 1, minute }).lines);
      outcome = rng.pick([
        `${jungler.name} từ vùng tối lao ra gank ${LANE_LABELS[best.lane]} cùng ${best.ally.name}.`,
        `${jungler.name} gank ${LANE_LABELS[best.lane]} đúng lúc ${best.target.name} đẩy lính quá sâu.`,
      ]);
    } else {
      match.award(enemy, [best.index], 150);
      outcome = rng.pick([
        `${jungler.name} gank ${LANE_LABELS[best.lane]} nhưng ${best.target.name} thoát được${best.target.mobility ? ' nhờ kỹ năng lướt' : ' bằng Tốc Biến'}.`,
        `${jungler.name} bị mắt của ${match.label[enemy]} phát hiện, pha gank ${LANE_LABELS[best.lane]} thất bại.`,
      ]);
    }
    const reasons = [
      `Khống chế: ${jungler.name} ~${best.gank.cc.seconds.toFixed(1)}s${best.gank.cc.kinds.length ? ` (${best.gank.cc.kinds.map((kind) => CC_LABELS[kind] ?? kind).join(', ')})` : ''}`,
      `Dồn sát thương: ${round(best.gank.burst)} so với ${round(best.target.hp)} máu của ${best.target.name}`,
      `Khả năng thoát: ${best.target.name} có ${best.target.mobility} kỹ năng lướt${best.escape >= 0.8 ? ', rất khó bắt' : ''}`,
    ];
    match.push({ kind: 'gank', preview: 'gank', previewName: jungler.name, title: `Gank · ${jungler.name}`, matchup: `${jungler.name} + ${best.ally.name} vs ${best.target.name}`, winner: success ? side : enemy, score: success ? (side === 'blue' ? 0.5 : -0.5) : (side === 'blue' ? -0.2 : 0.2), outcome, reasons, highlights }, minute);
  };

  const scuttle = (minute) => {
    const { score, groups, blueNames, redNames } = laneScore(match, [1, 2], minute, 'skirmish');
    const winner = match.winnerOf(score);
    if (winner) match.award(winner, [1], 140);
    match.push({
      kind: 'skirmish', preview: 'scuttle', title: 'Tranh Cua Kỳ Cục', matchup: `${blueNames} vs ${redNames}`, winner, score: Math.round(score * 100) / 100,
      outcome: winner
        ? rng.pick([`${match.name(winner, 1)} lấy Cua cùng sự hỗ trợ của ${match.name(winner, 2)}.`, `${match.name(winner, 1)} đánh Cua ngay trước mặt ${match.name(other(winner), 1)}, mạnh mẽ!`])
        : 'Hai người đi rừng mỗi người lấy một Cua, chia đều sông.',
      reasons: winner ? topReasons(groups, score, 2).concat(`${match.name(winner, 1)} và ${match.name(winner, 2)} mạnh hơn khi đụng độ ở sông`).slice(0, 2) : [],
    }, minute);
  };

  // Optional side stories: which happen and when depends on the seed and the teams.
  const sideStories = [];
  const dive = (minute) => {
    const lane = rng.pick(['top', 'mid', 'bottom']);
    const indexes = laneIndexes[lane];
    const leader = match.sideOf(laneResults[lane] ?? 0);
    if (Math.abs(laneResults[lane] ?? 0) < 0.05) return;
    const attackers = [...indexes, 1];
    const { score, groups } = laneScore(match, indexes, minute, 'lane');
    const strength = Math.abs(score) + Math.abs(laneResults[lane]) * 0.5 + 0.05;
    const success = strength > 0.18;
    const highlights = success
      ? killScene(match, { winner: leader, winIdx: attackers, loseIdx: indexes, count: 1, minute }).lines
      : killScene(match, { winner: other(leader), winIdx: indexes, loseIdx: attackers, count: 1, minute }).lines;
    match.push({
      kind: 'skirmish', preview: 'dive', previewName: match.name(leader, indexes[0]), title: `Lặn trụ · ${LANE_LABELS[lane]}`, winner: success ? leader : other(leader),
      score: success === (leader === 'blue') ? 0.3 : -0.3,
      outcome: success
        ? `${label[leader]} lặn trụ ${LANE_LABELS[lane]} thành công, trụ không kịp bắn ai.`
        : rng.pick([`${label[leader]} lặn trụ ${LANE_LABELS[lane]} nhưng bị trụ bắn ngược. Tham quá!`, `Pha lặn trụ ${LANE_LABELS[lane]} của ${label[leader]} thất bại thảm hại.`]),
      highlights,
      reasons: [`${label[leader]} đang thắng đường ${LANE_LABELS[lane]} và có người đi rừng hỗ trợ`, ...(success ? topReasons(groups, score, 1) : ['Lợi thế chưa đủ lớn để lặn trụ an toàn'])],
    }, minute);
  };
  const roam = (minute) => {
    const side = match.sideOf(laneResults.mid ?? 0);
    const roamer = match.states(side, minute, [2])[0];
    const target = rng.pick([0, 3]);
    const success = roamer.mobility > 0 && Math.abs(laneResults.mid ?? 0) > 0.04;
    const highlights = success ? killScene(match, { winner: side, winIdx: [2, target], loseIdx: [target], count: 1, minute }).lines : [];
    if (!success) match.award(other(side), [2], 200);
    match.push({
      kind: 'skirmish', preview: 'roam', previewName: roamer.name, title: `Đảo đường · ${roamer.name}`, winner: success ? side : other(side),
      score: success === (side === 'blue') ? 0.25 : -0.25,
      outcome: success
        ? `${roamer.name} đảo xuống ${LANE_LABELS[match.units[side][target].lane]} tạo lợi thế người.`
        : `${roamer.name} đảo đường nhưng không bắt được ai, ${match.name(other(side), 2)} tranh thủ ăn lính và đẩy trụ giữa.`,
      highlights,
      reasons: [`${roamer.name} có ${roamer.mobility} kỹ năng lướt${success ? ' và đang thắng đường giữa nên rảnh tay đi hỗ trợ' : ', chưa đủ lợi thế để đảo đường'}`],
    }, minute);
  };
  const counterJungle = (minute) => {
    const { score, groups, blueNames, redNames } = laneScore(match, [1], minute, 'skirmish');
    const side = match.sideOf(score);
    match.award(side, [1], 250);
    match.units[side][1].csBonus += 8;
    match.push({
      kind: 'skirmish', title: 'Đột kích rừng', matchup: `${blueNames} vs ${redNames}`, winner: side, score: side === 'blue' ? 0.2 : -0.2,
      outcome: rng.pick([
        `${match.name(side, 1)} vào rừng đối phương lấy trộm ${rng.pick(CAMPS)}, ${match.name(other(side), 1)} đến nơi chỉ còn bãi trống.`,
        `${match.name(side, 1)} đọc được lộ trình của ${match.name(other(side), 1)} và cướp sạch nửa rừng.`,
      ]),
      reasons: topReasons(groups, score || 0.01, 2).concat(`${match.name(side, 1)} mạnh hơn khi đụng độ trong rừng`).slice(0, 2),
    }, minute);
  };
  const visionWar = (minute) => {
    const support = (side) => match.states(side, minute, [4])[0];
    const value = (side) => support(side).mobility * 0.3 + (['catcher', 'warden', 'enchanter'].includes(support(side).profile.roles[0]) ? 0.5 : 0) + match.wards[side] * 0.02;
    const side = match.sideOf(value('blue') - value('red'));
    match.wards[side] += 4;
    match.wardsCleared[side] += 3;
    match.push({
      kind: 'skirmish', title: 'Cuộc chiến tầm nhìn', winner: side, score: side === 'blue' ? 0.15 : -0.15,
      reasons: [`${match.name(side, 4)} là hỗ trợ ${['catcher', 'warden', 'enchanter'].includes(support(side).profile.roles[0]) ? 'chuyên kiểm soát tầm nhìn' : 'cơ động hơn'}; tổng mắt đã cắm ${match.wards[side]} so với ${match.wards[other(side)]}`],
      outcome: `${match.name(side, 4)} dọn ${3 + Math.floor(rng.next() * 3)} con mắt của ${label[other(side)]} và cắm ${match.wardName[side]} khắp rừng. Đối phương mù ở nửa bản đồ.`,
    }, minute);
  };
  sideStories.push(dive, roam, counterJungle, visionWar);

  // Objective timers (real game): Dragon 5:00 then 5 min after each kill, Voidgrubs 8:00 (gone at
  // 13:45), Rift Herald 14:00 (gone at 19:45), Baron 20:00 then 6 min, Elder 6 min after a Soul.
  match.timers = { dragon: 5, grubs: 8, herald: 14, baron: 20, elder: Infinity };
  match.retry = {};
  match.setupDelay = {};
  const DESPAWN = { grubs: 13.75, herald: 19.75 };
  const SETUP = { dragon: [0.1, 0.9], grubs: [0.2, 2.6], herald: [0.2, 1.6], baron: [0.3, 1.5], elder: [0.2, 0.8] };
  // When can the teams next play for this objective? (spawn + time to set up vision and push lanes)
  const windowAt = (objective) => {
    const timer = match.timers[objective];
    if (!Number.isFinite(timer)) return Infinity;
    match.setupDelay[objective] ??= rng.between(...SETUP[objective]);
    const at = Math.max(timer + match.setupDelay[objective], match.retry[objective] ?? 0);
    return at >= (DESPAWN[objective] ?? Infinity) ? Infinity : at;
  };
  const despawn = (until) => {
    for (const [objective, at] of Object.entries(DESPAWN)) {
      if (Number.isFinite(match.timers[objective]) && until >= at) {
        match.timers[objective] = Infinity;
        match.push({ kind: 'note', title: '', winner: null, score: 0, outcome: objective === 'grubs'
          ? 'Ấu Trùng Hư Không đã biến mất, không đội nào lấy được.'
          : 'Sứ Giả Khe Nứt rời đi, nhường chỗ cho Baron Nashor.' }, at);
      }
    }
  };
  // Every objective that is up (or about to spawn) when a window opens is in play together.
  const runWindow = (objectives, at) => {
    const available = objectives.filter((objective) => match.timers[objective] <= at + 0.6 && windowAt(objective) < Infinity);
    const start = Math.max(at, ...available.map((objective) => match.timers[objective]));
    return objectiveWindow(match, start, available);
  };
  const lastMinute = () => match.events.at(-1).minute;

  // Early game: which plays happen, by whom and when is drawn from the seed, so no two games
  // follow the same script.
  laneEvents(rng.between(2.6, 3.6), 'Đi đường cấp 3', false);
  if (rng.chance(0.7)) scuttle(rng.between(3.7, 4.6));
  const firstGanker = rng.pick(SIDES);
  if (rng.chance(0.85)) gank(firstGanker, rng.between(4.3, 6));

  // 5:00–20:00: a random mix of lane stories interleaved with objective windows as they come up.
  const stories = rng.shuffle(sideStories);
  const outerTowers = (start) => {
    let minute = start;
    for (const [lane, indexes] of [['top', [0]], ['mid', [2]], ['bottom', [3, 4]]]) {
      const { groups, score: raw, blueNames, redNames } = laneScore(match, indexes, minute, 'siege');
      const score = raw * 0.7 + clamp(laneResults[lane] ?? 0, -0.5, 0.5) * 0.3;
      const winner = match.winnerOf(score);
      let outcome = `Đường ${LANE_LABELS[lane]} giằng co, trụ ngoài của cả hai bên vẫn đứng vững.`;
      if (winner) {
        const grubBoost = match.grubs[winner] ? 0.05 : 0;
        const taken = takeTowers(match, winner, minute, 1, Math.abs(score) + grubBoost);
        match.award(winner, indexes, 480);
        outcome = `${winner === 'blue' ? blueNames : redNames} ăn ${Math.min(5, 2 + round(Math.abs(score) * 10))} mảnh giáp trụ${taken ? ' và phá trụ ngoài' : ''} đường ${LANE_LABELS[lane]}.${taken ? towerText(match, winner, taken) : ''}${taken && grubBoost ? ' Ấu Trùng Hư Không giúp phá trụ nhanh hơn.' : ''}`;
      }
      match.push({ kind: 'tower', preview: 'tower', title: `Công trụ ngoài · ${LANE_LABELS[lane]}`, matchup: `${blueNames} vs ${redNames}`, winner, score: Math.round(score * 100) / 100, outcome, reasons: winner ? topReasons(groups, score) : [], groups: groupTable(groups) }, minute);
      minute += 0.4;
    }
  };
  const agenda = [
    { at: rng.between(6.4, 8), run: (at) => laneEvents(at, 'Đi đường cấp 6 (có chiêu cuối)', true) },
    { at: rng.between(11.2, 15), run: (at) => outerTowers(at) },
  ];
  if (rng.chance(0.8)) agenda.push({ at: rng.between(8.4, 10.8), run: (at) => gank(rng.chance(0.65) ? other(firstGanker) : rng.pick(SIDES), at) });
  if (rng.chance(0.45)) agenda.push({ at: rng.between(11, 14.5), run: (at) => gank(rng.pick(SIDES), at) });
  if (rng.chance(0.4)) agenda.push({ at: rng.between(7.5, 10), run: (at) => scuttle(at) });
  const storyCount = 2 + Math.floor(rng.next() * 3);
  for (let index = 0; index < storyCount; index += 1) {
    agenda.push({ at: rng.between(9.5, 19.4), run: (at) => stories[index % stories.length](at) });
  }
  if (rng.chance(0.85)) agenda.push({ at: rng.between(15.5, 19), run: (at) => pickOff(match, at, usedPicks) });
  if (rng.chance(0.3)) agenda.push({ at: rng.between(13, 18), run: (at) => pickOff(match, at, usedPicks) });
  agenda.sort((first, second) => first.at - second.at);
  const midObjectives = ['dragon', 'grubs', 'herald'];
  match.lastScore = 0;
  while (agenda.length) {
    const clock = lastMinute() + 0.3;
    const nextObjective = Math.min(...midObjectives.map(windowAt));
    if (nextObjective < agenda[0].at && nextObjective < 19.9) {
      const at = Math.max(clock, nextObjective);
      despawn(at);
      const due = midObjectives.filter((objective) => windowAt(objective) <= at + 0.6);
      if (due.length) match.lastScore = runWindow(due, at);
      continue;
    }
    const item = agenda.shift();
    const at = Math.max(clock, item.at);
    despawn(at);
    item.run(at);
  }
  despawn(20);

  // Late game: Baron, Dragon or Elder when they are up, otherwise sieges, picks and split pushes.
  const leaderSide = (at) => {
    const lead = match.teamGold('blue', at) - match.teamGold('red', at) + (match.towers.blue - match.towers.red) * 800;
    return match.sideOf(lead);
  };
  const dominance = (score) => clamp(Math.abs(score) / 0.4, 0, 1);
  const lateObjectives = () => ['baron', 'elder', ...(match.soul ? [] : ['dragon'])];
  let minute = Math.max(lastMinute() + 0.5, 20.3 + (1 - dominance(match.lastScore)) * 1);
  // The next play comes sooner when a team holds Elder or Baron: it pushes before the buff ends.
  const nextMinute = () => {
    let next = lastMinute() + 1.2 + (1 - dominance(match.lastScore)) * 1.6 + rng.between(0, 0.5);
    for (const side of SIDES) {
      const until = Math.max(match.elderUntil[side], match.baronUntil[side]);
      if (until > lastMinute() + 0.6) next = Math.min(next, lastMinute() + rng.between(0.6, Math.min(1.4, until - lastMinute() - 0.2)));
    }
    return next;
  };
  while (!match.result) {
    // A team with Elder or Baron runs at the towers while the buff lasts.
    const buffed = SIDES.find((side) => minute <= match.elderUntil[side] || (minute <= match.baronUntil[side] && rng.chance(0.75)));
    if (minute >= 36 && !buffed) {
      match.lastScore = teamFight(match, { minute, title: 'Giao tranh quyết định', context: 'teamfight', reward: 'teamfight', decisive: true, preview: 'teamfight' });
      if (checkEnd(match, minute, match.lastScore)) break;
      minute = lastMinute() + 2;
      continue;
    }
    const soon = Math.min(...lateObjectives().map(windowAt));
    if (buffed) {
      const elder = minute <= match.elderUntil[buffed];
      match.lastScore = teamFight(match, {
        minute, title: `${label[buffed]} công trụ với ${elder ? 'bùa Rồng Ngàn Tuổi' : 'bùa Baron'}`, context: 'siege', reward: 'siege', attacker: buffed,
        edge: (buffed === 'blue' ? 1 : -1) * (elder ? 0.1 : 0.03), preview: 'siege', previewSide: buffed,
      });
    } else if (soon <= minute + 0.6 && rng.chance(0.8)) {
      match.lastScore = runWindow(lateObjectives(), Math.max(minute, soon));
    } else {
      const options = [['siege', 1.5], ['pick', 1.2], ['teamfight', 0.8]];
      if (minute > 24) options.push(['split', 0.9]);
      const totalWeight = options.reduce((sum, [, weight]) => sum + weight, 0);
      let roll = rng.next() * totalWeight;
      const kind = options.find(([, weight]) => (roll -= weight) < 0)?.[0] ?? 'siege';
      if (kind === 'pick') pickOff(match, minute, usedPicks);
      else if (kind === 'split') splitPush(match, minute);
      else {
        const attacker = leaderSide(minute);
        match.lastScore = teamFight(match, kind === 'siege'
          ? { minute, title: `${label[attacker]} công trụ`, context: 'siege', reward: 'siege', attacker, preview: 'siege', previewSide: attacker }
          : { minute, title: 'Giao tranh tổng giữa bản đồ', context: 'teamfight', reward: 'teamfight', preview: 'teamfight' });
      }
    }
    if (checkEnd(match, lastMinute(), match.lastScore)) break;
    minute = nextMinute();
  }
  return summary(match);
}

// A top laner (or whoever duels best) splits a side lane while the rest hold mid.
function splitPush(match, minute) {
  const { rng, label } = match;
  const side = rng.pick(SIDES);
  const enemy = other(side);
  const mine = match.states(side, minute, [0])[0];
  const theirs = match.states(enemy, minute, [0])[0];
  const { groups } = laneGroups(match.data, mine, theirs, phaseOf(minute), 'lane');
  const score = weighted(groups) + rng.normal() * 0.07;
  const success = score > 0.03;
  const highlights = success
    ? killScene(match, { winner: side, winIdx: [0], loseIdx: [0], count: score > 0.15 ? 1 : 0, minute }).lines
    : killScene(match, { winner: enemy, winIdx: [0], loseIdx: [0], count: score < -0.1 ? 1 : 0, minute }).lines;
  const taken = success ? takeTowers(match, side, minute, 1, Math.abs(score) + 0.1) : 0;
  match.push({
    kind: 'skirmish', preview: 'split', previewName: mine.name, title: `Đẩy lẻ · ${mine.name}`, matchup: `${mine.name} vs ${theirs.name}`,
    winner: success ? side : enemy, score: success === (side === 'blue') ? 0.25 : -0.25,
    outcome: success
      ? `${mine.name} đẩy lẻ đường bên, ${theirs.name} ra chặn nhưng thua kèo.${towerText(match, side, taken)}`
      : `${mine.name} đẩy lẻ nhưng ${theirs.name} chặn đứng và đẩy ngược. ${label[enemy]} kiểm soát đường bên.`,
    highlights,
    reasons: topReasons(groups, score, 2),
  }, minute);
}

// ---------- ARAM (Howling Abyss) ----------

export function simulateAram(data, setup) {
  const match = createMatch(data, setup, 'aram');
  const { rng, label } = match;
  {
    const blueStates = match.states('blue', 10);
    const redStates = match.states('red', 10);
    const strategy = strategyGroup(blueStates, redStates, label.blue, label.red);
    match.push({
      kind: 'info', title: 'Vực Gió Hú', winner: null, score: 0,
      matchup: `${blueStates.map((state) => state.name).join(', ')} vs ${redStates.map((state) => state.name).join(', ')}`,
      outcome: rng.pick(['Chào mừng đến Vực Gió Hú! Một đường, năm tướng, không có đường lui.', 'Hai đội lao ra cây cầu băng, ARAM bắt đầu!']),
      reasons: [
        ...SIDES.map((side, index) => `${label[side]}: đội hình ${ARCHETYPE_LABELS[strategy.archetypes[index]]} (${match.units[side].map((unit) => unit.skin ?? unit.name).join(', ')})`),
        `Chiến thuật: ${strategy.why}`,
      ],
    }, 0);
  }
  const dominance = (score) => clamp(Math.abs(score) / 0.4, 0, 1);
  let minute = 1.2;
  let lastScore = 0;
  let fights = 0;
  const usedPicks = new Set();
  while (!match.result) {
    const decisive = minute >= 18;
    const kind = decisive ? 'decisive' : fights === 0 ? rng.pick(['poke', 'poke', 'teamfight', 'siege']) : rng.pick(['teamfight', 'teamfight', 'siege', 'poke', 'snowball']);
    if (kind === 'snowball') {
      pickOff(match, minute, usedPicks);
      match.events.at(-1).title = 'Ném tuyết bắt lẻ';
    } else if (kind === 'poke') {
      const blueStates = match.states('blue', minute);
      const redStates = match.states('red', minute);
      const range = (states) => states.reduce((sum, state) => sum + maxRange(state), 0) / states.length;
      const { groups } = teamGroups(data, blueStates, redStates, phaseOf(minute * 2), 'aram', { a: 1, b: 1 }, { a: label.blue, b: label.red });
      const score = weighted(groups) * 0.6 + ratioScore(range(blueStates), range(redStates), 2) * 0.4 + rng.normal() * 0.06;
      const winner = match.winnerOf(score);
      if (winner) match.award(winner, [0, 1, 2, 3, 4], 250);
      match.push({
        kind: 'skirmish', title: 'Cấu rỉa trên cầu', winner, score: Math.round(score * 100) / 100,
        outcome: winner
          ? `${label[winner]} cấu rỉa hiệu quả, ${label[other(winner)]} phải nhặt máu liên tục. ${rng.pick(['Bãi máu bị giành sạch.', 'Ai đó lao lên nhặt máu và suýt chết.'])}`
          : 'Hai đội cấu rỉa qua lại, máu ai cũng lưng chừng.',
        reasons: winner ? [`Tầm đánh trung bình: ${round(range(blueStates))} so với ${round(range(redStates))}`, ...topReasons(groups, score, 2)] : [],
      }, minute);
      lastScore = score;
    } else {
      const attacker = match.sideOf(match.teamGold('blue', minute) + match.towers.blue * 800 - match.teamGold('red', minute) - match.towers.red * 800);
      lastScore = teamFight(match, kind === 'siege'
        ? { minute, title: `${label[attacker]} đẩy trụ`, context: 'aram', reward: 'siege', attacker, preview: 'aramSiege', previewSide: attacker }
        : { minute, title: decisive ? 'Giao tranh quyết định' : rng.pick(['Giao tranh tổng trên cầu', 'Lao vào giao tranh', 'Giao tranh ở bãi máu']), context: 'aram', reward: 'teamfight', decisive, preview: 'aramFight' });
    }
    fights += 1;
    if (checkEnd(match, minute, lastScore)) break;
    minute += 0.8 + (1 - dominance(lastScore)) * 0.6 + rng.between(0, 0.3);
  }
  return summary(match);
}
