// Deterministic team-battle engine. Every result is derived from champion kits, stats, levels and
// items; there is no randomness, so the same two drafts and builds always produce the same game.
import { LANES, LANE_LABELS, laneFit } from './draft.js';

// Analysis groups and starting weights (Player Skill is dropped because nobody controls the
// champions; its 5% went to Matchup and Skill Analysis).
export const GROUPS = [
  { key: 'identity', label: 'Chất tướng', weight: 5 },
  { key: 'matchup', label: 'Tương quan đối đầu', weight: 18 },
  { key: 'stats', label: 'Chỉ số chiến đấu', weight: 5 },
  { key: 'damage', label: 'Phân tích sát thương', weight: 10 },
  { key: 'skill', label: 'Bộ kỹ năng', weight: 17 },
  { key: 'survival', label: 'Khả năng sống sót', weight: 10 },
  { key: 'mobility', label: 'Cơ động & khống chế', weight: 5 },
  { key: 'scaling', label: 'Sức mạnh theo thời gian', weight: 10 },
  { key: 'items', label: 'Trang bị', weight: 7 },
  { key: 'spells', label: 'Phép bổ trợ', weight: 3 },
  { key: 'environment', label: 'Điều kiện giao tranh', weight: 3 },
  { key: 'counter', label: 'Hệ thống khắc chế', weight: 5 },
  { key: 'strategy', label: 'Chiến thuật đội hình', weight: 2 },
];

export const ROLE_LABELS = {
  assassin: 'Sát thủ',
  burst: 'Pháp sư dồn sát thương',
  battlemage: 'Pháp sư giao tranh',
  artillery: 'Pháp sư cấu rỉa',
  marksman: 'Xạ thủ',
  skirmisher: 'Đấu sĩ solo',
  juggernaut: 'Đấu sĩ trâu',
  diver: 'Đấu sĩ áp sát',
  vanguard: 'Tank mở giao tranh',
  warden: 'Tank bảo vệ',
  enchanter: 'Hỗ trợ tăng sức mạnh',
  catcher: 'Bắt lẻ, khống chế',
  specialist: 'Lối chơi đặc biệt',
};

const CC_LABELS = {
  stun: 'choáng', knockup: 'hất tung', root: 'trói chân', suppress: 'áp chế', charm: 'mê hoặc',
  fear: 'hoảng sợ', taunt: 'khiêu khích', sleep: 'ru ngủ', polymorph: 'biến hình', silence: 'câm lặng',
  ground: 'ngăn lướt', pull: 'kéo', knockback: 'đẩy lùi',
};

const SPELL_LABELS = {
  ignite: 'Thiêu Đốt', teleport: 'Dịch Chuyển', smite: 'Trừng Phạt', heal: 'Hồi Máu',
  exhaust: 'Kiệt Sức', barrier: 'Lá Chắn',
};

// How strongly a subclass is designed to beat another (Riot class design, used one way only; the
// score is attacker-vs-defender minus defender-vs-attacker).
const ROLE_COUNTERS = {
  assassin: { marksman: 0.7, artillery: 0.7, burst: 0.5, enchanter: 0.6, battlemage: 0.3 },
  burst: { marksman: 0.4, artillery: 0.2, skirmisher: 0.2 },
  battlemage: { juggernaut: 0.3, vanguard: 0.3, diver: 0.2, skirmisher: 0.2 },
  artillery: { juggernaut: 0.6, battlemage: 0.3, warden: 0.3, vanguard: 0.2 },
  marksman: { juggernaut: 0.4, vanguard: 0.4, warden: 0.3 },
  skirmisher: { juggernaut: 0.4, marksman: 0.3, enchanter: 0.3, burst: 0.2 },
  juggernaut: { vanguard: 0.3, warden: 0.3, diver: 0.2 },
  diver: { artillery: 0.6, marksman: 0.4, burst: 0.3, enchanter: 0.4 },
  vanguard: { artillery: 0.3, marksman: 0.3, burst: 0.3 },
  warden: { assassin: 0.6, diver: 0.5, skirmisher: 0.2 },
  enchanter: { diver: 0.3, skirmisher: 0.2, assassin: 0.2 },
  catcher: { marksman: 0.4, burst: 0.4, artillery: 0.5 },
  specialist: {},
};

const LANE_INCOME = { top: 380, jungle: 360, mid: 400, bottom: 420, support: 240 };
const LEVEL_BY_MINUTE = [
  [0, 1], [1.5, 2], [2.5, 3], [4, 4], [5.5, 5], [7, 6], [8.5, 7], [10, 8], [11.5, 9], [13, 10],
  [15, 11], [17, 12], [19, 13], [21.5, 14], [24, 15], [27, 16], [30, 17], [34, 18],
];

// Gold value of one point of each item stat, used to judge item efficiency for a champion.
const STAT_GOLD = {
  ad: 35, ap: 20, hp: 2.67, armor: 20, mr: 18, attackSpeed: 25, crit: 40, critDamage: 20,
  lethality: 30, armorPen: 41, magicPen: 31, magicPenPercent: 46, haste: 26.7, lifesteal: 37.5,
  omnivamp: 40, moveSpeed: 12, moveSpeedPercent: 39, healShieldPower: 50, tenacity: 20, mana: 1.4,
  hpRegen: 3, manaRegen: 5,
};

const clamp = (value, min = -1, max = 1) => Math.min(max, Math.max(min, value));
const round = (value) => Math.round(value);
const ratioScore = (mine, theirs, base = 3) => clamp(Math.log(Math.max(mine, 1e-6) / Math.max(theirs, 1e-6)) / Math.log(base));
const formatTime = (minutes) => {
  const seconds = Math.round(minutes * 60);
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
};

export function levelAtMinute(minute) {
  for (let index = LEVEL_BY_MINUTE.length - 1; index >= 0; index -= 1) {
    if (minute >= LEVEL_BY_MINUTE[index][0]) return LEVEL_BY_MINUTE[index][1];
  }
  return 1;
}

function minuteForLevel(level) {
  return LEVEL_BY_MINUTE.find(([, value]) => value >= level)?.[0] ?? 34;
}

function growth(level) {
  const steps = level - 1;
  return steps * (0.7025 + 0.0175 * steps);
}

function pickValue(values, rank, level) {
  if (!values?.length) return 0;
  if (values.length === 1) return values[0];
  if (values.length === 18) return values[clamp(level - 1, 0, 17)];
  if (rank <= 0) return values[Math.min(values.length - 1, Math.floor(((level - 1) / 18) * values.length))];
  return values[clamp(rank - 1, 0, values.length - 1)];
}

export function createBattleData(combat) {
  const data = {
    version: combat.version,
    champions: combat.champions,
    items: combat.items,
    itemsById: new Map(combat.items.map((item) => [item.id, item])),
    scaling: new Map(),
  };
  // Scaling index: strength with a full build at 18 relative to strength at level 6 with one item.
  const dummy = (level) => ({ hp: 600 + 95 * (level - 1), armor: 30 + 4.5 * (level - 1), mr: 30 + 2 * (level - 1) });
  const indexes = [];
  for (const championId of Object.keys(combat.champions)) {
    const items = recommendBuild(data, championId);
    const early = soloPower(championState(data, { championId, lane: 'mid', items }, 6, 3200), dummy(6));
    const late = soloPower(championState(data, { championId, lane: 'mid', items }, 18, 17000), dummy(18));
    const index = late / Math.max(early, 1);
    data.scaling.set(championId, index);
    indexes.push(index);
  }
  indexes.sort((first, second) => first - second);
  data.scalingLow = indexes[Math.floor(indexes.length * 0.3)];
  data.scalingHigh = indexes[Math.floor(indexes.length * 0.7)];
  data.scalingMedian = indexes[Math.floor(indexes.length / 2)];
  return data;
}

export function scalingLabel(data, championId) {
  const index = data.scaling.get(championId) ?? data.scalingMedian;
  if (index <= data.scalingLow) return 'Mạnh đầu trận';
  if (index >= data.scalingHigh) return 'Mạnh cuối trận';
  return 'Mạnh giữa trận';
}

// ---------- Items ----------

function primaryRole(profile) {
  return profile.roles[0] ?? 'specialist';
}

function statWeights(profile) {
  // Blend the weights of every subclass the champion belongs to (primary role counts double).
  const roles = profile.roles.includes('marksman')
    ? ['marksman', ...profile.roles.filter((role) => role !== 'marksman')]
    : profile.roles.length ? profile.roles : ['specialist'];
  const blended = {};
  roles.forEach((role, index) => {
    const share = (index === 0 ? 2 : 1) / (roles.length + 1);
    for (const [stat, weight] of Object.entries(roleWeights(role, profile))) blended[stat] = (blended[stat] ?? 0) + weight * share;
  });
  // Kits that scale with critical strikes (Yasuo, Yone, Tryndamere...) want crit over lethality.
  const critKit = profile.damageType === 'physical'
    && profile.abilities.some((ability) => ability.flags.critScaling && ability.damage.length + (ability.key === 'P' ? 1 : 0) > 0);
  if (critKit) {
    blended.crit = Math.max(blended.crit ?? 0, 1.1);
    blended.attackSpeed = Math.max(blended.attackSpeed ?? 0, 0.7);
    if (blended.lethality) blended.lethality *= 0.3;
  }
  return blended;
}

function roleWeights(role, profile) {
  const magic = profile.damageType === 'magic';
  const weights = {
    marksman: { ad: 1, attackSpeed: 1, crit: 1.2, critDamage: 1, lifesteal: 0.5, armorPen: 0.6, moveSpeed: 0.2, moveSpeedPercent: 0.3 },
    assassin: magic
      ? { ap: 1, magicPen: 1.2, magicPenPercent: 0.8, haste: 0.6, hp: 0.15, moveSpeed: 0.2 }
      : { ad: 1, lethality: 1.4, haste: 0.6, hp: 0.15, moveSpeed: 0.2, armorPen: 0.4 },
    burst: { ap: 1, magicPen: 1, magicPenPercent: 0.9, haste: 0.7, mana: 0.25, hp: 0.15 },
    battlemage: { ap: 1, haste: 0.7, hp: 0.5, magicPenPercent: 0.7, magicPen: 0.6, mana: 0.3, armor: 0.2, mr: 0.2 },
    artillery: { ap: 1, haste: 0.8, magicPen: 0.9, magicPenPercent: 0.8, mana: 0.35 },
    skirmisher: magic
      ? { ap: 0.9, attackSpeed: 0.6, hp: 0.5, haste: 0.4, omnivamp: 0.5, magicPen: 0.5 }
      : { ad: 0.9, attackSpeed: 0.6, hp: 0.5, haste: 0.4, lifesteal: 0.5, omnivamp: 0.5, crit: 0.4, armorPen: 0.4 },
    juggernaut: magic
      ? { ap: 0.7, hp: 0.9, haste: 0.6, armor: 0.4, mr: 0.4, omnivamp: 0.3 }
      : { ad: 0.8, hp: 0.9, haste: 0.6, armor: 0.4, mr: 0.4, omnivamp: 0.4, armorPen: 0.3 },
    diver: magic
      ? { ap: 0.8, hp: 0.7, haste: 0.7, armor: 0.4, mr: 0.4, magicPen: 0.3 }
      : { ad: 0.8, hp: 0.7, haste: 0.7, armor: 0.4, mr: 0.4, lethality: 0.4, omnivamp: 0.3 },
    vanguard: { hp: 1, armor: 1, mr: 1, haste: 0.6, moveSpeed: 0.2, tenacity: 0.3 },
    warden: { hp: 1, armor: 1, mr: 1, haste: 0.7, healShieldPower: 0.3, tenacity: 0.3 },
    enchanter: { healShieldPower: 1.2, haste: 0.8, ap: 0.5, mana: 0.3, manaRegen: 0.6, moveSpeed: 0.2 },
    catcher: { hp: 0.7, haste: 0.8, armor: 0.5, mr: 0.5, ap: 0.3, moveSpeed: 0.3 },
    specialist: magic
      ? { ap: 1, haste: 0.6, hp: 0.4, magicPen: 0.6, magicPenPercent: 0.6 }
      : { ad: 1, attackSpeed: 0.5, hp: 0.4, haste: 0.5, crit: 0.4 },
  }[role];
  return { ...(weights ?? { ad: 1, ap: 1, hp: 0.5 }) };
}

