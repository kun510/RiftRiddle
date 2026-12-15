// Deterministic team-battle engine. Every result is derived from champion kits, stats, levels and
// items; there is no randomness, so the same two drafts and builds always produce the same game.
import { LANES, LANE_LABELS, laneFit } from './draft.js';
import { CURATED_BUILDS } from './builds.js';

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
  { key: 'spells', label: 'Ngọc & phép bổ trợ', weight: 3 },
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

export const CC_LABELS = {
  stun: 'choáng', knockup: 'hất tung', root: 'trói chân', suppress: 'áp chế', charm: 'mê hoặc',
  fear: 'hoảng sợ', taunt: 'khiêu khích', sleep: 'ru ngủ', polymorph: 'biến hình', silence: 'câm lặng',
  ground: 'ngăn lướt', pull: 'kéo', knockback: 'đẩy lùi',
};

const SPELL_LABELS = {
  ignite: 'Thiêu Đốt', teleport: 'Dịch Chuyển', smite: 'Trừng Phạt', heal: 'Hồi Máu',
  exhaust: 'Kiệt Sức', barrier: 'Lá Chắn', mark: 'Ném Tuyết',
};

// ---------- Runes ----------
// Keystones change a champion's numbers a little; a keystone that does not suit the champion's
// class only gives part of its value.
const KEYSTONE_EFFECTS = {
  Electrocute: { burst: 0.08 }, DarkHarvest: { burst: 0.07 }, HailOfBlades: { burst: 0.05, dps: 0.04 },
  GlacialAugment: { cc: 0.4, hp: 0.02 }, UnsealedSpellbook: { dps: 0.02, hp: 0.03 }, FirstStrike: { burst: 0.05 },
  PressTheAttack: { burst: 0.04, dps: 0.05 }, LethalTempo: { dps: 0.09 }, FleetFootwork: { heal: 0.06, hp: 0.02 },
  Conqueror: { dps: 0.07, heal: 0.04 }, GraspOfTheUndying: { hp: 0.06, heal: 0.03 }, Aftershock: { hp: 0.08, cc: 0.1 },
  Guardian: { hp: 0.05 }, SummonAery: { burst: 0.03, hp: 0.02 }, ArcaneComet: { burst: 0.06 },
  PhaseRush: { dps: 0.03, hp: 0.03 }, DeathfireTouch: { dps: 0.06 },
};
const KEYSTONE_FITS = {
  marksman: ['LethalTempo', 'PressTheAttack', 'FleetFootwork', 'HailOfBlades'],
  assassin: ['Electrocute', 'DarkHarvest', 'HailOfBlades', 'FirstStrike'],
  burst: ['Electrocute', 'ArcaneComet', 'DarkHarvest', 'FirstStrike'],
  battlemage: ['Conqueror', 'PhaseRush', 'DeathfireTouch', 'ArcaneComet'],
  artillery: ['ArcaneComet', 'SummonAery', 'FirstStrike'],
  skirmisher: ['Conqueror', 'LethalTempo', 'FleetFootwork', 'PressTheAttack'],
  juggernaut: ['Conqueror', 'GraspOfTheUndying', 'PhaseRush'],
  diver: ['Conqueror', 'Electrocute', 'Aftershock', 'HailOfBlades'],
  vanguard: ['Aftershock', 'GlacialAugment', 'Guardian'],
  warden: ['Guardian', 'Aftershock', 'GraspOfTheUndying'],
  enchanter: ['SummonAery', 'Guardian', 'GlacialAugment'],
  catcher: ['Aftershock', 'GlacialAugment', 'Guardian', 'HailOfBlades'],
  specialist: ['Conqueror', 'ArcaneComet', 'GraspOfTheUndying', 'UnsealedSpellbook'],
};
const SECONDARY_EFFECTS = {
  Precision: { dps: 0.03 }, Domination: { burst: 0.03 }, Sorcery: { burst: 0.02, dps: 0.01 },
  Resolve: { hp: 0.03 }, Inspiration: { dps: 0.015, hp: 0.015 },
};
const SECONDARY_BY_ROLE = {
  marksman: 'Domination', assassin: 'Sorcery', burst: 'Inspiration', battlemage: 'Inspiration', artillery: 'Inspiration',
  skirmisher: 'Resolve', juggernaut: 'Resolve', diver: 'Domination', vanguard: 'Inspiration', warden: 'Inspiration',
  enchanter: 'Resolve', catcher: 'Inspiration', specialist: 'Precision',
};

