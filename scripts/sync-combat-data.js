// Builds data/combat.json: the champion combat profiles and Summoner's Rift items used by the
// team-battle mode. Champion kits come from Meraki Analytics (structured LoL Wiki data); items and
// champions Meraki does not have yet come from Riot Data Dragon.
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const merakiChampionsUrl = 'https://cdn.merakianalytics.com/riot/lol/resources/latest/en-US/champions.json';
const catalogueUrl = new URL('../data/champions.json', import.meta.url);
const overridesUrl = new URL('../data/combat-overrides.json', import.meta.url);
const outputUrl = new URL('../data/combat.json', import.meta.url);

async function fetchJson(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}`);
  return response.json();
}

const catalogue = JSON.parse(await readFile(catalogueUrl, 'utf8'));
const overrides = JSON.parse(await readFile(overridesUrl, 'utf8'));
// Hand-checked crowd control and mobility for every champion (replaces what the text parser guessed).
const kits = JSON.parse(await readFile(new URL('../data/champion-kits.json', import.meta.url), 'utf8'));
const version = catalogue.version;
const ddBase = `https://ddragon.leagueoflegends.com/cdn/${encodeURIComponent(version)}/data/en_US`;
const ddBaseVi = `https://ddragon.leagueoflegends.com/cdn/${encodeURIComponent(version)}/data/vi_VN`;
const wardSkinsUrl = 'https://raw.communitydragon.org/latest/plugins/rcp-be-lol-game-data/global/vi_vn/v1/ward-skins.json';
const cosmeticsUrl = new URL('../data/cosmetics.json', import.meta.url);
const [meraki, ddItems, ddItemsVi, ddRunesVi, wardSkins] = await Promise.all([
  fetchJson(merakiChampionsUrl),
  fetchJson(`${ddBase}/item.json`),
  fetchJson(`${ddBaseVi}/item.json`),
  fetchJson(`${ddBaseVi}/runesReforged.json`),
  fetchJson(wardSkinsUrl),
]);

const subclassNames = new Set([
  'assassin', 'burst', 'battlemage', 'artillery', 'marksman', 'skirmisher', 'juggernaut',
  'diver', 'vanguard', 'warden', 'enchanter', 'catcher', 'specialist',
]);
const defaultCcDurations = {
  stun: 1.25, knockup: 1, root: 1.5, suppress: 1.75, charm: 1.4, fear: 1.4, taunt: 1.25,
  sleep: 1.5, polymorph: 1.5, silence: 1.5, ground: 1.5, pull: 0.6, knockback: 0.6,
};
const ccPatterns = {
  stun: /\bstun/i,
  knockup: /knock(?:s|ing|ed)? (?:them |the target |enemies |him |her )?(?:up|airborne)|\bairborne\b/i,
  root: /\broot|\bsnare/i,
  suppress: /suppress/i,
  charm: /\bcharm/i,
  fear: /\bfear|\bflee|nearsight.*fear/i,
  taunt: /\btaunt/i,
  sleep: /\bsleep|\bdrows/i,
  polymorph: /polymorph/i,
  silence: /silenc/i,
  ground: /\bground(?:s|ed|ing)\b/i,
  pull: /\bpull|\bdrag/i,
  knockback: /knock(?:s|ing|ed)? (?:them |the target |enemies |him |her )?(?:back|away|aside)|displace/i,
};
const flagPatterns = {
  slow: /\bslow/i,
  dash: /\bdash|\blunge|\bleap|\bjump|\bvault|charges? (?:forward|toward)|\bpounce|\bhop/i,
  blink: /\bblink|teleport/i,
  speed: /bonus movement speed|movement speed bonus/i,
  shield: /\bshield/i,
  heal: /\bheal(?!th)|restores? .*health/i,
  untargetable: /untargetable/i,
  invulnerable: /invulnerab|\bstasis\b|cannot be reduced below|cannot die/i,
  ccImmune: /immun(?:e|ity) to (?:all )?crowd control|crowd control immun|\bunstoppable\b|\bcleans/i,
  spellShield: /spell ?shield|blocks? (?:the next )?(?:incoming )?(?:enemy )?abilit/i,
  revive: /\brevive|\bresurrect|\breassembl|\brebirth/i,
  execute: /\bexecut/i,
  stealth: /\binvisib|\bcamouflag|\bstealth/i,
  damageReduction: /damage reduction|reduc(?:e|es|ing) (?:all )?(?:incoming )?damage taken|takes? reduced damage/i,
  trueDamage: /true damage/i,
  critScaling: /critical strike chance|critically strike/i,
  maxHealthDamage: /(?:target'?s|their|enemy'?s?) maximum health/i,
  missingHealthDamage: /(?:target'?s|their|enemy'?s?) missing health/i,
};
const excludedDamage = /minion|monster|non-champion|structure|turret|tower|ward|clone|reduc|increased damage|enhanced damage|bonus damage per stack|damage stored|per stack|per soul|reflect|capped|reduced|damage transfer|amplif|maximum stored|storm|mark detonation threshold/i;

