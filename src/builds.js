// Hand-curated core builds (purchase order) per champion, based on how each champion is actually
// built in League. recommendBuild() starts from these and lets the stat-weight algorithm fill any
// remaining slot (and react to the enemy team), so every champion still ends with six items.
const ITEM = {
  // boots
  zerk: 3006, lucid: 3171, ion: 3158, sorc: 3175, merc: 3111, plate: 3047,
  // AD / marksman
  IE: 3031, PD: 3046, RFC: 3094, RUN: 3085, NAV: 6675, SR: 3095, MR: 3033, LDR: 3036, BT: 3072,
  BORK: 3153, YT: 3032, TERM: 3302, COLL: 6676, ISB: 6673, ER: 3508, YOU: 3142, SERP: 6695,
  UMB: 3179, VOLT: 6699, HUB: 6697, AXI: 6696, PROF: 6698, ECL: 6692, EON: 3814, BC: 3071,
  SHO: 3161, TIT: 3748, RAV: 3074, TRI: 3078, DD: 6333, STER: 3053, MAW: 3156, GA: 3026,
  SS: 6610, MANA: 3004, HULL: 3181, STRIDE: 6631, KRAK: 6672, WIT: 3091, GUIN: 3124, NASH: 3115,
  // AP
  RAB: 3089, VOID: 3135, SHAD: 4645, COSM: 4629, STORM: 4646, ZHO: 3157, LIAN: 6653, LUD: 6655,
  BELT: 3152, RYL: 3116, RIFT: 4633, ARCH: 3003, ROA: 6657, LICH: 3100, BANS: 3102,
  // support / enchanter
  DAWN: 6621, MOON: 6617, SFW: 6616, CENS: 3504, REDEM: 3107, MIK: 3222, SHUR: 2065, MAND: 4005,
  KNIGHT: 3109,
  // tank
  SPIRIT: 3065, SUN: 3068, HOLLOW: 6664, JAK: 6665, RAND: 3143, THORN: 3075, FH: 3110, WARM: 3083,
  HEART: 3084, FON: 4401, SOLARI: 3190, ABYSS: 8020, ZEKE: 3050, ICE: 6662,
};

const AP_MAGE = ['sorc', 'LUD', 'SHAD', 'RAB', 'ZHO'];
const LETHALITY = ['lucid', 'UMB', 'HUB', 'EON', 'SERP'];
const ADC = ['zerk', 'KRAK', 'IE', 'LDR', 'BT'];
const ENCHANTER = ['ion', 'DAWN', 'CENS', 'MIK', 'SHUR'];
const FIGHTER = ['plate', 'TRI', 'STER', 'DD', 'BC'];
const TANK_AP = ['lucid', 'SUN', 'LIAN', 'SPIRIT', 'JAK'];
const TANK_ENGAGE = ['ion', 'SOLARI', 'ZEKE', 'SUN', 'RAND'];