function enemyContext(data, enemyIds) {
  const profiles = enemyIds.map((id) => data.champions[id]).filter(Boolean);
  const count = Math.max(profiles.length, 1);
  const physical = profiles.filter((profile) => profile.damageType === 'physical').length / count;
  const healers = profiles.filter((profile) => profile.abilities.some((ability) => ability.heal)).length;
  const tanks = profiles.filter((profile) => profile.ratings.toughness >= 3
    || ['vanguard', 'warden', 'juggernaut'].includes(primaryRole(profile))).length;
  const assassins = profiles.filter((profile) => ['assassin', 'burst', 'diver'].includes(primaryRole(profile))).length;
  const hardCc = profiles.filter((profile) => profile.abilities.some((ability) => Object.keys(ability.cc).some((type) => type !== 'pull' && type !== 'knockback'))).length;
  return { physical: profiles.length ? physical : 0.5, magic: profiles.length ? 1 - physical : 0.5, healers, tanks, assassins, hardCc, known: profiles.length > 0 };
}

function itemScore(item, profile, weights, context, taken) {
  let value = 0;
  for (const [stat, amount] of Object.entries(item.stats)) {
    let weight = weights[stat] ?? 0;
    if (context.known && (stat === 'armor' || stat === 'mr')) {
      const share = stat === 'armor' ? context.physical : context.magic;
      const durable = (weights.hp ?? 0) >= 0.4;
      weight = Math.max(weight * (0.4 + share * 1.2), share >= 0.6 && durable ? 0.35 : 0);
    }
    if (stat === 'tenacity' && context.hardCc >= 3) weight = Math.max(weight, 0.5);
    value += weight * (STAT_GOLD[stat] ?? 0) * amount;
  }
  let score = value / item.cost;
  const effects = new Set(item.effects);
  const fresh = (effect) => effects.has(effect) && !taken.has(effect);
  const dealsDamage = (weights.ad ?? 0) + (weights.ap ?? 0) >= 0.5;
  if (fresh('antiHeal') && dealsDamage) score += 0.12 * context.healers;
  if (fresh('stasis') && profile.damageType === 'magic') score += 0.05 + 0.06 * context.assassins;
  if (fresh('spellShield')) score += 0.03 + 0.03 * context.hardCc;
  if (fresh('revive')) score += 0.06;
  if ((fresh('maxHealthDamage') || fresh('tankBonus')) && dealsDamage) score += 0.05 * context.tanks;
  if (fresh('apAmp') && (weights.ap ?? 0) >= 0.9) score += 0.25;
  if ((fresh('armorShred') || fresh('magicShred')) && dealsDamage) score += 0.03 * context.tanks;
  return score;
}

// Recommended six-slot build in purchase order. `fixed` keeps the player's chosen slots and only
// fills the empty ones; `enemyIds` lets it react (armor vs AD teams, anti-heal vs healers...).
export function recommendBuild(data, championId, enemyIds = [], fixed = []) {
  const profile = data.champions[championId];
  const weights = statWeights(profile);
  const context = enemyContext(data, enemyIds);
  const slots = Array.from({ length: 6 }, (_, index) => fixed[index] ?? null);
  const chosen = new Set(slots.filter(Boolean));
  const taken = new Set();
  const dampen = (item) => {
    for (const stat of Object.keys(item.stats)) if (weights[stat]) weights[stat] *= 0.85;
    for (const effect of item.effects) taken.add(effect);
  };
  for (const id of chosen) {
    const item = data.itemsById.get(id);
    if (item) dampen(item);
  }
  const hasBoots = () => [...chosen].some((id) => data.itemsById.get(id)?.boots);
  const best = (filter) => {
    let top = null;
    for (const item of data.items) {
      if (chosen.has(item.id) || !filter(item)) continue;
      const score = itemScore(item, profile, weights, context, taken);
      if (!top || score > top.score) top = { score, item };
    }
    return top?.item ?? null;
  };
  const order = [0, 1, 2, 3, 4, 5].filter((index) => !slots[index]);
  for (const index of order) {
    const wantBoots = !hasBoots() && (index === 1 || order.at(-1) === index);
    const item = best((candidate) => (wantBoots ? candidate.boots : !candidate.boots));
    if (!item) continue;
    slots[index] = item.id;
    chosen.add(item.id);
    dampen(item);
  }
  return slots;
}

export function validateBuild(data, items) {
  if (!Array.isArray(items) || items.length !== 6) return 'Mỗi tướng có đúng 6 ô trang bị.';
  const picked = items.filter(Boolean);
  if (picked.some((id) => !data.itemsById.has(id))) return 'Có trang bị không hợp lệ.';
  if (new Set(picked).size !== picked.length) return 'Không thể mua trùng một trang bị.';
  if (picked.filter((id) => data.itemsById.get(id).boots).length > 1) return 'Chỉ được mua một đôi giày.';
  return null;
}

// ---------- Champion state ----------

function summonerSpell(profile, lane) {
  const role = primaryRole(profile);
  if (lane === 'jungle') return 'smite';
  if (lane === 'top') return ['skirmisher', 'juggernaut', 'diver'].includes(role) && profile.melee ? 'teleport' : 'ignite';
  if (lane === 'mid') return ['assassin', 'burst', 'skirmisher'].includes(role) ? 'ignite' : 'teleport';
  if (lane === 'bottom') return role === 'marksman' ? 'heal' : 'barrier';
  return ['enchanter', 'warden'].includes(role) ? 'exhaust' : 'ignite';
}

function abilityPriority(profile) {
  const potency = (ability) => ability.damage.reduce((sum, part) => sum + (part.base?.at(-1) ?? 0)
    + 100 * ((part.ap?.at(-1) ?? 0) + (part.ad?.at(-1) ?? 0) + (part.bonusAd?.at(-1) ?? 0)), 0)
    + (ability.heal || ability.shield ? 60 : 0);
  return ['Q', 'W', 'E']
    .map((key) => ({ key, ability: profile.abilities.find((candidate) => candidate.key === key) }))
    .sort((first, second) => (second.ability ? potency(second.ability) : -1) - (first.ability ? potency(first.ability) : -1))
    .map(({ key }) => key);
}

export function abilityRanks(profile, level) {
  const ranks = { P: 0, Q: 0, W: 0, E: 0, R: level >= 16 ? 3 : level >= 11 ? 2 : level >= 6 ? 1 : 0 };
  const order = abilityPriority(profile);
  const cap = Math.ceil(level / 2);
  let points = level - ranks.R;
  for (const key of order.slice(0, Math.min(points, 3))) ranks[key] = 1;
  points -= Math.min(points, 3);
  for (const key of order) {
    const add = Math.max(0, Math.min(points, Math.min(5, cap) - ranks[key]));
    ranks[key] += add;
    points -= add;
  }
  return ranks;
}

function itemsOwned(data, itemIds, gold) {
  let budget = Math.max(0, gold - 500);
  const owned = [];
  for (const id of itemIds) {
    const item = data.itemsById.get(id);
    if (!item || budget <= 0) continue;
    const fraction = Math.min(1, budget / item.cost);
    owned.push({ item, fraction });
    budget -= item.cost;
  }
  return owned;
}

export function championState(data, unit, level, gold, buffs = 1) {
  const profile = data.champions[unit.championId];
  const owned = itemsOwned(data, unit.items ?? [], gold);
  const total = {};
  const effects = new Set();
  for (const { item, fraction } of owned) {
    for (const [stat, value] of Object.entries(item.stats)) total[stat] = (total[stat] ?? 0) + value * fraction;
    if (fraction >= 1) for (const effect of item.effects) effects.add(effect);
  }
  const base = (pair) => pair[0] + pair[1] * growth(level);
  const baseHp = base(profile.stats.hp);
  const baseAd = base(profile.stats.ad);
  const bonusAttackSpeed = profile.stats.attackSpeed[1] * growth(level) + (total.attackSpeed ?? 0);
  let ap = total.ap ?? 0;
  if (effects.has('apAmp')) ap *= 1.3;
  const state = {
    championId: unit.championId,
    name: profile.name,
    profile,
    lane: unit.lane,
    level,
    gold,
    owned,
    effects,
    spell: unit.spell ?? summonerSpell(profile, unit.lane),
    ranks: abilityRanks(profile, level),
    baseHp,
    hp: (baseHp + (total.hp ?? 0)) * buffs,
    armor: (base(profile.stats.armor) + (total.armor ?? 0)) * buffs,
    mr: (base(profile.stats.mr) + (total.mr ?? 0)) * buffs,
    baseAd,
    ad: (baseAd + (total.ad ?? 0)) * buffs,
    bonusAd: (total.ad ?? 0) * buffs,
    ap: ap * buffs,
    attackSpeed: Math.min(2.5, profile.stats.attackSpeed[0] + profile.stats.attackSpeedRatio * (bonusAttackSpeed / 100)),
    crit: Math.min(100, total.crit ?? 0),
    critDamage: 1.75 + (total.critDamage ?? 0) / 100,
    lethality: total.lethality ?? 0,
    armorPen: Math.min(60, total.armorPen ?? 0),
    magicPen: total.magicPen ?? 0,
    magicPenPercent: Math.min(60, total.magicPenPercent ?? 0),
    haste: total.haste ?? 0,
    lifesteal: total.lifesteal ?? 0,
    omnivamp: total.omnivamp ?? 0,
    healShieldPower: total.healShieldPower ?? 0,
    tenacity: Math.min(60, total.tenacity ?? 0),
    moveSpeed: (profile.stats.moveSpeed + (total.moveSpeed ?? 0)) * (1 + (total.moveSpeedPercent ?? 0) / 100),
    range: profile.stats.range,
  };
  state.bonusHp = state.hp - baseHp;
  state.abilities = profile.abilities
    .map((ability) => ({ ability, rank: ability.key === 'P' ? 0 : state.ranks[ability.key] }))
    .filter(({ ability, rank }) => ability.key === 'P' || rank > 0);
  state.mobility = state.abilities.filter(({ ability }) => ability.flags.dash || ability.flags.blink).length;
  return state;
}

// ---------- Combat maths ----------

function mitigation(type, attacker, target) {
  if (type === 'true') return 1;
  const physical = () => {
    const lethal = attacker.lethality * (0.6 + 0.4 * attacker.level / 18);
    const armor = target.armor * (1 - attacker.armorPen / 100) - lethal;
    return armor >= 0 ? 100 / (100 + armor) : 2 - 100 / (100 - armor);
  };
  const magic = () => {
    const mr = target.mr * (1 - attacker.magicPenPercent / 100) - attacker.magicPen;
    return mr >= 0 ? 100 / (100 + mr) : 2 - 100 / (100 - mr);
  };
  if (type === 'physical') return physical();
  if (type === 'magic') return magic();
  return (physical() + magic()) / 2;
}