function numbersOf(values) {
  return values.map((value) => (Number.isFinite(value) ? Math.round(value * 1000) / 1000 : 0));
}

function classifyUnit(rawUnit) {
  const unit = rawUnit.trim().toLowerCase().replace(/\s+/g, ' ');
  if (unit === '' || unit === 'units') return 'base';
  if (/per 100/.test(unit)) return null;
  if (unit === '% ap') return 'ap';
  if (unit === '% ad') return 'ad';
  if (unit === '% bonus ad') return 'bonusAd';
  if (/target'?s maximum health|of the target'?s maximum health/.test(unit)) return 'targetMaxHp';
  if (/target'?s (?:current) health/.test(unit)) return 'targetCurrentHp';
  if (/target'?s missing health/.test(unit)) return 'targetMissingHp';
  if (/bonus health/.test(unit)) return 'bonusHp';
  if (/maximum health/.test(unit)) return 'maxHp';
  if (/bonus armor/.test(unit)) return 'bonusArmor';
  if (/bonus magic resist/.test(unit)) return 'bonusMr';
  if (unit === '% armor' || /of (?:his|her|its) armor/.test(unit)) return 'armor';
  if (unit === 'seconds') return 'seconds';
  if (unit === '%') return 'percent';
  return null;
}

function formulaOf(modifiers) {
  const formula = {};
  for (const modifier of modifiers) {
    const kind = classifyUnit(modifier.units?.[0] ?? '');
    if (!kind) continue;
    const values = numbersOf(modifier.values ?? []);
    if (!values.length) continue;
    const scaled = ['base', 'seconds', 'percent'].includes(kind) ? values : values.map((value) => value / 100);
    if (formula[kind]) formula[kind] = formula[kind].map((value, index) => value + (scaled[index] ?? scaled.at(-1)));
    else formula[kind] = scaled;
  }
  return Object.keys(formula).length ? formula : null;
}

function averageFormulas(first, second) {
  const result = {};
  for (const key of new Set([...Object.keys(first), ...Object.keys(second)])) {
    const a = first[key] ?? [0];
    const b = second[key] ?? [0];
    const length = Math.max(a.length, b.length);
    result[key] = Array.from({ length }, (_, index) => ((a[index] ?? a.at(-1)) + (b[index] ?? b.at(-1))) / 2);
  }
  return result;
}

function scaleFormula(formula, factor) {
  return Object.fromEntries(Object.entries(formula).map(([key, values]) => [
    key,
    key === 'seconds' ? values : values.map((value) => Math.round(value * factor * 1000) / 1000),
  ]));
}

function damageTypeOf(attribute, fallback) {
  if (/true/i.test(attribute)) return 'true';
  if (/physical/i.test(attribute)) return 'physical';
  if (/magic/i.test(attribute)) return 'magic';
  if (/mixed/i.test(attribute)) return 'mixed';
  return fallback;
}

function abilityDamageType(raw, adaptive) {
  if (raw === 'PHYSICAL_DAMAGE') return 'physical';
  if (raw === 'MAGIC_DAMAGE') return 'magic';
  if (raw === 'TRUE_DAMAGE') return 'true';
  if (raw === 'MIXED_DAMAGE') return 'mixed';
  return adaptive;
}

function firstNumber(value) {
  if (typeof value === 'number') return value;
  if (typeof value !== 'string') return 0;
  if (/global/i.test(value)) return 5000;
  const match = value.match(/\d+(?:\.\d+)?/);
  return match ? Number(match[0]) : 0;
}

function effectDamage(effect, fallbackType) {
  const entries = effect.leveling.filter((entry) => /damage/i.test(entry.attribute) && !excludedDamage.test(entry.attribute));
  if (!entries.length) return null;
  const totals = entries.filter((entry) => /^total/i.test(entry.attribute));
  const pool = totals.length ? totals : entries;
  const minimum = pool.find((entry) => /^minimum/i.test(entry.attribute));
  const maximum = pool.find((entry) => /^maximum/i.test(entry.attribute));
  let formula;
  let attribute;
  if (minimum && maximum) {
    const low = formulaOf(minimum.modifiers);
    const high = formulaOf(maximum.modifiers);
    if (!low || !high) return null;
    formula = averageFormulas(low, high);
    attribute = maximum.attribute;
  } else {
    const entry = pool.find((candidate) => !/^minimum|^maximum/i.test(candidate.attribute)) ?? maximum ?? pool[0];
    formula = formulaOf(entry.modifiers);
    if (!formula) return null;
    attribute = entry.attribute;
    if (/^maximum/i.test(attribute)) formula = scaleFormula(formula, 0.7);
    if (/per (?:tick|second|hit|bullet|pulse|bolt)/i.test(attribute)) formula = scaleFormula(formula, 3);
  }
  delete formula.seconds;
  delete formula.percent;
  if (!Object.keys(formula).length) return null;
  return { type: damageTypeOf(attribute, fallbackType), ...formula, ...(totals.length ? { total: true } : {}) };
}

function effectAmount(effect, pattern, exclude = /$^/) {
  const entry = effect.leveling.find((candidate) => pattern.test(candidate.attribute) && !exclude.test(candidate.attribute));
  if (!entry) return null;
  const formula = formulaOf(entry.modifiers);
  if (!formula) return null;
  delete formula.seconds;
  delete formula.percent;
  return Object.keys(formula).length ? formula : null;
}

function flagsFromText(text) {
  const flags = {};
  for (const [name, pattern] of Object.entries(flagPatterns)) if (pattern.test(text)) flags[name] = true;
  // Sentences about crowd control the champion suffers (or is immune to) are not crowd control it applies.
  const ccText = text
    .split(/(?<=[.!?])\s+/)
    .filter((sentence) => !/crowd control|will be (?:knocked|interrupted)|is (?:interrupted|immune)|cannot be/i.test(sentence))
    .join(' ');
  const cc = {};
  for (const [name, pattern] of Object.entries(ccPatterns)) if (pattern.test(ccText)) cc[name] = defaultCcDurations[name];
  return { flags, cc };
}

function ccFromLeveling(effect, cc) {
  for (const entry of effect.leveling) {
    const match = entry.attribute.match(/(stun|root|knock ?up|airborne|suppression|charm|fear|flee|taunt|sleep|silence|polymorph|disable|ground)\w* duration/i);
    if (!match) continue;
    const seconds = numbersOf(entry.modifiers?.[0]?.values ?? []);
    const duration = seconds.length ? Math.max(...seconds) : 0;
    if (!duration || duration > 4) continue;
    const word = match[1].toLowerCase().replace(' ', '');
    const type = word.startsWith('knock') || word === 'airborne' ? 'knockup'
      : word.startsWith('suppress') ? 'suppress'
        : word === 'flee' ? 'fear'
          : word === 'disable' ? 'stun'
            : word;
    cc[type] = Math.max(cc[type] ?? 0, duration);
  }
}

function slowStrength(effect) {
  const entry = effect.leveling.find((candidate) => /slow/i.test(candidate.attribute) && !/duration/i.test(candidate.attribute));
  if (!entry) return 0;
  const values = numbersOf(entry.modifiers?.[0]?.values ?? []);
  return values.length ? Math.min(99, Math.max(...values)) : 0;
}

function parseMerakiAbility(key, forms, adaptive) {
  let best = null;
  for (const form of forms) {
    const fallbackType = abilityDamageType(form.damageType, adaptive);
    const text = form.effects.map((effect) => effect.description).join(' ');
    const { flags, cc } = flagsFromText(text);
    const damage = [];
    let shield = null;
    let heal = null;
    let slow = 0;
    for (const effect of form.effects) {
      const part = effectDamage(effect, fallbackType);
      if (part?.total) {
        // A "Total ... Damage" line already sums the earlier hits of the same ability.
        damage.length = 0;
        delete part.total;
        damage.push(part);
      } else if (part) {
        damage.push(part);
      }
      shield ??= effectAmount(effect, /shield/i);
      heal ??= effectAmount(effect, /heal|health restored/i, /reduc|percentage/i);
      ccFromLeveling(effect, cc);
      slow = Math.max(slow, slowStrength(effect));
    }
    const targeting = String(form.targeting ?? '');
    const cooldown = form.cooldown?.modifiers?.[0]?.values?.length
      ? numbersOf(form.cooldown.modifiers[0].values)
      : null;
    const ability = {
      key,
      name: form.name,
      cooldown,
      range: firstNumber(form.targetRange) || firstNumber(form.effectRadius) || 0,
      reliable: /unit|auto|proximity/i.test(targeting) && !/direction|location/i.test(targeting.split('/')[0]),
      aoe: Boolean(form.effectRadius || form.angle || form.innerRadius)
        || /location|proximity/i.test(targeting)
        || /(?:all |nearby |surrounding )enemies|enemies (?:hit|in|within|around)|in an area|in the area/i.test(text),
      damage,
      shield,
      heal,
      cc,
      slow,
      flags,
    };
    const weight = damage.length * 10 + Object.keys(cc).length * 5 + Object.keys(flags).length;
    if (!best || weight > best.weight) best = { weight, ability };
  }
  return best?.ability ?? null;
}

const roleRules = [
  ['marksman', (champion) => champion.tags.includes('Marksman')],
  ['assassin', (champion) => champion.tags[0] === 'Assassin'],
  ['enchanter', (champion, text) => champion.tags.includes('Support') && /shield|heal/i.test(text)],
  ['catcher', (champion) => champion.tags.includes('Support')],
  ['vanguard', (champion, text) => champion.tags[0] === 'Tank' && /knock|stun|charge|dash/i.test(text)],
  ['warden', (champion) => champion.tags[0] === 'Tank'],
  ['diver', (champion, text) => champion.tags[0] === 'Fighter' && /dash|teleport|leap/i.test(text)],
  ['juggernaut', (champion) => champion.tags[0] === 'Fighter'],
  ['burst', (champion) => champion.tags.includes('Mage')],
];

function estimatedFormula(key, adaptive, attackRange) {
  const ratioKey = adaptive === 'magic' ? 'ap' : 'bonusAd';
  if (key === 'R') return { type: adaptive, base: [150, 250, 350], [ratioKey]: [adaptive === 'magic' ? 0.75 : 0.9] };
  if (key === 'P') return null;
  return {
    type: adaptive,
    base: attackRange > 300 ? [55, 90, 125, 160, 195] : [60, 95, 130, 165, 200],
    [ratioKey]: [adaptive === 'magic' ? 0.6 : 0.8],
  };
}

function profileFromDataDragon(champion, ddChampion, override = {}) {
  const stats = ddChampion.stats;
  const adaptive = override.damageType ?? (ddChampion.info.magic > ddChampion.info.attack ? 'magic' : 'physical');
  const strip = (html) => String(html ?? '').replace(/<[^>]+>/g, ' ');
  const spells = ddChampion.spells.map((spell, index) => ({ key: ['Q', 'W', 'E', 'R'][index], text: strip(spell.description), spell }));
  const allText = [strip(ddChampion.passive.description), ...spells.map((entry) => entry.text)].join(' ');
  const abilities = [
    { key: 'P', text: strip(ddChampion.passive.description), spell: null },
    ...spells,
  ].map(({ key, text, spell }) => {
    const { flags, cc } = flagsFromText(text);
    const damageFormula = /damag/i.test(text) ? estimatedFormula(key, adaptive, stats.attackrange) : null;
    return {
      key,
      name: spell?.name ?? ddChampion.passive.name,
      cooldown: spell ? numbersOf(spell.cooldown) : null,
      range: spell ? Math.min(5000, Number(spell.range?.[0]) || 0) : 0,
      reliable: !/throw|stab in a direction|skillshot/i.test(text),
      aoe: /enemies|around|area/i.test(text),
      damage: damageFormula ? [damageFormula] : [],
      shield: flags.shield ? { base: [60, 90, 120, 150, 180] } : null,
      heal: flags.heal ? { base: [40, 60, 80, 100, 120] } : null,
      cc,
      slow: flags.slow ? 25 : 0,
      flags,
    };
  });
  const roles = override.roles
    ?? [roleRules.find(([, rule]) => rule(champion, allText))?.[0] ?? 'specialist'];
  return {
    name: champion.name,
    estimated: true,
    roles,
    tags: champion.tags,
    positions: champion.metadata.positions,
    melee: stats.attackrange < 300,
    damageType: adaptive,
    resource: ddChampion.partype || 'None',
    ratings: {
      damage: Math.max(1, Math.round(ddChampion.info.attack / 3.4)),
      toughness: Math.max(1, Math.round(ddChampion.info.defense / 3.4)),
      control: Math.max(1, Math.min(3, abilities.reduce((sum, ability) => sum + Object.keys(ability.cc).length, 0))),
      mobility: Math.max(1, Math.min(3, abilities.filter((ability) => ability.flags.dash || ability.flags.blink).length + 1)),
      utility: Math.max(1, Math.min(3, abilities.filter((ability) => ability.shield || ability.heal).length + 1)),
    },
    stats: {
      hp: [stats.hp, stats.hpperlevel],
      hpRegen: [stats.hpregen, stats.hpregenperlevel],
      armor: [stats.armor, stats.armorperlevel],
      mr: [stats.spellblock, stats.spellblockperlevel],
      ad: [stats.attackdamage, stats.attackdamageperlevel || (stats.attackrange < 300 ? 3.5 : 2.8)],
      attackSpeed: [stats.attackspeed, stats.attackspeedperlevel],
      attackSpeedRatio: stats.attackspeed,
      range: stats.attackrange,
      moveSpeed: stats.movespeed,
    },
    abilities,
  };
}

function profileFromMeraki(champion, source) {
  const adaptive = source.adaptiveType === 'MAGIC_DAMAGE' ? 'magic' : 'physical';
  const roles = source.roles.map((role) => role.toLowerCase()).filter((role) => subclassNames.has(role));
  const abilities = ['P', 'Q', 'W', 'E', 'R']
    .map((key) => parseMerakiAbility(key, source.abilities[key] ?? [], adaptive))
    .filter(Boolean);
  const stat = (name) => [source.stats[name]?.flat ?? 0, source.stats[name]?.perLevel ?? 0];
  return {
    name: champion.name,
    estimated: false,
    roles: roles.length ? roles : ['specialist'],
    tags: champion.tags,
    positions: champion.metadata.positions,
    melee: source.attackType === 'MELEE',
    damageType: adaptive,
    resource: source.resource ?? 'NONE',
    ratings: {
      damage: source.attributeRatings?.damage ?? 2,
      toughness: source.attributeRatings?.toughness ?? 2,
      control: source.attributeRatings?.control ?? 2,
      mobility: source.attributeRatings?.mobility ?? 2,
      utility: source.attributeRatings?.utility ?? 2,
    },
    stats: {
      hp: stat('health'),
      hpRegen: stat('healthRegen'),
      armor: stat('armor'),
      mr: stat('magicResistance'),
      ad: stat('attackDamage'),
      attackSpeed: [source.stats.attackSpeed?.flat ?? 0.65, source.stats.attackSpeed?.perLevel ?? 2],
      attackSpeedRatio: source.stats.attackSpeedRatio?.flat || source.stats.attackSpeed?.flat || 0.65,
      range: source.stats.attackRange?.flat ?? 125,
      moveSpeed: source.stats.movespeed?.flat ?? 340,
    },
    abilities,
  };
}

const KIT_CC = new Set(['stun', 'knockup', 'root', 'suppress', 'charm', 'fear', 'taunt', 'sleep', 'polymorph', 'silence', 'ground', 'pull', 'knockback']);
const KIT_FLAGS = { dash: 'dash', blink: 'blink', untargetable: 'untargetable', invulnerable: 'invulnerable', spellshield: 'spellShield', revive: 'revive', ccimmune: 'ccImmune', stealth: 'stealth' };

function applyKit(profile, kit) {
  if (typeof kit !== 'string') return profile;
  for (const ability of profile.abilities) {
    ability.cc = {};
    for (const flag of Object.values(KIT_FLAGS)) delete ability.flags[flag];
  }
  for (const part of kit.split(/\s+/).filter(Boolean)) {
    const [key, tokens = ''] = part.split(':');
    const ability = profile.abilities.find((candidate) => candidate.key === key);
    if (!ability) throw new Error(`champion-kits.json: ${profile.name} không có kỹ năng ${key}`);
    for (const token of tokens.split(',').filter(Boolean)) {
      const match = token.match(/^([a-z]+)([0-9.]*)$/);
      const [, name, seconds] = match ?? [];
      if (KIT_CC.has(name) && seconds) ability.cc[name] = Number(seconds);
      else if (name === 'aoe') ability.aoe = true;
      else if (KIT_FLAGS[name]) ability.flags[KIT_FLAGS[name]] = true;
      else throw new Error(`champion-kits.json: ${profile.name} có ký hiệu lạ "${token}"`);
    }
    // For crowd control the table also decides whether it hits one target or an area.
    if (Object.keys(ability.cc).length) ability.aoe = tokens.split(',').includes('aoe');
  }
  return profile;
}

function applyOverride(profile, override) {
  if (!override) return profile;
  const { abilities: abilityOverrides, ...rest } = override;
  Object.assign(profile, rest);
  for (const [key, patch] of Object.entries(abilityOverrides ?? {})) {
    const ability = profile.abilities.find((candidate) => candidate.key === key);
    if (!ability) continue;
    if (patch.cc) ability.cc = { ...ability.cc, ...patch.cc };
    if (patch.flags) ability.flags = { ...ability.flags, ...patch.flags };
    for (const field of ['reliable', 'aoe', 'slow', 'cooldown', 'damage']) if (field in patch) ability[field] = patch[field];
    // Alternative versions of one hit (empowered, max range, mounted…) must not be added together.
    if (patch.damageParts) ability.damage = patch.damageParts.map((index) => ability.damage[index]).filter(Boolean);
    if (patch.damageScale) {
      for (const part of ability.damage) {
        for (const [name, values] of Object.entries(part)) {
          if (Array.isArray(values)) part[name] = values.map((value) => Math.round(value * patch.damageScale * 1000) / 1000);
        }
      }
    }
  }
  return profile;
}

const champions = {};
const estimated = [];
const missingKits = [];
for (const champion of catalogue.champions) {
  const override = overrides.champions?.[champion.id];
  let profile;
  if (meraki[champion.id]) {
    profile = profileFromMeraki(champion, meraki[champion.id]);
  } else {
    const payload = await fetchJson(`${ddBase}/champion/${encodeURIComponent(champion.id)}.json`);
    profile = profileFromDataDragon(champion, payload.data[champion.id], override);
    estimated.push(champion.name);
  }
  if (!(champion.id in kits)) missingKits.push(champion.id);
  champions[champion.id] = applyOverride(applyKit(profile, kits[champion.id]), override);
}

const itemStatNames = {
  'Attack Damage': 'ad',
  'Ability Power': 'ap',
  Health: 'hp',
  Armor: 'armor',
  'Magic Resist': 'mr',
  'Attack Speed': 'attackSpeed',
  'Critical Strike Chance': 'crit',
  'Critical Strike Damage': 'critDamage',
  Lethality: 'lethality',
  'Armor Penetration': 'armorPen',
  'Ability Haste': 'haste',
  'Life Steal': 'lifesteal',
  Omnivamp: 'omnivamp',
  'Move Speed': 'moveSpeed',
  'Heal and Shield Power': 'healShieldPower',
  Tenacity: 'tenacity',
  Mana: 'mana',
  'Base Health Regen': 'hpRegen',
  'Base Mana Regen': 'manaRegen',
};
const itemEffectPatterns = {
  antiHeal: /Wounds/i,
  stasis: /Stasis/i,
  spellShield: /Spell Shield/i,
  revive: /revive|resurrect|Rebirth|Guardian Angel/i,
  lifeline: /shield/i,
  maxHealthDamage: /(?:target's|their|enemy's) max(?:imum)? Health|max Health damage/i,
  missingHealthDamage: /missing Health/i,
  armorShred: /Armor Reduction|reduce.*Armor/i,
  magicShred: /Magic Resist(?:ance)? reduction|reduce.*Magic Resist/i,
  onHit: /On-Hit/i,
  slowEffect: /\bSlow/i,
  burn: /\bburn/i,
  tankBonus: /bonus Health|Giant Slayer/i,
  aoe: /nearby enemies|surrounding|Cleave|in an area/i,
  apAmp: /increases? (?:your )?(?:total )?Ability Power by/i,
};

// Shop groups like the in-game store: boots, support, magic, physical, defence.
function itemCategory(item, stats, boots) {
  const tags = item.tags ?? [];
  if (boots) return 'boots';
  if (stats.healShieldPower || (tags.includes('Aura') && !stats.ad && !stats.ap && !stats.armor && !stats.mr)) return 'support';
  if (stats.ap) return 'ap';
  if (stats.ad || stats.crit || stats.attackSpeed || stats.lethality) return 'ad';
  return 'tank';
}

function parseItem(id, item) {
  const statsBlock = item.description.match(/<stats>(.*?)<\/stats>/)?.[1] ?? '';
  const stats = {};
  for (const line of statsBlock.split(/<br\s*\/?>/i)) {
    const match = line.replace(/<[^>]+>/g, ' ').trim().match(/^([\d.]+)(%?)\s+(.+)$/);
    if (!match) continue;
    const [, rawValue, percent, label] = match;
    const name = label.trim();
    if (name === 'Magic Penetration') {
      stats[percent ? 'magicPenPercent' : 'magicPen'] = Number(rawValue);
      continue;
    }
    if (name === 'Move Speed' && percent) {
      stats.moveSpeedPercent = Number(rawValue);
      continue;
    }
    const key = itemStatNames[name];
    if (key) stats[key] = (stats[key] ?? 0) + Number(rawValue);
  }
  const effectText = item.description
    .replace(/<stats>.*?<\/stats>/, '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const effects = Object.entries(itemEffectPatterns)
    .filter(([, pattern]) => pattern.test(effectText))
    .map(([name]) => name);
  const vi = ddItemsVi.data[id] ?? item;
  const passiveNames = [...vi.description.matchAll(/<(?:passive|active)>([^<]+)<\/(?:passive|active)>/g)].map((match) => match[1]);
  const boots = (item.tags ?? []).includes('Boots');
  return {
    id,
    name: vi.name.trim(),
    nameEn: item.name,
    tier: boots ? 'boots' : 'legendary',
    category: itemCategory(item, stats, boots),
    plain: String(vi.plaintext ?? '').trim(),
    cost: item.gold.total,
    boots,
    stats,
    effects,
    passives: passiveNames,
    text: effectText.slice(0, 220),
  };
}

const items = Object.entries(ddItems.data)
  .filter(([id, item]) => Number(id) < 10000
    && item.maps?.['11']
    && item.gold?.purchasable
    && item.inStore !== false
    && !item.requiredChampion
    && !item.requiredAlly
    && !(item.tags ?? []).includes('Consumable')
    && !(item.tags ?? []).includes('Trinket')
    && (((item.tags ?? []).includes('Boots') && item.gold.total >= 900)
      || (!(item.into ?? []).length && item.gold.total >= 2000)))
  .map(([id, item]) => parseItem(id, item))
  .filter((item) => Object.keys(item.stats).length)
  .sort((first, second) => Number(second.boots) - Number(first.boots) || first.name.localeCompare(second.name));

if (Object.keys(champions).length !== catalogue.champions.length) throw new Error('Combat data is missing champions.');
if (items.filter((item) => !item.boots).length < 60 || items.filter((item) => item.boots).length < 5) {
  throw new Error('Data Dragon item list looks incomplete.');
}

await writeFile(outputUrl, `${JSON.stringify({ version, champions, items })}\n`, 'utf8');
console.log(`Saved combat data for ${Object.keys(champions).length} champions and ${items.length} items to ${fileURLToPath(outputUrl)}.`);
if (estimated.length) console.log(`Estimated kits (not in Meraki yet): ${estimated.join(', ')}`);
if (missingKits.length) console.log(`Chưa có trong data/champion-kits.json (đang dùng dữ liệu tự động, hãy bổ sung): ${missingKits.join(', ')}`);

// Cosmetics: skins (per champion), ward skins and rune trees, all with Vietnamese names.
const skins = {};
const spells = {};
for (const champion of catalogue.champions) {
  const payload = await fetchJson(`${ddBaseVi}/champion/${encodeURIComponent(champion.id)}.json`);
  const kit = payload.data[champion.id];
  spells[champion.id] = { P: kit.passive.name.trim(), ...Object.fromEntries(kit.spells.map((spell, index) => ['QWER'[index], spell.name.trim()])) };
  skins[champion.id] = payload.data[champion.id].skins
    .filter((skin) => !skin.parentSkin)
    .map((skin) => ({ num: skin.num, name: skin.num === 0 ? 'Mặc định' : skin.name.trim() }));
}
const wards = wardSkins
  .filter((ward) => ward.name?.trim() && !/^\s*$/.test(ward.name))
  .map((ward) => ({ id: ward.id, name: ward.name.trim() }))
  .sort((first, second) => first.id - second.id);
const runes = ddRunesVi.map((tree) => ({
  id: tree.id,
  key: tree.key,
  name: tree.name,
  keystones: tree.slots[0].runes.map((rune) => ({ id: rune.id, key: rune.key, name: rune.name })),
  slots: tree.slots.slice(1).map((slot) => slot.runes.map((rune) => ({ id: rune.id, key: rune.key, name: rune.name }))),
}));
await writeFile(cosmeticsUrl, `${JSON.stringify({ version, skins, spells, wards, runes })}\n`, 'utf8');
console.log(`Saved ${Object.values(skins).flat().length} skins, ${wards.length} ward skins and ${runes.length} rune trees to ${fileURLToPath(cosmeticsUrl)}.`);