const BUILDS = {
  Aatrox: ['lucid', 'ECL', 'STER', 'DD'], Ahri: AP_MAGE, Akali: ['sorc', 'BELT', 'SHAD', 'ZHO', 'RAB'],
  Akshan: ['zerk', 'COLL', 'IE', 'LDR', 'BT'], Alistar: ['ion', 'SOLARI', 'ZEKE', 'RAND'],
  Ambessa: ['lucid', 'ECL', 'SS', 'STER', 'DD'], Amumu: ['lucid', 'LIAN', 'SUN', 'SPIRIT', 'JAK'],
  Anivia: ['sorc', 'ROA', 'LIAN', 'ZHO', 'RAB'], Annie: AP_MAGE, Aphelios: ['zerk', 'COLL', 'IE', 'LDR', 'BT'],
  Ashe: ['zerk', 'RFC', 'IE', 'PD', 'LDR'], AurelionSol: ['sorc', 'LUD', 'SHAD', 'RAB', 'VOID'],
  Aurora: ['sorc', 'SHAD', 'ZHO', 'RAB', 'VOID'], Azir: ['sorc', 'NASH', 'LIAN', 'RAB', 'ZHO'],
  Bard: ['ion', 'DAWN', 'MAND', 'SHUR'], Belveth: ['zerk', 'KRAK', 'BORK', 'TERM', 'GA'],
  Blitzcrank: ['ion', 'SOLARI', 'SUN', 'FH'], Brand: ['sorc', 'LIAN', 'RAB', 'ZHO', 'VOID'],
  Braum: ['ion', 'SOLARI', 'ZEKE', 'RAND', 'REDEM'], Briar: ['lucid', 'RAV', 'BC', 'DD', 'STER'],
  Caitlyn: ['zerk', 'RFC', 'IE', 'LDR', 'BT'], Camille: ['lucid', 'TRI', 'STER', 'DD'],
  Cassiopeia: ['sorc', 'ROA', 'LIAN', 'ZHO', 'RAB'], Chogath: ['lucid', 'LIAN', 'SUN', 'SPIRIT', 'JAK'],
  Corki: ['zerk', 'TRI', 'IE', 'LDR'], Darius: ['plate', 'STRIDE', 'BC', 'STER', 'DD'],
  Diana: ['sorc', 'LICH', 'RIFT', 'ZHO', 'RAB'], Draven: ['zerk', 'COLL', 'IE', 'LDR', 'BT'],
  DrMundo: ['lucid', 'SUN', 'WARM', 'SPIRIT', 'FON'], Ekko: ['sorc', 'BELT', 'LICH', 'ZHO', 'RAB'],
  Elise: ['sorc', 'LIAN', 'RIFT', 'ZHO', 'RAB'], Evelynn: ['sorc', 'BELT', 'SHAD', 'ZHO', 'RAB'],
  Ezreal: ['lucid', 'MANA', 'TRI', 'ER', 'SS'], Fiddlesticks: ['sorc', 'LIAN', 'RIFT', 'ZHO', 'RAB'],
  Fiora: ['lucid', 'TRI', 'RAV', 'DD', 'MAW'], Fizz: ['sorc', 'BELT', 'LICH', 'ZHO', 'RAB'],
  Galio: ['merc', 'ABYSS', 'ZHO', 'HOLLOW', 'SPIRIT'], Gangplank: ['lucid', 'TRI', 'IE', 'STER'],
  Garen: FIGHTER, Gnar: ['lucid', 'SUN', 'FH', 'JAK'], Gragas: ['lucid', 'LIAN', 'SUN', 'SPIRIT'],
  Graves: ['zerk', 'YOU', 'COLL', 'IE', 'LDR'], Gwen: ['sorc', 'NASH', 'RIFT', 'RAB', 'ZHO'],
  Hecarim: ['lucid', 'TRI', 'STER', 'DD'], Heimerdinger: ['sorc', 'LUD', 'RAB', 'ZHO'],
  Hwei: ['sorc', 'LUD', 'SHAD', 'RAB'], Illaoi: ['lucid', 'RAV', 'STER', 'DD', 'BC'],
  Irelia: ['lucid', 'TRI', 'WIT', 'STER', 'DD'], Ivern: ['ion', 'DAWN', 'SFW', 'CENS', 'MAND'],
  Janna: ENCHANTER, JarvanIV: ['lucid', 'SS', 'BC', 'DD', 'STER'], Jax: ['plate', 'TRI', 'RAV', 'DD', 'STER'],
  Jayce: ['lucid', 'MANA', 'ECL', 'SERP'], Jhin: ['zerk', 'COLL', 'IE', 'RFC', 'LDR'],
  Jinx: ['zerk', 'KRAK', 'IE', 'RFC', 'LDR'], Kaisa: ['zerk', 'KRAK', 'NASH', 'RAB', 'SHAD'],
  Kalista: ['zerk', 'RUN', 'IE', 'LDR', 'BT'], Karma: AP_MAGE,
  Karthus: ['sorc', 'LIAN', 'SHAD', 'ZHO', 'RAB'], Kassadin: ['sorc', 'ARCH', 'LICH', 'ZHO', 'RAB'],
  Katarina: ['sorc', 'STORM', 'SHAD', 'ZHO', 'RAB'], Kayle: ['zerk', 'GUIN', 'NASH', 'RAB', 'VOID'],
  Kayn: ['lucid', 'ECL', 'EON', 'BC'], Kennen: ['sorc', 'LIAN', 'ZHO', 'RAB'], Khazix: LETHALITY,
  Kindred: ['zerk', 'KRAK', 'RUN', 'IE', 'LDR'], Kled: FIGHTER, KogMaw: ['zerk', 'KRAK', 'GUIN', 'BORK'],
  KSante: ['lucid', 'SUN', 'FH', 'JAK'], Leblanc: AP_MAGE, LeeSin: ['lucid', 'ECL', 'BC', 'STER'],
  Leona: TANK_ENGAGE, Lillia: ['sorc', 'LIAN', 'RIFT', 'RAB', 'ZHO'], Lissandra: ['sorc', 'LIAN', 'RYL', 'ZHO', 'RAB'],
  Locke: LETHALITY, Lucian: ['lucid', 'KRAK', 'ER', 'IE', 'LDR'], Lulu: ENCHANTER, Lux: AP_MAGE,
  Malphite: ['plate', 'SUN', 'THORN', 'FH', 'RAND'], Malzahar: ['sorc', 'LIAN', 'SHAD', 'ZHO', 'RAB'],
  Maokai: ['lucid', 'LIAN', 'SUN', 'SPIRIT', 'ZHO'], MasterYi: ['zerk', 'KRAK', 'GUIN', 'BORK', 'BT'],
  Mel: AP_MAGE, Milio: ENCHANTER, MissFortune: ['zerk', 'COLL', 'IE', 'LDR', 'BT'],
  MonkeyKing: ['lucid', 'TRI', 'SS', 'STER', 'DD'], Mordekaiser: ['sorc', 'LIAN', 'RIFT', 'ZHO', 'RAB'],
  Morgana: ['ion', 'LIAN', 'ZHO', 'BANS'], Naafiri: LETHALITY, Nami: ENCHANTER,
  Nasus: ['lucid', 'TRI', 'STER', 'SPIRIT', 'WARM'], Nautilus: ['ion', 'SOLARI', 'ZEKE', 'SUN', 'FH'],
  Neeko: AP_MAGE, Nidalee: AP_MAGE, Nilah: ['zerk', 'KRAK', 'IE', 'BT'], Nocturne: ['lucid', 'ECL', 'BC', 'MAW'],
  Nunu: TANK_AP, Olaf: ['plate', 'BC', 'STER', 'DD', 'STRIDE'], Orianna: AP_MAGE,
  Ornn: ['plate', 'SUN', 'FH', 'RAND', 'JAK'], Pantheon: ['lucid', 'ECL', 'SS', 'BC'],
  Poppy: ['plate', 'SUN', 'ICE', 'THORN'], Pyke: LETHALITY, Qiyana: LETHALITY,
  Quinn: ['zerk', 'YOU', 'COLL', 'IE', 'LDR'], Rakan: ['ion', 'SHUR', 'MIK', 'CENS'],
  Rammus: ['plate', 'SUN', 'THORN', 'RAND', 'FH'], RekSai: ['lucid', 'ECL', 'BC', 'SS', 'STER'],
  Rell: TANK_ENGAGE, Renata: ['ion', 'SHUR', 'MIK', 'MOON'], Renekton: ['plate', 'TRI', 'STER', 'BC', 'DD'],
  Rengar: LETHALITY, Riven: ['lucid', 'ECL', 'BC', 'EON'], Rumble: ['sorc', 'LIAN', 'LICH', 'ZHO', 'RAB'],
  Ryze: ['lucid', 'ARCH', 'ROA', 'ZHO', 'RAB'], Samira: ['zerk', 'COLL', 'ISB', 'IE', 'LDR'],
  Sejuani: ['plate', 'SUN', 'FH', 'JAK'], Senna: ['zerk', 'COLL', 'IE', 'LDR', 'BT'],
  Seraphine: AP_MAGE, Sett: FIGHTER, Shaco: LETHALITY, Shen: ['lucid', 'SUN', 'FH', 'JAK'],
  Shyvana: ['plate', 'TRI', 'STER', 'SUN'], Singed: TANK_AP, Sion: ['plate', 'HEART', 'SUN', 'THORN', 'FH'],
  Sivir: ['zerk', 'NAV', 'IE', 'LDR', 'BT'], Skarner: ['plate', 'TRI', 'SUN', 'STER'],
  Smolder: ['zerk', 'KRAK', 'IE', 'LDR'], Sona: ENCHANTER, Soraka: ['ion', 'DAWN', 'SFW', 'CENS', 'REDEM'],
  Swain: ['sorc', 'LIAN', 'RYL', 'ZHO', 'RAB'], Sylas: ['sorc', 'RIFT', 'LIAN', 'ZHO', 'RAB'],
  Syndra: AP_MAGE, TahmKench: ['ion', 'SOLARI', 'WARM', 'SUN'], Taliyah: ['sorc', 'LIAN', 'SHAD', 'RAB', 'ZHO'],
  Talon: LETHALITY, Taric: ['ion', 'SOLARI', 'ZEKE', 'REDEM'], Teemo: ['sorc', 'NASH', 'LIAN', 'RAB', 'ZHO'],
  Thresh: ['ion', 'SOLARI', 'ZEKE', 'KNIGHT', 'RAND'], Tristana: ['zerk', 'KRAK', 'IE', 'LDR'],
  Trundle: FIGHTER, Tryndamere: ['zerk', 'IE', 'PD', 'BT', 'LDR'], TwistedFate: AP_MAGE,
  Twitch: ['zerk', 'KRAK', 'RUN', 'IE'], Udyr: ['plate', 'SUN', 'TRI', 'STER'],
  Urgot: ['plate', 'STRIDE', 'BC', 'STER', 'DD'], Varus: ['zerk', 'KRAK', 'IE', 'LDR'],
  Vayne: ['zerk', 'KRAK', 'RUN', 'IE', 'LDR'], Veigar: AP_MAGE, Velkoz: AP_MAGE, Vex: AP_MAGE,
  Vi: ['lucid', 'ECL', 'BC', 'STER', 'DD'], Viego: ['zerk', 'KRAK', 'BORK', 'ECL'],
  Viktor: AP_MAGE, Vladimir: ['sorc', 'RIFT', 'COSM', 'ZHO', 'RAB'], Volibear: ['plate', 'SUN', 'TRI', 'STER'],
  Warwick: ['lucid', 'TRI', 'STER', 'DD'], Xayah: ['zerk', 'RUN', 'IE', 'LDR'], Xerath: AP_MAGE,
  XinZhao: ['lucid', 'TRI', 'SS', 'STER'], Yasuo: ['zerk', 'ISB', 'IE', 'PD', 'BT'],
  Yone: ['zerk', 'ISB', 'IE', 'SR', 'LDR'], Yorick: ['plate', 'HULL', 'STER', 'TRI', 'DD'],
  Yunara: ADC, Yuumi: ['ion', 'DAWN', 'MOON', 'CENS', 'SHUR'], Zaahen: FIGHTER,
  Zac: ['lucid', 'SUN', 'SPIRIT', 'WARM', 'JAK'], Zed: LETHALITY,
  Zeri: ['zerk', 'KRAK', 'IE', 'RUN', 'LDR'], Ziggs: AP_MAGE, Zilean: ['ion', 'DAWN', 'CENS', 'ZHO'],
  Zoe: AP_MAGE, Zyra: ['sorc', 'LIAN', 'SHAD', 'ZHO', 'RAB'],
};

export const CURATED_BUILDS = Object.fromEntries(
  Object.entries(BUILDS).map(([championId, aliases]) => [championId, aliases.map((alias) => {
    if (!(alias in ITEM)) throw new Error(`Build alias không tồn tại: ${alias} (${championId})`);
    return String(ITEM[alias]);
  })]),
);