function formulaAmount(formula, attacker, target, rank) {
  const level = attacker.level;
  const value = (key) => pickValue(formula[key], rank, level);
  return value('base')
    + value('ad') * attacker.ad
    + value('bonusAd') * attacker.bonusAd
    + value('ap') * attacker.ap
    + value('bonusHp') * attacker.bonusHp
    + value('maxHp') * attacker.hp
    + value('armor') * attacker.armor
    + value('bonusArmor') * Math.max(0, attacker.armor - 40)
    + value('bonusMr') * Math.max(0, attacker.mr - 35)
    + (target ? value('targetMaxHp') * target.hp
      + value('targetCurrentHp') * target.hp * 0.7
      + value('targetMissingHp') * target.hp * 0.4 : 0);
}

function hitChance(ability, target) {
  return ability.reliable ? 1 : clamp(0.85 - 0.07 * target.mobility, 0.55, 0.9);
}

function abilityDamage(state, entry, target) {
  const { ability, rank } = entry;
  return ability.damage.reduce((sum, part) => {
    const amount = Math.max(0, formulaAmount(part, state, target, rank));
    return sum + amount * mitigation(part.type, state, target);
  }, 0) * hitChance(ability, target);
}

function effectiveCooldown(state, entry) {
  const cooldown = pickValue(entry.ability.cooldown, entry.rank, state.level);
  if (!cooldown) return entry.ability.key === 'P' ? 6 : 10;
  return Math.max(1, cooldown * 100 / (100 + state.haste));
}

function autoAttackDamage(state, target) {
  let damage = state.ad * (1 + (state.crit / 100) * (state.critDamage - 1)) * mitigation('physical', state, target);
  if (state.effects.has('onHit')) damage += (15 + 2 * state.level) * mitigation('magic', state, target);
  if (state.effects.has('maxHealthDamage')) damage += 0.03 * target.hp * mitigation('physical', state, target);
  if (state.effects.has('missingHealthDamage')) damage += 0.02 * target.hp * mitigation('physical', state, target);
  return damage;
}

function ccSeconds(state, target) {
  const immune = target.abilities.some(({ ability }) => ability.flags.ccImmune) ? 0.6 : 1;
  let total = 0;
  const kinds = new Set();
  for (const entry of state.abilities) {
    for (const [type, duration] of Object.entries(entry.ability.cc)) {
      total += duration * hitChance(entry.ability, target);
      kinds.add(type);
    }
    total += (entry.ability.slow / 100) * 0.6;
  }
  return { seconds: total * (1 - target.tenacity / 100) * immune, kinds: [...kinds] };
}

function healingPerSecond(state, enemy, dps) {
  const antiHeal = enemy.effects.has('antiHeal') || enemy.spell === 'ignite' ? 0.6 : 1;
  let heal = (state.lifesteal / 100) * autoAttackDamage(state, enemy) * state.attackSpeed + (state.omnivamp / 100) * dps;
  for (const entry of state.abilities) {
    if (!entry.ability.heal) continue;
    heal += formulaAmount(entry.ability.heal, state, enemy, entry.rank) / effectiveCooldown(state, entry);
  }
  heal += (state.profile.stats.hpRegen[0] + state.profile.stats.hpRegen[1] * growth(state.level)) / 5;
  return heal * (1 + state.healShieldPower / 100) * antiHeal;
}

function shieldAmount(state, enemy) {
  let shield = 0;
  for (const entry of state.abilities) {
    if (entry.ability.shield) shield += formulaAmount(entry.ability.shield, state, enemy, entry.rank);
  }
  if (state.effects.has('lifeline')) shield += 150 + 12 * state.level;
  if (state.spell === 'barrier') shield += 105 + 21 * state.level;
  if (state.spell === 'heal') shield += 80 + 15 * state.level;
  return shield * (1 + state.healShieldPower / 100);
}

function defensiveTricks(state) {
  const tricks = [];
  for (const { ability } of state.abilities) {
    if (ability.flags.untargetable) tricks.push(`không thể bị chọn (${ability.name})`);
    if (ability.flags.invulnerable) tricks.push(`bất tử tạm thời (${ability.name})`);
    if (ability.flags.spellShield) tricks.push(`chặn kỹ năng (${ability.name})`);
    if (ability.flags.revive) tricks.push(`hồi sinh (${ability.name})`);
  }
  for (const { item, fraction } of state.owned) {
    if (fraction < 1) continue;
    if (item.effects.includes('stasis')) tricks.push(`hoá vàng (${item.name})`);
    if (item.effects.includes('spellShield')) tricks.push(`chặn kỹ năng (${item.name})`);
    if (item.effects.includes('revive')) tricks.push(`hồi sinh (${item.name})`);
  }
  return tricks;
}

// Offensive and defensive numbers of `state` fighting `enemy`.
export function combatProfile(state, enemy) {
  const parts = state.abilities.map((entry) => ({ entry, damage: abilityDamage(state, entry, enemy) }));
  const auto = autoAttackDamage(state, enemy);
  const combo = parts.reduce((sum, part) => sum + part.damage, 0);
  const ignite = state.spell === 'ignite' ? 70 + 20 * state.level : 0;
  const burst = combo + auto * 2 + ignite;
  const abilityDps = parts
    .filter(({ entry }) => entry.ability.key !== 'R')
    .reduce((sum, { entry, damage }) => sum + damage / effectiveCooldown(state, entry), 0);
  const dps = auto * state.attackSpeed + abilityDps;
  const trueOrPercent = parts.some(({ entry }) => entry.ability.damage.some((part) => part.type === 'true' || part.targetMaxHp || part.targetMissingHp));
  const cc = ccSeconds(state, enemy);
  const tricks = defensiveTricks(state);
  const shield = shieldAmount(state, enemy);
  const heal = healingPerSecond(state, enemy, dps);
  const reviveMultiplier = tricks.some((trick) => trick.startsWith('hồi sinh')) ? 1.3 : 1;
  const reduction = state.abilities.some(({ ability }) => ability.flags.damageReduction) ? 1.12 : 1;
  const strongest = parts.reduce((top, part) => (part.damage > (top?.damage ?? 0) ? part : top), null);
  return {
    burst, dps, auto, combo, trueOrPercent, cc, tricks, shield, heal, reviveMultiplier, reduction,
    strongest: strongest?.damage ? strongest.entry.ability.name : null,
    effectiveHp: (state.hp + shield) * reviveMultiplier * reduction,
  };
}

function avoidance(defenderTricks) {
  let multiplier = 1;
  for (const trick of defenderTricks) {
    if (trick.startsWith('không thể bị chọn') || trick.startsWith('bất tử') || trick.startsWith('hoá vàng')) multiplier *= 0.85;
    if (trick.startsWith('chặn kỹ năng')) multiplier *= 0.9;
  }
  return Math.max(0.6, multiplier);
}

function approachTime(attacker, defender) {
  if (!attacker.profile.melee || defender.profile.melee) return 0;
  const gap = Math.max(0, defender.range - attacker.range);
  return (gap / attacker.moveSpeed) * (attacker.mobility > 0 ? 0.35 : 1);
}

// Seconds `attacker` needs to kill `defender` in a straight fight.
function timeToKill(attacker, defender, offense, defense) {
  const exhausted = defender.spell === 'exhaust' ? 0.85 : 1;
  const burst = offense.burst * avoidance(defense.tricks) * exhausted;
  const dps = offense.dps * exhausted;
  let time = 1;
  if (burst < defense.effectiveHp) time += (defense.effectiveHp - burst) / Math.max(dps - defense.heal, dps * 0.15, 1);
  return Math.min(60, time + defense.cc.seconds + approachTime(attacker, defender));
}

export function duel(first, second) {
  const firstOffense = combatProfile(first, second);
  const secondOffense = combatProfile(second, first);
  const firstKills = timeToKill(first, second, firstOffense, secondOffense);
  const secondKills = timeToKill(second, first, secondOffense, firstOffense);
  return { score: ratioScore(secondKills, firstKills, 4), firstKills, secondKills, firstOffense, secondOffense };
}

function soloPower(state, dummy) {
  const target = { ...dummy, mobility: 0, abilities: [], effects: new Set(), tenacity: 0, spell: 'flash', profile: { melee: true } };
  const offense = combatProfile(state, target);
  const durability = state.hp * (1 + (state.armor + state.mr) / 200) + offense.shield + offense.heal * 5;
  return Math.sqrt((offense.burst + offense.dps * 4) * durability);
}

// ---------- Group scores (positive favours `a`) ----------

const names = (a, b, score) => (score >= 0 ? [a.name, b.name] : [b.name, a.name]);

function identityGroup(a, b) {
  let score = 0;
  for (const roleA of a.profile.roles) {
    for (const roleB of b.profile.roles) {
      score += (ROLE_COUNTERS[roleA]?.[roleB] ?? 0) - (ROLE_COUNTERS[roleB]?.[roleA] ?? 0);
    }
  }
  score /= a.profile.roles.length * b.profile.roles.length;
  const fitPenalty = (state) => [-0.5, -0.15, 0][laneFit(state.profile.positions, state.lane)];
  score = clamp(score + fitPenalty(a) - fitPenalty(b));
  const offA = laneFit(a.profile.positions, a.lane) === 0;
  const offB = laneFit(b.profile.positions, b.lane) === 0;
  const [winner, loser] = names(a, b, score);
  const winnerState = score >= 0 ? a : b;
  const loserState = score >= 0 ? b : a;
  const offLaner = score >= 0 ? (offB ? b : null) : (offA ? a : null);
  const why = offLaner
    ? `${offLaner.name} đi trái vị trí (${LANE_LABELS[offLaner.lane]})`
    : `${winner} (${ROLE_LABELS[primaryRole(winnerState.profile)]}) có lợi thế lớp tướng trước ${loser} (${ROLE_LABELS[primaryRole(loserState.profile)]})`;
  return { score, why };
}

function matchupGroup(a, b, fight) {
  const score = fight.score;
  const [winner, loser] = names(a, b, score);
  const winnerTime = score >= 0 ? fight.firstKills : fight.secondKills;
  const loserTime = score >= 0 ? fight.secondKills : fight.firstKills;
  return {
    score,
    why: `${winner} hạ ${loser} trong ~${winnerTime.toFixed(1)}s, còn ${loser} cần ~${loserTime.toFixed(1)}s`,
  };
}

function statsGroup(a, b) {
  const power = (state, enemy) => {
    const durability = state.hp * (enemy.profile.damageType === 'magic' ? 1 + state.mr / 100 : 1 + state.armor / 100);
    const offense = state.ad * state.attackSpeed * (1 + state.crit / 100 * 0.75) + state.ap * 0.45;
    return durability * offense;
  };
  const score = ratioScore(power(a, b), power(b, a), 4);
  const [winner] = names(a, b, score);
  const state = score >= 0 ? a : b;
  return { score, why: `${winner} có chỉ số tốt hơn ở cấp ${state.level} (${round(state.hp)} máu, ${round(state.armor)} giáp, ${round(state.mr)} kháng phép)` };
}

function damageGroup(a, b, fight) {
  const burstA = fight.firstOffense.burst / fight.secondOffense.effectiveHp;
  const burstB = fight.secondOffense.burst / fight.firstOffense.effectiveHp;
  const dpsA = fight.firstOffense.dps / fight.secondOffense.effectiveHp;
  const dpsB = fight.secondOffense.dps / fight.firstOffense.effectiveHp;
  const burstScore = ratioScore(burstA, burstB);
  const dpsScore = ratioScore(dpsA, dpsB);
  const tankA = b.hp > 2200 && fight.firstOffense.trueOrPercent ? 0.2 : 0;
  const tankB = a.hp > 2200 && fight.secondOffense.trueOrPercent ? 0.2 : 0;
  const score = clamp(burstScore * 0.5 + dpsScore * 0.5 + tankA - tankB);
  const [winner] = names(a, b, score);
  const offense = score >= 0 ? fight.firstOffense : fight.secondOffense;
  const enemyHp = score >= 0 ? fight.secondOffense.effectiveHp : fight.firstOffense.effectiveHp;
  const useBurst = Math.abs(burstScore) >= Math.abs(dpsScore);
  const detail = useBurst
    ? `dồn ${round(offense.burst)} sát thương (${round((offense.burst / enemyHp) * 100)}% máu đối thủ)${offense.strongest ? `, mạnh nhất là ${offense.strongest}` : ''}`
    : `sát thương duy trì ${round(offense.dps)}/giây`;
  return { score, why: `${winner} ${detail}${(score >= 0 ? tankA : tankB) ? ', có sát thương chuẩn/theo % máu khắc chống chịu' : ''}` };
}