function runeTrees(data) {
  return data.runes ?? [];
}

export function keystoneFit(profile, keystone) {
  return profile.roles.some((role) => KEYSTONE_FITS[role]?.includes(keystone));
}

// The page a player gets when they leave runes to the computer.
export function recommendRunes(data, championId) {
  const profile = data.champions[championId];
  const role = profile.roles.includes('marksman') ? 'marksman' : profile.roles[0] ?? 'specialist';
  const keystone = (KEYSTONE_FITS[role] ?? KEYSTONE_FITS.specialist)
    .find((key) => key !== 'FirstStrike' || profile.damageType === 'magic') ?? 'Conqueror';
  const primary = runeTrees(data).find((tree) => tree.keystones.some((rune) => rune.key === keystone));
  let secondary = SECONDARY_BY_ROLE[role] ?? 'Precision';
  if (primary?.key === secondary) secondary = secondary === 'Inspiration' ? 'Resolve' : 'Inspiration';
  return { keystone, secondary };
}

export function validateRunes(data, runes) {
  if (!runes || typeof runes !== 'object') return 'Bảng ngọc không hợp lệ.';
  const trees = runeTrees(data);
  const primary = trees.find((tree) => tree.keystones.some((rune) => rune.key === runes.keystone));
  if (!primary) return 'Ngọc chính không hợp lệ.';
  if (!trees.some((tree) => tree.key === runes.secondary) || runes.secondary === primary.key) return 'Nhánh phụ phải khác nhánh chính.';
  return null;
}

// Names of the full page (keystone, three minor runes, two secondary runes) for display.
export function runePage(data, runes) {
  const trees = runeTrees(data);
  const primary = trees.find((tree) => tree.keystones.some((rune) => rune.key === runes?.keystone));
  const secondary = trees.find((tree) => tree.key === runes?.secondary);
  if (!primary || !secondary) return null;
  return {
    primary: primary.name,
    keystone: primary.keystones.find((rune) => rune.key === runes.keystone).name,
    minors: primary.slots.map((slot) => slot[0].name),
    secondary: secondary.name,
    secondaryRunes: secondary.slots.slice(0, 2).map((slot) => slot[0].name),
  };
}

function runeModifiers(data, profile, runes) {
  const mods = { burst: 0, dps: 0, hp: 0, heal: 0, cc: 0 };
  if (!runes) return { mods, fit: false, keystone: null };
  const fit = keystoneFit(profile, runes.keystone);
  for (const [stat, value] of Object.entries(KEYSTONE_EFFECTS[runes.keystone] ?? {})) mods[stat] += value * (fit ? 1 : 0.4);
  for (const [stat, value] of Object.entries(SECONDARY_EFFECTS[runes.secondary] ?? {})) mods[stat] += value;
  return { mods, fit, keystone: runes.keystone };
}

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