function averageCooldown(state) {
  const basics = state.abilities.filter(({ ability }) => ['Q', 'W', 'E'].includes(ability.key));
  if (!basics.length) return 10;
  return basics.reduce((sum, entry) => sum + effectiveCooldown(state, entry), 0) / basics.length;
}

function maxRange(state) {
  return Math.max(state.range, ...state.abilities
    .filter(({ ability }) => ability.damage.length && ability.range < 3000)
    .map(({ ability }) => ability.range));
}

function skillGroup(a, b, fight) {
  const ccA = fight.firstOffense.cc.seconds;
  const ccB = fight.secondOffense.cc.seconds;
  const ccScore = clamp((ccA - ccB) / 2.5);
  const cooldownScore = ratioScore(averageCooldown(b), averageCooldown(a), 2.5);
  const rangeScore = ratioScore(maxRange(a), maxRange(b), 3);
  const reliability = (state) => {
    const damaging = state.abilities.filter(({ ability }) => ability.damage.length);
    return damaging.length ? damaging.filter(({ ability }) => ability.reliable).length / damaging.length : 0.5;
  };
  const reliabilityScore = clamp(reliability(a) - reliability(b));
  const interactionA = fight.firstOffense.tricks.length * 0.15 - (fight.secondOffense.cc.seconds > 1.5 && fight.firstOffense.tricks.length ? -0.1 : 0);
  const interactionB = fight.secondOffense.tricks.length * 0.15 - (fight.firstOffense.cc.seconds > 1.5 && fight.secondOffense.tricks.length ? -0.1 : 0);
  const score = clamp(ccScore * 0.35 + cooldownScore * 0.2 + rangeScore * 0.2 + reliabilityScore * 0.1 + clamp(interactionA - interactionB) * 0.15);
  const [winner, loser] = names(a, b, score);
  const winnerState = score >= 0 ? a : b;
  const loserState = score >= 0 ? b : a;
  const offense = score >= 0 ? fight.firstOffense : fight.secondOffense;
  const enemyOffense = score >= 0 ? fight.secondOffense : fight.firstOffense;
  const reasons = [
    [Math.abs(ccScore) * 0.35, offense.cc.kinds.length
      ? `${winner} khống chế ~${offense.cc.seconds.toFixed(1)}s (${offense.cc.kinds.map((kind) => CC_LABELS[kind] ?? kind).join(', ')}) so với ~${enemyOffense.cc.seconds.toFixed(1)}s`
      : null],
    [Math.abs(cooldownScore) * 0.2, `${winner} hồi chiêu nhanh hơn (trung bình ${averageCooldown(winnerState).toFixed(1)}s so với ${averageCooldown(loserState).toFixed(1)}s)`],
    [Math.abs(rangeScore) * 0.2, `${winner} có tầm kỹ năng ${round(maxRange(winnerState))} so với ${round(maxRange(loserState))} của ${loser}`],
    [Math.abs(reliabilityScore) * 0.1, `kỹ năng của ${winner} chắc trúng hơn (ít phụ thuộc định hướng)`],
    [0.05, offense.tricks.length ? `${winner} có ${offense.tricks[0]}` : null],
  ].filter(([, text]) => text).sort((first, second) => second[0] - first[0]);
  return { score, why: reasons[0]?.[1] ?? `${winner} có bộ kỹ năng tốt hơn` };
}

function survivalGroup(a, b, fight) {
  const sustain = (state, offense) => offense.effectiveHp * (1 + (state.armor + state.mr) / 250) + offense.heal * 6 + offense.tricks.length * 150;
  const score = ratioScore(sustain(a, fight.firstOffense), sustain(b, fight.secondOffense), 3);
  const [winner] = names(a, b, score);
  const offense = score >= 0 ? fight.firstOffense : fight.secondOffense;
  const features = [
    offense.shield > 100 ? `khiên ~${round(offense.shield)}` : null,
    offense.heal > 15 ? `hồi ~${round(offense.heal)} máu/giây` : null,
    offense.tricks[0] ?? null,
  ].filter(Boolean);
  return { score, why: `${winner} sống sót tốt hơn${features.length ? ` (${features.join(', ')})` : ` (${round(offense.effectiveHp)} máu hiệu dụng)`}` };
}

function mobilityGroup(a, b, fight) {
  const mobility = (state) => state.mobility + (state.moveSpeed - 340) / 40 + (state.abilities.some(({ ability }) => ability.flags.speed) ? 0.4 : 0);
  const mobilityScore = clamp((mobility(a) - mobility(b)) / 3);
  const controlScore = clamp((fight.firstOffense.cc.kinds.length - fight.secondOffense.cc.kinds.length) / 3);
  const score = clamp(mobilityScore * 0.6 + controlScore * 0.4);
  const [winner] = names(a, b, score);
  const state = score >= 0 ? a : b;
  const offense = score >= 0 ? fight.firstOffense : fight.secondOffense;
  const why = Math.abs(mobilityScore) >= Math.abs(controlScore)
    ? `${winner} cơ động hơn (${state.mobility} kỹ năng lướt/dịch chuyển, tốc chạy ${round(state.moveSpeed)})`
    : `${winner} có nhiều loại khống chế hơn (${offense.cc.kinds.map((kind) => CC_LABELS[kind] ?? kind).join(', ')})`;
  return { score, why };
}

function scalingGroup(data, a, b, phase) {
  const indexA = data.scaling.get(a.championId) ?? data.scalingMedian;
  const indexB = data.scaling.get(b.championId) ?? data.scalingMedian;
  const direction = phase === 'early' ? -1 : phase === 'mid' ? 0.4 : 1;
  const score = clamp(((indexA - indexB) / data.scalingMedian) * 2.5 * direction);
  const [winner] = names(a, b, score);
  const winnerId = score >= 0 ? a.championId : b.championId;
  const when = phase === 'early' ? 'đầu trận' : phase === 'mid' ? 'giữa trận' : 'cuối trận';
  return { score, why: `${winner} thuộc nhóm ${scalingLabel(data, winnerId).toLowerCase()}, lợi thế ở ${when}` };
}

function itemGroup(data, a, b) {
  const evaluate = (state, enemy) => {
    const weights = statWeights(state.profile);
    const context = enemyContext(data, [enemy.championId]);
    const taken = new Set();
    let total = 0;
    let best = null;
    for (const { item, fraction } of state.owned) {
      const score = itemScore(item, state.profile, weights, context, taken) * fraction;
      total += score;
      if (!best || score > best.score) best = { score, item };
      for (const effect of item.effects) taken.add(effect);
    }
    const counters = [];
    for (const { item, fraction } of state.owned) {
      if (fraction < 1) continue;
      if (item.effects.includes('antiHeal') && enemy.abilities.some(({ ability }) => ability.heal)) counters.push(`${item.name} giảm hồi máu của ${enemy.name}`);
      if ((item.stats.armor ?? 0) >= 40 && enemy.profile.damageType === 'physical') counters.push(`${item.name} chặn sát thương vật lý`);
      if ((item.stats.mr ?? 0) >= 40 && enemy.profile.damageType === 'magic') counters.push(`${item.name} chặn sát thương phép`);
      if ((item.stats.armorPen || item.stats.magicPenPercent) && enemy.hp > 2200) counters.push(`${item.name} xuyên giáp/kháng`);
    }
    const goldInItems = state.owned.reduce((sum, { item, fraction }) => sum + item.cost * fraction, 0);
    return { total: total + 0.2 * goldInItems / 3000, best, counters, count: state.owned.filter(({ fraction }) => fraction >= 1).length };
  };
  const first = evaluate(a, b);
  const second = evaluate(b, a);
  if (!first.total && !second.total) return { score: 0, why: 'Chưa có trang bị' };
  const score = ratioScore(first.total + 0.3, second.total + 0.3, 2);
  const [winner] = names(a, b, score);
  const winnerItems = score >= 0 ? first : second;
  return {
    score,
    why: winnerItems.counters[0]
      ? `${winner}: ${winnerItems.counters[0]}`
      : `${winner} có trang bị hợp tướng hơn (${winnerItems.count} món hoàn chỉnh${winnerItems.best ? `, nổi bật ${winnerItems.best.item.name}` : ''})`,
  };
}

function spellGroup(a, b, fight) {
  const value = (state, enemy, offense, enemyOffense) => {
    if (state.spell === 'ignite') return 0.15 + (enemyOffense.heal > 15 ? 0.35 : 0) + (offense.burst > enemyOffense.effectiveHp * 0.7 ? 0.2 : 0);
    if (state.spell === 'exhaust') return 0.15 + (['assassin', 'skirmisher', 'diver'].includes(primaryRole(enemy.profile)) ? 0.45 : 0);
    if (state.spell === 'heal' || state.spell === 'barrier') return 0.2 + (enemyOffense.burst > offense.effectiveHp * 0.6 ? 0.25 : 0);
    if (state.spell === 'teleport') return 0.25;
    if (state.spell === 'smite') return 0.25;
    return 0;
  };
  const score = clamp(value(a, b, fight.firstOffense, fight.secondOffense) - value(b, a, fight.secondOffense, fight.firstOffense));
  const [winner] = names(a, b, score);
  const state = score >= 0 ? a : b;
  return { score, why: `${winner} dùng Tốc Biến + ${SPELL_LABELS[state.spell]} hợp kèo hơn` };
}

function environmentGroup(a, b, context) {
  const value = (state) => {
    const role = primaryRole(state.profile);
    if (context === 'lane') {
      return (state.profile.melee ? (state.mobility ? -0.05 : -0.2) : 0.2) + (role === 'artillery' ? 0.25 : 0);
    }
    if (context === 'skirmish') return state.mobility * 0.15 + (['catcher', 'assassin', 'diver'].includes(role) ? 0.2 : 0);
    if (context === 'siege') return (state.profile.melee ? -0.1 : 0.15) + (role === 'artillery' ? 0.25 : role === 'marksman' ? 0.15 : 0);
    if (context === 'objective') return state.abilities.filter(({ ability }) => ability.aoe && ability.damage.length).length * 0.08 + (state.spell === 'smite' ? 0.2 : 0);
    return state.abilities.filter(({ ability }) => ability.aoe && (ability.damage.length || Object.keys(ability.cc).length)).length * 0.08;
  };
  const score = clamp(value(a) - value(b));
  const [winner] = names(a, b, score);
  const text = {
    lane: 'giao tranh có lính và trụ: tướng đánh xa dễ cấu rỉa, tướng cận chiến khó áp sát',
    skirmish: 'giao tranh nhỏ trong rừng/sông có tường và bụi: lợi cho tướng cơ động, bắt lẻ',
    objective: 'giao tranh trong hang mục tiêu chật hẹp: lợi cho sát thương diện rộng và Trừng Phạt',
    teamfight: 'giao tranh tổng: lợi cho kỹ năng diện rộng',
    siege: 'công/thủ trụ: lợi cho tướng đánh xa, cấu rỉa và xạ thủ',
  }[context];
  return { score, why: `${winner} hợp điều kiện hơn (${text})` };
}

function counterRules(data, a, b, fight, phase) {
  const rules = [];
  const offA = fight.firstOffense;
  const offB = fight.secondOffense;
  const roleB = primaryRole(b.profile);
  if (!a.profile.melee && a.range >= 450 && b.profile.melee && !b.mobility) rules.push(`Range Counter: tầm đánh ${round(a.range)} của ${a.name} thả diều ${b.name} (cận chiến, không có lướt)`);
  if (offA.cc.seconds >= 1.5 && b.mobility >= 2) rules.push(`Mobility Counter: khống chế của ${a.name} bắt được ${b.name} dù có ${b.mobility} kỹ năng lướt`);
  if (offA.tricks.length && ['assassin', 'burst'].includes(roleB)) rules.push(`Burst Counter: ${offA.tricks[0]} giúp ${a.name} hoá giải combo của ${b.name}`);
  if ((offA.trueOrPercent || a.armorPen || a.magicPenPercent) && (b.hp > 2200 || ['vanguard', 'warden', 'juggernaut'].includes(roleB))) rules.push(`Tank Counter: ${a.name} có sát thương chuẩn/% máu/xuyên giáp chống ${b.name}`);
  if ((a.effects.has('antiHeal') || a.spell === 'ignite') && offB.heal > 20) rules.push(`Healing Counter: ${a.name} giảm hồi máu, khắc khả năng hồi phục của ${b.name}`);
  if ((a.abilities.some(({ ability }) => ability.flags.ccImmune) || a.tenacity >= 30) && offB.cc.seconds >= 2) rules.push(`CC Counter: ${a.name} kháng/hoá giải khống chế của ${b.name}`);
  if (roleB === 'artillery' && (offA.heal > 15 || a.mobility >= 1)) rules.push(`Poke Counter: ${a.name} hồi phục/áp sát được trước lối cấu rỉa của ${b.name}`);
  const indexA = data.scaling.get(a.championId) ?? data.scalingMedian;
  const indexB = data.scaling.get(b.championId) ?? data.scalingMedian;
  if (phase === 'early' && indexA <= data.scalingLow && indexB >= data.scalingHigh) rules.push(`Scaling Counter: ${a.name} ép lợi thế trước khi ${b.name} mạnh lên`);
  if (['skirmisher', 'juggernaut'].includes(primaryRole(a.profile)) && ['enchanter', 'artillery', 'marksman', 'catcher'].includes(roleB)) rules.push(`Duel Counter: ${a.name} solo áp đảo ${b.name}`);
  return rules;
}

function counterGroup(data, a, b, fight, phase) {
  const forA = counterRules(data, a, b, fight, phase);
  const forB = counterRules(data, b, a, { firstOffense: fight.secondOffense, secondOffense: fight.firstOffense }, phase);
  const score = clamp((forA.length - forB.length) * 0.35);
  const list = score >= 0 ? forA : forB;
  return { score, why: list[0] ?? 'Không có quan hệ khắc chế rõ ràng', rules: { a: forA, b: forB } };
}

function laneGroups(data, a, b, phase, context) {
  const fight = duel(a, b);
  const counter = counterGroup(data, a, b, fight, phase);
  return {
    fight,
    counter,
    groups: {
      identity: identityGroup(a, b),
      matchup: matchupGroup(a, b, fight),
      stats: statsGroup(a, b),
      damage: damageGroup(a, b, fight),
      skill: skillGroup(a, b, fight),
      survival: survivalGroup(a, b, fight),
      mobility: mobilityGroup(a, b, fight),
      scaling: scalingGroup(data, a, b, phase),
      items: itemGroup(data, a, b),
      spells: spellGroup(a, b, fight),
      environment: environmentGroup(a, b, context),
      counter,
      strategy: { score: 0, why: '' },
    },
  };
}

function weighted(groups) {
  return GROUPS.reduce((sum, group) => sum + (groups[group.key]?.score ?? 0) * group.weight, 0) / 100;
}

function topReasons(groups, total, count = 3) {
  const side = Math.sign(total) || 1;
  return GROUPS
    .map((group) => ({ ...group, ...groups[group.key], contribution: (groups[group.key]?.score ?? 0) * group.weight }))
    .filter((group) => group.why && Math.sign(group.contribution) === side && Math.abs(group.contribution) >= 0.5)
    .sort((first, second) => Math.abs(second.contribution) - Math.abs(first.contribution))
    .slice(0, count)
    .map((group) => `${group.label}: ${group.why}`);
}

function groupTable(groups) {
  return GROUPS.map((group) => ({
    key: group.key,
    label: group.label,
    weight: group.weight,
    score: Math.round((groups[group.key]?.score ?? 0) * 100) / 100,
    why: groups[group.key]?.why ?? '',
  }));
}

// ---------- Team fights ----------

function teamArchetype(states) {
  const counts = { engage: 0, poke: 0, protect: 0, pick: 0, dive: 0 };
  for (const state of states) {
    const role = primaryRole(state.profile);
    if (['vanguard'].includes(role)) counts.engage += 1.2;
    if (['catcher'].includes(role)) { counts.pick += 1; counts.engage += 0.4; }
    if (['artillery'].includes(role)) counts.poke += 1.2;
    if (['burst'].includes(role) && !state.profile.melee) counts.poke += 0.5;
    if (['enchanter', 'warden'].includes(role)) counts.protect += 1;
    if (['marksman'].includes(role)) counts.protect += 0.5;
    if (['assassin'].includes(role)) counts.pick += 1;
    if (['diver', 'skirmisher', 'juggernaut'].includes(role)) counts.dive += 0.8;
  }
  return Object.entries(counts).sort((first, second) => second[1] - first[1])[0][0];
}

const ARCHETYPE_LABELS = { engage: 'mở giao tranh', poke: 'cấu rỉa', protect: 'bảo kê xạ thủ', pick: 'bắt lẻ', dive: 'lao vào hậu phương' };
const ARCHETYPE_BEATS = { engage: ['poke', 'pick'], poke: ['protect', 'dive'], protect: ['dive', 'pick'], pick: ['poke'], dive: ['poke', 'engage'] };

function strategyGroup(teamA, teamB, nameA, nameB) {
  const archetypeA = teamArchetype(teamA);
  const archetypeB = teamArchetype(teamB);
  const score = ARCHETYPE_BEATS[archetypeA].includes(archetypeB) ? 0.6 : ARCHETYPE_BEATS[archetypeB].includes(archetypeA) ? -0.6 : 0;
  if (!score) return { score, why: `Hai đội hình (${ARCHETYPE_LABELS[archetypeA]} / ${ARCHETYPE_LABELS[archetypeB]}) không khắc nhau rõ`, archetypes: [archetypeA, archetypeB] };
  const [winner, winnerType, loserType] = score > 0 ? [nameA, archetypeA, archetypeB] : [nameB, archetypeB, archetypeA];
  return { score, why: `Đội hình ${ARCHETYPE_LABELS[winnerType]} của ${winner} khắc đội hình ${ARCHETYPE_LABELS[loserType]}`, archetypes: [archetypeA, archetypeB] };
}

function frontline(state) {
  return ['vanguard', 'warden', 'juggernaut', 'diver'].includes(primaryRole(state.profile)) || state.hp > 2600;
}

// Time for `team` to wipe `enemies` when they fight all at once.
function teamWipeTime(team, enemies, objectiveBonus) {
  const pair = team.map((state) => enemies.map((enemy) => ({ offense: combatProfile(state, enemy), defense: combatProfile(enemy, state) })));
  const enemyPeel = enemies.filter((enemy) => ['warden', 'enchanter'].includes(primaryRole(enemy.profile))).length;
  const enemyFrontline = enemies.filter(frontline).length;
  let dps = 0;
  let burst = 0;
  team.forEach((state, index) => {
    const rows = pair[index];
    const average = (key) => rows.reduce((sum, row) => sum + row.offense[key], 0) / rows.length;
    const aoe = state.abilities.filter(({ ability }) => ability.aoe && ability.damage.length).length;
    let reach = 1;
    const role = primaryRole(state.profile);
    if (['assassin', 'diver'].includes(role)) reach = (enemyFrontline <= 1 ? 1.2 : 1) * (1 - 0.12 * enemyPeel);
    if (state.profile.melee && !state.mobility && enemyFrontline >= 2) reach *= 0.85;
    dps += average('dps') * (1 + 0.12 * aoe) * reach;
    burst += average('burst') * reach;
  });
  const enemyHp = enemies.reduce((sum, enemy, column) => {
    const rows = pair.map((row) => row[column].defense);
    return sum + rows.reduce((total, defense) => total + defense.effectiveHp, 0) / rows.length;
  }, 0);
  const enemyHealing = enemies.reduce((sum, enemy, column) => sum + pair[0][column].defense.heal, 0);
  const enemyControl = enemies.reduce((sum, enemy, column) => {
    const cc = pair[0][column].defense.cc;
    const aoeCc = enemy.abilities.some(({ ability }) => ability.aoe && Object.keys(ability.cc).length) ? 2.2 : 1;
    return sum + cc.seconds * aoeCc;
  }, 0);
  const disabled = clamp(enemyControl / (team.length * 8), 0, 0.6);
  const effectiveDps = Math.max(1, dps * (1 - disabled) * objectiveBonus - enemyHealing * 0.5);
  return { time: Math.max(1, (enemyHp - burst * 0.75) / effectiveDps + 1), disabled, dps, burst };
}

function teamGroups(data, teamA, teamB, phase, context, buffs, labels) {
  const wipeA = teamWipeTime(teamA, teamB, buffs.a);
  const wipeB = teamWipeTime(teamB, teamA, buffs.b);
  const matchupScore = ratioScore(wipeB.time, wipeA.time, 3);
  const pairs = teamA.map((state, index) => laneGroups(data, state, teamB[index], phase, context));
  const average = (key) => pairs.reduce((sum, pair) => sum + pair.groups[key].score, 0) / pairs.length;
  const strongestPair = (key) => pairs.reduce((top, pair) => (Math.abs(pair.groups[key].score) > Math.abs(top?.groups[key].score ?? 0) ? pair : top), null);
  const groups = {};
  for (const group of GROUPS) {
    if (['matchup', 'strategy', 'counter'].includes(group.key)) continue;
    const score = average(group.key);
    const pair = strongestPair(group.key);
    const sameSide = pair && Math.sign(pair.groups[group.key].score) === Math.sign(score);
    groups[group.key] = { score, why: sameSide ? pair.groups[group.key].why : '' };
  }
  const counterA = pairs.flatMap((pair) => pair.counter.rules.a);
  const counterB = pairs.flatMap((pair) => pair.counter.rules.b);
  const damageMix = (team) => team.filter((state) => state.profile.damageType === 'physical').length;
  const mixA = damageMix(teamA);
  const mixB = damageMix(teamB);
  if (teamA.length >= 4 && (mixA >= 4 || mixA <= 1)) counterB.push(`${labels.b} dễ lên giáp/kháng vì đội ${labels.a} gần như chỉ có sát thương ${mixA >= 4 ? 'vật lý' : 'phép'}`);
  if (teamB.length >= 4 && (mixB >= 4 || mixB <= 1)) counterA.push(`${labels.a} dễ lên giáp/kháng vì đội ${labels.b} gần như chỉ có sát thương ${mixB >= 4 ? 'vật lý' : 'phép'}`);
  if (teamB.length >= 4 && !teamB.some(frontline)) counterA.push(`${labels.b} không có tuyến trước, hậu phương bị phơi ra`);
  if (teamA.length >= 4 && !teamA.some(frontline)) counterB.push(`${labels.a} không có tuyến trước, hậu phương bị phơi ra`);
  const counterScore = clamp((counterA.length - counterB.length) * 0.12);
  groups.counter = { score: counterScore, why: (counterScore >= 0 ? counterA : counterB)[0] ?? '' };
  const winnerName = matchupScore >= 0 ? labels.a : labels.b;
  const winnerWipe = matchupScore >= 0 ? wipeA : wipeB;
  const loserWipe = matchupScore >= 0 ? wipeB : wipeA;
  groups.matchup = {
    score: matchupScore,
    why: `${winnerName} hạ cả đội đối phương trong ~${winnerWipe.time.toFixed(1)}s, đối phương cần ~${loserWipe.time.toFixed(1)}s${winnerWipe.disabled < loserWipe.disabled ? '' : ''}`,
  };
  groups.strategy = strategyGroup(teamA, teamB, labels.a, labels.b);
  return { groups, wipeA, wipeB };
}