export const LANE_INCOME = { top: 380, jungle: 360, mid: 400, bottom: 420, support: 240 };
export const LEVEL_BY_MINUTE = [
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

export const clamp = (value, min = -1, max = 1) => Math.min(max, Math.max(min, value));
export const round = (value) => Math.round(value);
export const ratioScore = (mine, theirs, base = 3) => clamp(Math.log(Math.max(mine, 1e-6) / Math.max(theirs, 1e-6)) / Math.log(base));
export const formatTime = (minutes) => {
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

// `extras` carries data/cosmetics.json (runes, skins, wards) and data/champion-balance.json.
export function createBattleData(combat, extras = {}) {
  const data = {
    version: combat.version,
    champions: combat.champions,
    items: combat.items,
    itemsById: new Map(combat.items.map((item) => [item.id, item])),
    scaling: new Map(),
    runes: extras.cosmetics?.runes ?? [],
    skins: extras.cosmetics?.skins ?? {},
    wards: extras.cosmetics?.wards ?? [],
    balance: extras.balance ?? {},
  };
  // Vietnamese ability names for commentary (the English one stays in nameEn).
  for (const [championId, names] of Object.entries(extras.cosmetics?.spells ?? {})) {
    for (const ability of combat.champions[championId]?.abilities ?? []) {
      ability.nameEn ??= ability.name;
      if (names[ability.key]) ability.name = names[ability.key];
    }
  }
  data.keystoneNames = Object.fromEntries(data.runes.flatMap((tree) => tree.keystones.map((rune) => [rune.key, rune.name])));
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

export function primaryRole(profile) {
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
  // Catchers whose kit is mostly damage (Zyra, Morgana) build like mages in the real game.
  if (role === 'catcher' && magic && profile.tags?.[0] === 'Mage') role = 'burst';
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
  // Curated core build first (skipping anything already chosen and a second pair of boots).
  const curated = (CURATED_BUILDS[championId] ?? []).filter((id) => data.itemsById.has(id));
  for (const id of curated) {
    const index = slots.findIndex((slot) => !slot);
    const item = data.itemsById.get(id);
    if (index < 0) break;
    if (chosen.has(id) || (item.boots && hasBoots())) continue;
    slots[index] = id;
    chosen.add(id);
    dampen(item);
  }
  // Keep the filler in the same damage family as the core (no Infinity Edge on an AP mage).
  const categories = slots.filter(Boolean).map((id) => data.itemsById.get(id)?.category);
  const apCount = categories.filter((category) => category === 'ap').length;
  const adCount = categories.filter((category) => category === 'ad').length;
  const forbidden = curated.length >= 4 && apCount >= 3 && adCount === 0 ? 'ad'
    : curated.length >= 4 && adCount >= 3 && apCount === 0 ? 'ap' : null;
  const order = [0, 1, 2, 3, 4, 5].filter((index) => !slots[index]);
  for (const index of order) {
    const wantBoots = !hasBoots() && (index === 1 || order.at(-1) === index);
    const item = best((candidate) => (wantBoots ? candidate.boots : !candidate.boots)
      && candidate.category !== forbidden);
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

export function itemsOwned(data, itemIds, gold) {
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
  state.runes = unit.runes ?? recommendRunes(data, unit.championId);
  state.rune = runeModifiers(data, profile, state.runes);
  state.runeName = data.keystoneNames?.[state.runes.keystone] ?? state.runes.keystone;
  // Balance factor from scripts/balance-champions.js keeps off-meta champions playable.
  state.power = data.balance?.[unit.championId] ?? 1;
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
  const mods = state.rune?.mods ?? { burst: 0, dps: 0, hp: 0, heal: 0, cc: 0 };
  const power = state.power ?? 1;
  return {
    burst: burst * (1 + mods.burst) * power,
    dps: dps * (1 + mods.dps) * power,
    auto, combo, trueOrPercent, tricks, shield, reviveMultiplier, reduction,
    cc: { ...cc, seconds: cc.seconds * (1 + mods.cc) },
    heal: heal * (1 + mods.heal) + state.hp * mods.heal * 0.01,
    strongest: strongest?.damage ? strongest.entry.ability.name : null,
    effectiveHp: (state.hp + shield) * reviveMultiplier * reduction * (1 + mods.hp) * power,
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

export function soloPower(state, dummy) {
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

export function maxRange(state) {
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

function runeName(state) {
  return state.runeName ?? state.rune?.keystone ?? 'mặc định';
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
  const runeValue = (state) => (state.rune?.fit ? 0.25 : state.rune?.keystone ? -0.15 : 0);
  const spellScore = value(a, b, fight.firstOffense, fight.secondOffense) - value(b, a, fight.secondOffense, fight.firstOffense);
  const runeScore = runeValue(a) - runeValue(b);
  const score = clamp(spellScore + runeScore);
  const [winner] = names(a, b, score);
  const state = score >= 0 ? a : b;
  if (Math.abs(runeScore) > Math.abs(spellScore)) {
    const loser = score >= 0 ? b : a;
    return { score, why: `${winner} chọn ngọc ${runeName(state)} hợp tướng${loser.rune?.fit ? '' : `, còn ${loser.name} dùng ${runeName(loser)} không hợp`}` };
  }
  return { score, why: `${winner} dùng Tốc Biến + ${SPELL_LABELS[state.spell] ?? state.spell} hợp kèo hơn` };
}

function environmentGroup(a, b, context) {
  const value = (state) => {
    const role = primaryRole(state.profile);
    if (context === 'lane') {
      return (state.profile.melee ? (state.mobility ? -0.05 : -0.2) : 0.2) + (role === 'artillery' ? 0.25 : 0);
    }
    if (context === 'skirmish') return state.mobility * 0.15 + (['catcher', 'assassin', 'diver'].includes(role) ? 0.2 : 0);
    if (context === 'siege') return (state.profile.melee ? -0.1 : 0.15) + (role === 'artillery' ? 0.25 : role === 'marksman' ? 0.15 : 0);
    if (context === 'aram') {
      return (state.profile.melee ? -0.08 : 0.1) + (role === 'artillery' ? 0.3 : role === 'battlemage' ? 0.15 : 0)
        + state.abilities.filter(({ ability }) => ability.aoe && ability.damage.length).length * 0.06;
    }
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
    aram: 'Vực Gió Hú một đường hẹp: lợi cho cấu rỉa tầm xa và kỹ năng diện rộng',
  }[context];
  return { score, why: `${winner} hợp điều kiện hơn (${text})` };
}

function counterRules(data, a, b, fight, phase) {
  const rules = [];
  const offA = fight.firstOffense;
  const offB = fight.secondOffense;
  const roleB = primaryRole(b.profile);
  if (!a.profile.melee && a.range >= 450 && b.profile.melee && !b.mobility) rules.push(`Khắc chế tầm đánh: tầm đánh ${round(a.range)} của ${a.name} thả diều ${b.name} (cận chiến, không có lướt)`);
  if (offA.cc.seconds >= 1.5 && b.mobility >= 2) rules.push(`Khắc chế cơ động: khống chế của ${a.name} bắt được ${b.name} dù có ${b.mobility} kỹ năng lướt`);
  if (offA.tricks.length && ['assassin', 'burst'].includes(roleB)) rules.push(`Khắc chế dồn sát thương: ${offA.tricks[0]} giúp ${a.name} hoá giải combo của ${b.name}`);
  if ((offA.trueOrPercent || a.armorPen || a.magicPenPercent) && (b.hp > 2200 || ['vanguard', 'warden', 'juggernaut'].includes(roleB))) rules.push(`Khắc chế đỡ đòn: ${a.name} có sát thương chuẩn/% máu/xuyên giáp chống ${b.name}`);
  if ((a.effects.has('antiHeal') || a.spell === 'ignite') && offB.heal > 20) rules.push(`Khắc chế hồi máu: ${a.name} giảm hồi máu, khắc khả năng hồi phục của ${b.name}`);
  if ((a.abilities.some(({ ability }) => ability.flags.ccImmune) || a.tenacity >= 30) && offB.cc.seconds >= 2) rules.push(`Khắc chế khống chế: ${a.name} kháng/hoá giải khống chế của ${b.name}`);
  if (roleB === 'artillery' && (offA.heal > 15 || a.mobility >= 1)) rules.push(`Khắc chế cấu rỉa: ${a.name} hồi phục/áp sát được trước lối cấu rỉa của ${b.name}`);
  const indexA = data.scaling.get(a.championId) ?? data.scalingMedian;
  const indexB = data.scaling.get(b.championId) ?? data.scalingMedian;
  if (phase === 'early' && indexA <= data.scalingLow && indexB >= data.scalingHigh) rules.push(`Khắc chế sức mạnh theo thời gian: ${a.name} ép lợi thế trước khi ${b.name} mạnh lên`);
  if (['skirmisher', 'juggernaut'].includes(primaryRole(a.profile)) && ['enchanter', 'artillery', 'marksman', 'catcher'].includes(roleB)) rules.push(`Khắc chế solo: ${a.name} solo áp đảo ${b.name}`);
  return rules;
}

function counterGroup(data, a, b, fight, phase) {
  const forA = counterRules(data, a, b, fight, phase);
  const forB = counterRules(data, b, a, { firstOffense: fight.secondOffense, secondOffense: fight.firstOffense }, phase);
  const score = clamp((forA.length - forB.length) * 0.35);
  const list = score >= 0 ? forA : forB;
  return { score, why: list[0] ?? 'Không có quan hệ khắc chế rõ ràng', rules: { a: forA, b: forB } };
}

export function laneGroups(data, a, b, phase, context) {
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

export function weighted(groups) {
  return GROUPS.reduce((sum, group) => sum + (groups[group.key]?.score ?? 0) * group.weight, 0) / 100;
}

export function topReasons(groups, total, count = 3) {
  const side = Math.sign(total) || 1;
  return GROUPS
    .map((group) => ({ ...group, ...groups[group.key], contribution: (groups[group.key]?.score ?? 0) * group.weight }))
    .filter((group) => group.why && Math.sign(group.contribution) === side && Math.abs(group.contribution) >= 0.5)
    .sort((first, second) => Math.abs(second.contribution) - Math.abs(first.contribution))
    .slice(0, count)
    .map((group) => `${group.label}: ${group.why}`);
}

export function groupTable(groups) {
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

export const ARCHETYPE_LABELS = { engage: 'mở giao tranh', poke: 'cấu rỉa', protect: 'bảo kê xạ thủ', pick: 'bắt lẻ', dive: 'lao vào hậu phương' };
const ARCHETYPE_BEATS = { engage: ['poke', 'pick'], poke: ['protect', 'dive'], protect: ['dive', 'pick'], pick: ['poke'], dive: ['poke', 'engage'] };

export function strategyGroup(teamA, teamB, nameA, nameB) {
  const archetypeA = teamArchetype(teamA);
  const archetypeB = teamArchetype(teamB);
  const score = ARCHETYPE_BEATS[archetypeA].includes(archetypeB) ? 0.6 : ARCHETYPE_BEATS[archetypeB].includes(archetypeA) ? -0.6 : 0;
  if (!score) return { score, why: `Hai đội hình (${ARCHETYPE_LABELS[archetypeA]} / ${ARCHETYPE_LABELS[archetypeB]}) không khắc nhau rõ`, archetypes: [archetypeA, archetypeB] };
  const [winner, winnerType, loserType] = score > 0 ? [nameA, archetypeA, archetypeB] : [nameB, archetypeB, archetypeA];
  return { score, why: `Đội hình ${ARCHETYPE_LABELS[winnerType]} của ${winner} khắc đội hình ${ARCHETYPE_LABELS[loserType]}`, archetypes: [archetypeA, archetypeB] };
}

export function frontline(state) {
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

export function teamGroups(data, teamA, teamB, phase, context, buffs, labels) {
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

// The match timeline lives in src/simulation.js; it is re-exported here for existing imports.
export function phaseOf(minute) {
  return minute < 14 ? 'early' : minute < 25 ? 'mid' : 'late';
}

export function curveText(curve, blueName, redName) {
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

export { simulateGame, simulateAram } from './simulation.js';