// ---------- Game simulation ----------

function phaseOf(minute) {
  return minute < 14 ? 'early' : minute < 25 ? 'mid' : 'late';
}

function laneLabel(lane) {
  return LANE_LABELS[lane];
}

export function simulateGame(data, setup) {
  const sides = ['blue', 'red'];
  const label = { blue: setup.blue.name, red: setup.red.name };
  const units = {};
  for (const side of sides) {
    units[side] = LANES.map((lane) => {
      const championId = setup[side].lanes[lane];
      return { championId, lane, items: setup[side].items[championId], bonusGold: 0, bonusLevel: 0 };
    });
  }
  const kills = { blue: 0, red: 0 };
  const towers = { blue: 0, red: 0 };
  const dragons = { blue: 0, red: 0 };
  const objectives = { blue: [], red: [] };
  const buffs = { blue: 1, red: 1 };
  const events = [];
  const states = (side, minute, indexes = [0, 1, 2, 3, 4]) => indexes.map((index) => {
    const unit = units[side][index];
    const supportPenalty = unit.lane === 'support' ? 1 : 0;
    const level = clamp(levelAtMinute(minute) - supportPenalty + unit.bonusLevel, 1, 18);
    const gold = 500 + LANE_INCOME[unit.lane] * minute + unit.bonusGold;
    return championState(data, unit, level, gold, buffs[side]);
  });
  const teamGold = (side, minute) => units[side].reduce((sum, unit) => sum + 500 + LANE_INCOME[unit.lane] * minute + unit.bonusGold, 0);
  const award = (side, indexes, gold) => {
    for (const index of indexes) units[side][index].bonusGold += gold / indexes.length;
  };
  // ---- Commentary lines between the big events (one every 20 in-game seconds, ~5 real seconds) ----
  const NOTE_STEP = 1 / 3;
  const LANE_CS = { top: 7.4, jungle: 5.6, mid: 7.8, bottom: 8.4, support: 1.2 };
  const SPOTS = ['sông trên', 'sông dưới', 'bụi cỏ giữa đường', 'rừng đối phương', 'cửa hang Rồng', 'cửa hang Baron', 'bụi tam giác đường dưới', 'rừng nhà'];
  const CAMPS = ['Bùa Xanh', 'Bùa Đỏ', 'bãi Chim', 'bãi Sói', 'bãi Golem', 'bãi Cóc'];
  const unitGold = (side, index, minute) => 500 + LANE_INCOME[units[side][index].lane] * minute + units[side][index].bonusGold;
  const unitName = (side, index) => `${data.champions[units[side][index].championId].name} (${label[side]})`;
  const itemsDone = Object.fromEntries(sides.map((side) => [side, [0, 0, 0, 0, 0]]));
  const levelsDone = Object.fromEntries(sides.map((side) => [side, [1, 1, 1, 1, 1]]));
  const noteQueue = [];
  let noteCursor = 0;
  let flavor = 0;
  const trackProgress = (minute) => {
    for (const side of sides) {
      units[side].forEach((unit, index) => {
        const done = itemsOwned(data, unit.items ?? [], unitGold(side, index, minute)).filter(({ fraction }) => fraction >= 1);
        for (const { item } of done.slice(itemsDone[side][index])) {
          noteQueue.push(item.boots ? `${unitName(side, index)} mua ${item.name}.` : `${unitName(side, index)} hoàn thành ${item.name} (món thứ ${done.indexOf(done.find((entry) => entry.item === item)) + 1}).`);
        }
        itemsDone[side][index] = Math.max(itemsDone[side][index], done.length);
        const level = clamp(levelAtMinute(minute) - (unit.lane === 'support' ? 1 : 0) + unit.bonusLevel, 1, 18);
        for (const milestone of [6, 11, 16]) {
          if (levelsDone[side][index] < milestone && level >= milestone) {
            noteQueue.push(`${unitName(side, index)} lên cấp ${milestone}${milestone === 6 ? ', mở khoá chiêu cuối' : ', nâng cấp chiêu cuối'}.`);
          }
        }
        levelsDone[side][index] = Math.max(levelsDone[side][index], level);
      });
    }
  };
  const flavorLine = (minute) => {
    flavor += 1;
    const side = flavor % 2 ? 'blue' : 'red';
    const index = (flavor * 3 + Math.floor(minute)) % 5;
    const unit = units[side][index];
    const name = unitName(side, index);
    const lead = teamGold('blue', minute) - teamGold('red', minute);
    const lines = [
      () => (unit.lane === 'support' || unit.lane === 'jungle'
        ? `${unitName(side, 4)} cắm mắt ở ${SPOTS[(flavor + index) % SPOTS.length]}.`
        : `${name} farm ổn định, đã có ~${round(minute * LANE_CS[unit.lane] + unit.bonusGold / 45)} lính.`),
      () => (Math.abs(lead) < 600 ? `Vàng hai đội gần như ngang nhau (${(teamGold('blue', minute) / 1000).toFixed(1)}k – ${(teamGold('red', minute) / 1000).toFixed(1)}k).`
        : `${label[lead > 0 ? 'blue' : 'red']} đang dẫn ${(Math.abs(lead) / 1000).toFixed(1)}k vàng.`),
      () => (minute < 14 ? `${unitName(side, 1)} dọn ${CAMPS[(flavor + Math.floor(minute)) % CAMPS.length]}.` : `${name} đẩy lính đường bên rồi rút về.`),
      () => (minute < 4 ? `${name} cấu máu đối thủ ở đường ${laneLabel(unit.lane === 'support' ? 'bottom' : unit.lane)}.` : `${name} về nhà mua đồ.`),
      () => (kills.blue + kills.red ? `Tỉ số hạ gục: ${label.blue} ${kills.blue} – ${kills.red} ${label.red}.` : `Chưa có mạng hạ gục nào, hai đội chơi chắc chắn.`),
      () => (towers.blue + towers.red ? `Công trình đã phá: ${label.blue} ${towers.blue}/11 – ${label.red} ${towers.red}/11. Rồng: ${dragons.blue}–${dragons.red}.`
        : `${name} (${scalingLabel(data, unit.championId).toLowerCase()}) chờ thời điểm của mình.`),
      () => `${unitName(side, (index + 2) % 5)} đảo đường tìm cơ hội hỗ trợ đồng đội.`,
    ];
    return lines[flavor % lines.length]();
  };
  const previewLine = (event) => {
    const title = event.title ?? '';
    if (event.kind === 'end') return `${label[event.winner]} dồn toàn lực tràn vào căn cứ đối phương…`;
    if (event.kind === 'gank') return `${title.replace('Gank · ', '')} lặng lẽ di chuyển trong rừng…`;
    if (event.kind === 'pick') return 'Hai đội tranh giành tầm nhìn quanh sông, ai đó đang đứng quá xa đồng đội…';
    if (event.kind === 'tower') return 'Mảnh giáp trụ sắp hết hạn (14:00), các đường dồn lính lên trụ.';
    if (event.kind === 'lane') return title.includes('cấp 6') ? 'Các tướng sắp chạm cấp 6, chiêu cuối sẵn sàng.' : 'Lính đã tới đường, các tướng bắt đầu trao đổi chiêu.';
    if (title.includes('Ngàn Tuổi')) return 'Rồng Ngàn Tuổi xuất hiện! Cả hai đội tụ về hang Rồng…';
    if (title.includes('Baron')) return 'Hai đội tụ quanh hang Baron, tầm nhìn bị dọn sạch…';
    if (title.includes('Rồng')) return 'Rồng sắp xuất hiện, hai đội kéo về đường dưới…';
    if (title.includes('Sứ Giả')) return 'Sứ Giả Khe Nứt đã xuất hiện, các tướng đường trên di chuyển về sông…';
    if (title.includes('Ấu Trùng')) return 'Ấu Trùng Hư Không đã xuất hiện ở sông trên…';
    if (title.includes('công trụ')) return `${title.replace(' công trụ', '')} gom lính siêu cấp, chuẩn bị công trụ…`;
    if (event.kind === 'fight') return 'Hai đội dàn trận giữa bản đồ, giao tranh sắp nổ ra…';
    return '';
  };
  const fillNotes = (until, upcoming) => {
    const points = [];
    for (let at = noteCursor + NOTE_STEP; at < until - 0.15; at += NOTE_STEP) points.push(at);
    points.forEach((at, position) => {
      trackProgress(at);
      const preview = position === points.length - 1 ? previewLine(upcoming) : '';
      const queued = noteQueue.splice(0, noteQueue.length > 6 ? 3 : noteQueue.length > 3 ? 2 : 1).join(' ');
      const text = preview || queued || flavorLine(at);
      events.push({
        kind: 'note', title: '', matchup: '', winner: null, score: 0, outcome: text, reasons: [], groups: [],
        time: formatTime(at), minute: Math.round(at * 100) / 100,
        kills: { ...kills }, towers: { ...towers },
        gold: { blue: round(teamGold('blue', at)), red: round(teamGold('red', at)) },
      });
    });
    noteCursor = Math.max(noteCursor, until);
  };
  // Commentary between two events describes the game as it stood after the earlier one.
  const snapshot = () => ({
    kills: { ...kills }, towers: { ...towers }, dragons: { ...dragons },
    units: sides.flatMap((side) => units[side].map((unit) => [unit.bonusGold, unit.bonusLevel])),
  });
  const restore = (saved) => {
    Object.assign(kills, saved.kills);
    Object.assign(towers, saved.towers);
    Object.assign(dragons, saved.dragons);
    sides.flatMap((side) => units[side]).forEach((unit, index) => { [unit.bonusGold, unit.bonusLevel] = saved.units[index]; });
  };
  let lastSnapshot = snapshot();
  const push = (event, minute) => {
    const current = snapshot();
    restore(lastSnapshot);
    fillNotes(minute, event);
    restore(current);
    events.push({
      ...event,
      time: formatTime(minute),
      minute: Math.round(minute * 100) / 100,
      kills: { ...kills },
      towers: { ...towers },
      gold: { blue: round(teamGold('blue', minute)), red: round(teamGold('red', minute)) },
    });
    lastSnapshot = snapshot();
  };
  const winnerOf = (score) => (score > 0.02 ? 'blue' : score < -0.02 ? 'red' : null);
  const other = (side) => (side === 'blue' ? 'red' : 'blue');

  const sideIndexes = [0, 1, 2, 3, 4];
  const laneIndexes = { top: [0], jungle: [1], mid: [2], bottom: [3, 4] };
  const laneResults = {};
  const baronUntil = { blue: -1, red: -1 };
  let result = null;
  // Structures fall in order: outer, inner and inhibitor towers (9), then the two nexus towers.
  const towerCap = (minute) => (minute < 14 ? 3 : minute < 20 ? 5 : minute < 25 ? 8 : 11);
  // Towers a won fight converts into, by how clearly it was won.
  const pushPower = (margin) => (margin >= 0.36 ? 3 : margin >= 0.24 ? 2 : margin >= 0.1 ? 1 : 0);
  // Deeper structures need a clearer win: inner towers, inhibitor towers and nexus towers.
  const towerNeed = (next) => (next <= 3 ? 0 : 0.03 * (next - 3) + (next >= 10 ? 0.03 : 0));
  const takeTowers = (side, minute, count, margin = 1) => {
    const before = towers[side];
    for (let index = 0; index < count; index += 1) {
      const next = towers[side] + 1;
      if (next > towerCap(minute) || margin < towerNeed(next)) break;
      towers[side] = next;
    }
    const taken = towers[side] - before;
    if (taken > 0) award(side, sideIndexes, taken * 600);
    return taken;
  };
  const towerText = (side, taken) => {
    if (taken <= 0) return '';
    const after = towers[side];
    if (after >= 11) return ' Hai trụ nhà chính đã sụp đổ!';
    if (after >= 9) return ` Phá ${taken} trụ, mở toang nhà lính (đã phá ${after}/11 công trình).`;
    return ` Phá ${taken} trụ (đã phá ${after}/11 công trình).`;
  };

  const laneScore = (lane, indexes, minute, context = 'lane') => {
    const blueStates = states('blue', minute, indexes);
    const redStates = states('red', minute, indexes);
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
      score: weighted(groups),
      blueNames: blueStates.map((state) => state.name).join(' + '),
      redNames: redStates.map((state) => state.name).join(' + '),
    };
  };

  // ---- 0:00 Team overview ----
  const overview = () => {
    const blueStates = states('blue', 18);
    const redStates = states('red', 18);
    const strategy = strategyGroup(blueStates, redStates, label.blue, label.red);
    const scalingOf = (side) => units[side].reduce((sum, unit) => sum + (data.scaling.get(unit.championId) ?? data.scalingMedian), 0) / 5;
    const timing = (side) => {
      const value = scalingOf(side);
      return value <= data.scalingLow * 1.04 ? 'đầu trận' : value >= data.scalingHigh * 0.97 ? 'cuối trận' : 'giữa trận';
    };
    const reasons = sides.map((side, index) => `${label[side]}: đội hình ${ARCHETYPE_LABELS[strategy.archetypes[index]]}, mạnh nhất ${timing(side)} (${units[side].map((unit) => `${data.champions[unit.championId].name} – ${scalingLabel(data, unit.championId).toLowerCase()}`).join(', ')})`);
    reasons.push(`Chiến thuật: ${strategy.why}`);
    push({ kind: 'info', title: 'Trận đấu bắt đầu', matchup: `${blueStates.map((state) => state.name).join(', ')} vs ${redStates.map((state) => state.name).join(', ')}`, winner: null, score: 0, outcome: 'Hai đội rời bệ đá cổ, lính đầu tiên xuất hiện lúc 0:30.', reasons, groups: [] }, 0);
  };

  // ---- 1:30 Jungle start: clear speed against camps ----
  const jungleStart = (minute) => {
    const camp = { hp: 1500, armor: 20, mr: 20 };
    const clear = (side) => {
      const state = states(side, 3, [1])[0];
      const target = { ...camp, mobility: 0, abilities: [], effects: new Set(), tenacity: 0, spell: 'flash', profile: { melee: true } };
      const offense = combatProfile(state, target);
      const aoe = state.abilities.filter(({ ability }) => ability.aoe && ability.damage.length).length;
      return { state, power: (offense.dps * (1 + 0.25 * aoe) + offense.burst / 6) * (1 + offense.heal / 200), aoe };
    };
    const blue = clear('blue');
    const red = clear('red');
    const score = ratioScore(blue.power, red.power, 2.5) * 0.5;
    const winner = winnerOf(score);
    if (winner) award(winner, [1], 150);
    const fast = winner === 'blue' ? blue : red;
    const slow = winner === 'blue' ? red : blue;
    push({
      kind: 'jungle',
      title: 'Khởi đầu rừng',
      matchup: `${blue.state.name} vs ${red.state.name}`,
      winner,
      score: Math.round(score * 100) / 100,
      outcome: winner ? `${fast.state.name} dọn bãi quái nhanh hơn, lên cấp 3 trước ${slow.state.name}.` : 'Hai người đi rừng dọn rừng với tốc độ ngang nhau.',
      reasons: winner ? [
        `Tốc độ dọn rừng: ${fast.state.name} ~${round(fast.power)} so với ~${round(slow.power)} sát thương/giây lên quái`,
        `${fast.state.name} có ${fast.aoe} kỹ năng diện rộng${fast.aoe > slow.aoe ? `, nhiều hơn ${slow.state.name}` : ''}`,
      ] : [],
      groups: [],
    }, minute);
  };

  // ---- Laning: one event per lane pair ----
  const laneEvents = (minute, title, withKills) => {
    for (const [lane, indexes] of Object.entries(laneIndexes)) {
      const context = lane === 'jungle' ? 'skirmish' : 'lane';
      const { groups, score, blueNames, redNames } = laneScore(lane, indexes, minute, context);
      const winner = winnerOf(score);
      let outcome;
      if (!winner) {
        outcome = 'Kèo cân bằng, hai bên chia đều lính và kinh nghiệm.';
      } else {
        const winnerNames = winner === 'blue' ? blueNames : redNames;
        const loserNames = winner === 'blue' ? redNames : blueNames;
        const margin = Math.abs(score);
        if (withKills && margin >= 0.12) {
          kills[winner] += 1;
          award(winner, indexes, 300);
          outcome = lane === 'jungle'
            ? `${winnerNames} thắng giao tranh trong rừng và hạ gục ${loserNames}.`
            : `${winnerNames} tung chiêu cuối hạ gục ${loserNames}.`;
        } else {
          outcome = lane === 'jungle'
            ? `${winnerNames} dọn rừng nhanh hơn và cướp bãi quái của ${loserNames}.`
            : `${winnerNames} ép đường, ăn nhiều lính hơn ${loserNames}.`;
        }
        award(winner, indexes, 450 * margin + 100);
        if (margin >= 0.2 && withKills) units[winner].forEach((unit, index) => { if (indexes.includes(index)) unit.bonusLevel = 1; });
      }
      laneResults[lane] = (laneResults[lane] ?? 0) + score;
      const curve = withKills && indexes.length === 1
        ? laneCurve(data, units.blue[indexes[0]], units.red[indexes[0]])
        : null;
      push({
        kind: 'lane',
        curve,
        curveText: curve ? curveText(curve, blueNames, redNames) : null,
        title: `${title} · ${lane === 'bottom' ? 'Đường dưới' : laneLabel(lane)}`,
        matchup: `${blueNames} vs ${redNames}`,
        winner,
        score: Math.round(score * 100) / 100,
        outcome,
        reasons: winner ? topReasons(groups, score) : [],
        groups: groupTable(groups),
      }, minute);
      minute += 0.25;
    }
  };

  // ---- Ganks: a jungler hits the enemy lane where the 2v1 is most favourable ----
  const gank = (side, minute) => {
    const enemy = other(side);
    const jungler = states(side, minute, [1])[0];
    let best = null;
    for (const [index, lane] of [[0, 'top'], [2, 'mid'], [3, 'bottom']]) {
      const ally = states(side, minute, [index])[0];
      const target = states(enemy, minute, [index])[0];
      const allyCc = combatProfile(ally, target).cc.seconds;
      const gankProfile = combatProfile(jungler, target);
      const escape = target.mobility * 0.6 + (target.profile.melee ? 0 : 0.2) + combatProfile(target, jungler).tricks.length * 0.3;
      const killTime = target.hp / Math.max(1, combatProfile(ally, target).dps + gankProfile.dps);
      const power = (gankProfile.cc.seconds + allyCc) * 0.6 + gankProfile.burst / target.hp - escape - killTime / 8 + jungler.mobility * 0.2;
      if (!best || power > best.power) best = { power, index, lane, ally, target, gank: gankProfile, escape };
    }
    const success = best.power > 0.6;
    let outcome;
    if (success) {
      kills[side] += 1;
      award(side, [1, best.index], 300);
      outcome = `${jungler.name} gank ${laneLabel(best.lane)} cùng ${best.ally.name}: ${best.target.name} bị hạ gục.`;
    } else {
      award(enemy, [best.index], 150);
      outcome = `${jungler.name} gank ${laneLabel(best.lane)} nhưng ${best.target.name} thoát được${best.target.mobility ? ' nhờ kỹ năng lướt' : ' bằng Tốc Biến'}.`;
    }
    const reasons = [
      `Khống chế: ${jungler.name} ~${best.gank.cc.seconds.toFixed(1)}s${best.gank.cc.kinds.length ? ` (${best.gank.cc.kinds.map((kind) => CC_LABELS[kind] ?? kind).join(', ')})` : ''}`,
      `Dồn sát thương: ${round(best.gank.burst)} so với ${round(best.target.hp)} máu của ${best.target.name}`,
      `Khả năng thoát: ${best.target.name} có ${best.target.mobility} kỹ năng lướt${best.escape >= 0.8 ? ', rất khó bắt' : ''}`,
    ];
    push({ kind: 'gank', title: `Gank · ${jungler.name}`, matchup: `${jungler.name} + ${best.ally.name} vs ${best.target.name}`, winner: success ? side : enemy, score: success ? (side === 'blue' ? 0.5 : -0.5) : (side === 'blue' ? -0.2 : 0.2), outcome, reasons, groups: [] }, minute);
  };

  // ---- Outer towers at the end of laning (plates fall at 14:00) ----
  const towerPush = (minute) => {
    for (const [lane, indexes] of [['top', [0]], ['mid', [2]], ['bottom', [3, 4]]]) {
      const { groups, score: raw, blueNames, redNames } = laneScore(lane, indexes, minute, 'siege');
      const score = raw * 0.7 + clamp(laneResults[lane] ?? 0, -0.5, 0.5) * 0.3;
      const winner = winnerOf(score);
      let outcome = `Đường ${laneLabel(lane)} giằng co, trụ ngoài của cả hai bên vẫn đứng vững.`;
      if (winner) {
        const taken = takeTowers(winner, minute, 1, Math.abs(score));
        award(winner, indexes, 160 * 3);
        outcome = `${winner === 'blue' ? blueNames : redNames} ăn ${Math.min(5, 2 + round(Math.abs(score) * 10))} mảnh giáp trụ${taken ? ' và phá trụ ngoài' : ''} đường ${laneLabel(lane)}.${taken ? towerText(winner, taken) : ''}`;
      }
      push({
        kind: 'tower',
        title: `Công trụ ngoài · ${laneLabel(lane)}`,
        matchup: `${blueNames} vs ${redNames}`,
        winner,
        score: Math.round(score * 100) / 100,
        outcome,
        reasons: winner ? topReasons(groups, score) : [],
        groups: groupTable(groups),
      }, minute);
      minute += 0.4;
    }
  };

  // ---- Pick-offs: the side with better catch tools finds a lone target ----
  const usedPicks = new Set();
  const pickOff = (minute) => {
    const attempt = (side) => {
      const enemy = other(side);
      const team = states(side, minute);
      const foes = states(enemy, minute);
      let best = null;
      for (const target of foes) {
        const escape = target.mobility * 0.6 + combatProfile(target, team[0]).tricks.length * 0.3 + (frontline(target) ? 0.6 : 0);
        for (const hunter of team) {
          if (usedPicks.has(`${hunter.name}>${target.name}`)) continue;
          const profile = combatProfile(hunter, target);
          const power = profile.cc.seconds * 0.5 + profile.burst / target.hp + maxRange(hunter) / 2500 - escape;
          if (!best || power > best.power) best = { power, hunter, target, profile, escape };
        }
      }
      return best;
    };
    const blue = attempt('blue');
    const red = attempt('red');
    const diff = (blue?.power ?? -9) - (red?.power ?? -9);
    const side = (!blue && !red) || Math.abs(diff) < 0.15 ? null : diff > 0 ? 'blue' : 'red';
    let outcome = 'Hai đội cắm mắt kiểm soát tầm nhìn cẩn thận, không ai bị bắt lẻ.';
    let reasons = [];
    if (side) {
      const pick = side === 'blue' ? blue : red;
      usedPicks.add(`${pick.hunter.name}>${pick.target.name}`);
      kills[side] += 1;
      award(side, sideIndexes, 400);
      const taken = minute >= 18 ? takeTowers(side, minute, 1, 0.15) : 0;
      outcome = `${pick.hunter.name} bắt lẻ ${pick.target.name} đang đi một mình${taken ? ', đội tận dụng lợi thế người để đẩy trụ.' : '.'}${towerText(side, taken)}`;
      reasons = [
        `Khống chế: ${pick.hunter.name} ~${pick.profile.cc.seconds.toFixed(1)}s${pick.profile.cc.kinds.length ? ` (${pick.profile.cc.kinds.map((kind) => CC_LABELS[kind] ?? kind).join(', ')})` : ''}`,
        `Dồn sát thương: ${round(pick.profile.burst)} so với ${round(pick.target.hp)} máu của ${pick.target.name}`,
        `${pick.target.name} có ${pick.target.mobility} kỹ năng lướt${frontline(pick.target) ? ', là tuyến trước nhưng vẫn bị bắt' : ''}`,
      ];
    }
    push({ kind: 'pick', title: 'Bắt lẻ', matchup: side ? `${(side === 'blue' ? blue : red).hunter.name} vs ${(side === 'blue' ? blue : red).target.name}` : '', winner: side, score: side ? (side === 'blue' ? 0.4 : -0.4) : 0, outcome, reasons, groups: [] }, minute);
    return side;
  };

  // ---- Team fights around objectives ----
  const rewardText = {
    dragon: 'lấy Rồng',
    soul: 'lấy Rồng và Linh Hồn Rồng',
    grubs: 'lấy Ấu Trùng Hư Không',
    herald: 'lấy Sứ Giả, đẩy trụ',
    baron: 'lấy Baron',
    elder: 'lấy Rồng Ngàn Tuổi',
    siege: 'công trụ thành công',
    siegeHeld: 'ép sát chân trụ',
    defend: 'thủ trụ thành công',
    teamfight: 'thắng giao tranh và đẩy đường',
  };
  const teamFight = ({ minute, title, context, reward, indexes = sideIndexes, decisive = false }) => {
    const blueStates = states('blue', minute, indexes);
    const redStates = states('red', minute, indexes);
    // Defenders fight under their own towers: the deeper the push, the stronger the defence.
    const homeTurf = (side) => 1 + 0.07 * Math.max(0, towers[other(side)] - 3);
    const fightBuffs = {
      a: (minute <= baronUntil.blue ? 1.08 : 1) * homeTurf('blue'),
      b: (minute <= baronUntil.red ? 1.08 : 1) * homeTurf('red'),
    };
    const { groups } = teamGroups(data, blueStates, redStates, phaseOf(minute), context, fightBuffs, { a: label.blue, b: label.red });
    const goldLead = (teamGold('blue', minute) - teamGold('red', minute)) / 1000;
    let score = weighted(groups);
    // Gold already turned into items through the stats above; momentum adds a little more.
    score += clamp(goldLead * 0.006, -0.05, 0.05);
    let winner = winnerOf(score);
    if (decisive && !winner) winner = score > 0 || (score === 0 && goldLead >= 0) ? 'blue' : 'red';
    let outcome = 'Hai đội đánh giằng co, không ai chiếm được mục tiêu.';
    if (winner) {
      const loser = other(winner);
      const margin = Math.abs(score);
      const victims = clamp(Math.round(1 + margin * 12), 1, indexes.length);
      const losses = clamp(Math.round((0.3 - margin) * 6), 0, victims - 1);
      kills[winner] += victims;
      kills[loser] += losses;
      award(winner, indexes, victims * 300);
      award(loser, indexes, losses * 300);
      let reached = reward;
      let towersTaken = 0;
      if (reward === 'dragon') {
        dragons[winner] += 1;
        buffs[winner] += 0.03;
        if (dragons[winner] === 4) { buffs[winner] += 0.05; reached = 'soul'; }
        towersTaken = margin >= 0.3 ? 1 : 0;
      }
      if (reward === 'grubs') { award(winner, [0, 1, 2], 300); towersTaken = margin >= 0.2 ? 1 : 0; }
      if (reward === 'herald') { award(winner, [0, 1, 2], 600); towersTaken = 1 + (margin >= 0.25 ? 1 : 0); }
      if (reward === 'baron') { baronUntil[winner] = minute + 3; award(winner, sideIndexes, 1500); towersTaken = 1 + pushPower(margin); }
      if (reward === 'elder') { buffs[winner] += 0.04; towersTaken = 2 + pushPower(margin); }
      if (reward === 'siege') towersTaken = pushPower(margin) + (minute <= baronUntil[winner] ? 1 : 0);
      if (reward === 'teamfight') towersTaken = pushPower(margin) + (decisive ? 4 : 0);
      if (reward === 'siege' && winner !== siegeAttacker) reached = 'defend';
      if (reached === 'defend') towersTaken = 0;
      const pushMargin = margin + (minute <= baronUntil[winner] ? 0.1 : 0) + (reward === 'elder' ? 0.2 : 0) + (decisive ? 1 : 0);
      const taken = takeTowers(winner, minute, towersTaken, pushMargin);
      objectives[winner].push(reward);
      const held = !taken && ['siege', 'teamfight', 'baron', 'elder'].includes(reached) ? ` ${label[loser]} vẫn giữ được trụ nhờ lợi thế phòng thủ.` : '';
      if (reached === 'siege' && !taken) reached = 'siegeHeld';
      outcome = `${label[winner]} thắng giao tranh ${victims}–${losses} và ${rewardText[reached]}.${towerText(winner, taken)}${held}`;
    }
    push({
      kind: 'fight',
      title,
      matchup: `${blueStates.map((state) => state.name).join(', ')} vs ${redStates.map((state) => state.name).join(', ')}`,
      winner,
      score: Math.round(score * 100) / 100,
      outcome,
      reasons: winner ? topReasons(groups, score, 4) : [],
      groups: groupTable(groups),
    }, minute);
    return score;
  };

  const finish = (side, minute) => {
    if (result) return;
    const end = minute + 1 + (1 - dominance(lastScore)) * 1.5;
    result = { winner: side, duration: formatTime(end) };
    push({ kind: 'end', title: 'Phá nhà chính', matchup: '', winner: side, score: side === 'blue' ? 1 : -1, outcome: `${label[side]} phá hủy nhà chính và thắng game!`, reasons: [], groups: [] }, end);
  };
  const checkEnd = (minute) => {
    for (const side of sides) if (towers[side] >= 11) finish(side, minute);
    return Boolean(result);
  };

  // ---- Timeline ----
  let siegeAttacker = null;
  let lastScore = 0;
  let baronCount = 0;
  const dominance = (score) => clamp(Math.abs(score) / 0.4, 0, 1);
  overview();
  jungleStart(1.5);
  laneEvents(3, 'Đi đường cấp 3', false);
  gank('blue', 4);
  gank('red', 4.5);
  teamFight({ minute: 5.5, title: 'Tranh Rồng đầu tiên', context: 'objective', reward: 'dragon', indexes: [1, 2, 3, 4] });
  laneEvents(7, 'Đi đường cấp 6 (có chiêu cuối)', true);
  teamFight({ minute: 8.5, title: 'Tranh Ấu Trùng Hư Không', context: 'objective', reward: 'grubs', indexes: [0, 1, 2] });
  gank('blue', 9.5);
  gank('red', 10.5);
  teamFight({ minute: 11.5, title: 'Tranh Rồng thứ hai', context: 'objective', reward: 'dragon', indexes: [1, 2, 3, 4] });
  towerPush(13);
  teamFight({ minute: 15, title: 'Tranh Sứ Giả Khe Nứt', context: 'objective', reward: 'herald', indexes: [0, 1, 2] });
  lastScore = teamFight({ minute: 17, title: 'Giao tranh tổng ở Rồng thứ ba', context: 'teamfight', reward: 'dragon' });
  pickOff(18.5);

  const leader = (at) => {
    const lead = teamGold('blue', at) - teamGold('red', at) + (towers.blue - towers.red) * 800;
    return lead >= 0 ? 'blue' : 'red';
  };
  // Late game: Baron, sieges, dragons and pick-offs until a nexus falls. A dominant team moves
  // from one objective to the next quickly; an even game breathes between fights.
  let minute = 20.5 + (1 - dominance(lastScore)) * 1.5;
  let lastBaron = -10;
  let step = 0;
  while (!result) {
    if (minute >= 42) {
      lastScore = teamFight({ minute, title: 'Giao tranh quyết định', context: 'teamfight', reward: 'teamfight', decisive: true });
      if (checkEnd(minute)) break;
      minute += 2;
      continue;
    }
    const kind = ['baron', 'siege', 'dragon', 'pick', 'teamfight'][step % 5];
    if (kind === 'baron' && minute - lastBaron >= 6) {
      lastBaron = minute;
      baronCount += 1;
      lastScore = teamFight({ minute, title: baronCount === 1 ? 'Giao tranh tổng ở Baron' : `Giao tranh tổng ở Baron (lần ${baronCount})`, context: 'objective', reward: 'baron' });
    } else if (kind === 'siege' || kind === 'baron') {
      siegeAttacker = leader(minute);
      lastScore = teamFight({ minute, title: `${label[siegeAttacker]} công trụ`, context: 'siege', reward: 'siege' });
    } else if (kind === 'dragon') {
      const elderReady = dragons.blue >= 4 || dragons.red >= 4;
      lastScore = teamFight(elderReady
        ? { minute, title: 'Giao tranh tổng ở Rồng Ngàn Tuổi', context: 'teamfight', reward: 'elder' }
        : { minute, title: `Giao tranh tổng ở Rồng thứ ${dragons.blue + dragons.red + 1}`, context: 'teamfight', reward: 'dragon' });
    } else if (kind === 'pick') {
      pickOff(minute);
    } else {
      siegeAttacker = leader(minute);
      lastScore = teamFight({ minute, title: 'Giao tranh tổng giữa bản đồ', context: 'teamfight', reward: 'teamfight' });
    }
    if (checkEnd(minute)) break;
    minute += 1.5 + (1 - dominance(lastScore)) * 2;
    step += 1;
  }
  return {
    winner: result.winner,
    duration: result.duration,
    minutes: Math.round((events.at(-1).minute) * 100) / 100,
    kills: { ...kills },
    dragons: { ...dragons },
    events,
  };
}

function curveText(curve, blueName, redName) {
  const segments = [];
  for (const point of curve) {
    const owner = point.score > 0.08 ? blueName : point.score < -0.08 ? redName : null;
    const last = segments.at(-1);
    if (last && last.owner === owner) last.to = point.level;
    else segments.push({ owner, from: point.level, to: point.level });
  }
  return segments
    .map((segment) => `${segment.from === segment.to ? `cấp ${segment.from}` : `cấp ${segment.from}–${segment.to}`}: ${segment.owner ? `${segment.owner} mạnh hơn` : 'cân bằng'}`)
    .join(' · ');
}

// Per-level comparison for a lane (levels the analysis framework asks about).
export function laneCurve(data, blueUnit, redUnit) {
  return [1, 2, 3, 6, 9, 11, 13, 16, 18].map((level) => {
    const minute = minuteForLevel(level);
    const goldOf = (unit) => 500 + LANE_INCOME[unit.lane] * minute;
    const fight = duel(championState(data, blueUnit, level, goldOf(blueUnit)), championState(data, redUnit, level, goldOf(redUnit)));
    return { level, score: Math.round(fight.score * 100) / 100 };
  });
}
