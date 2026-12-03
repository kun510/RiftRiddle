// Builds data/champion-balance.json: a power factor per champion so that every champion, meta or
// not, wins roughly half of its games. It plays thousands of random drafts with recommended builds,
// measures each champion's win rate and nudges its factor towards 50%, a few rounds in a row.
// Usage: npm run balance [-- --games 3000 --rounds 6]
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createBattleData, recommendBuild, simulateGame } from '../src/battle.js';
import { defaultLanes } from '../src/draft.js';

const argument = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? Number(process.argv[index + 1]) : fallback;
};
const gamesPerRound = argument('games', 3000);
const rounds = argument('rounds', 6);
const read = async (path) => JSON.parse(await readFile(new URL(`../data/${path}`, import.meta.url), 'utf8'));
const [combat, catalogue, cosmetics] = await Promise.all([read('combat.json'), read('champions.json'), read('cosmetics.json')]);
const outputUrl = new URL('../data/champion-balance.json', import.meta.url);
const positions = new Map(catalogue.champions.map((champion) => [champion.id, champion.metadata?.positions ?? []]));
const ids = catalogue.champions.map((champion) => champion.id);

let state = 12345;
const random = () => {
  state = (state * 16807) % 2147483647;
  return state / 2147483647;
};
const shuffle = (list) => {
  const copy = [...list];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1));
    [copy[index], copy[swap]] = [copy[swap], copy[index]];
  }
  return copy;
};

const balance = Object.fromEntries(ids.map((id) => [id, 1]));
for (let round = 1; round <= rounds; round += 1) {
  const data = createBattleData(combat, { cosmetics, balance });
  const record = Object.fromEntries(ids.map((id) => [id, { wins: 0, games: 0 }]));
  for (let game = 0; game < gamesPerRound; game += 1) {
    const picks = shuffle(ids).slice(0, 10);
    const blueIds = picks.slice(0, 5);
    const redIds = picks.slice(5);
    const team = (mine, theirs, name) => ({
      name,
      lanes: defaultLanes(mine, (id) => positions.get(id)),
      items: Object.fromEntries(mine.map((id) => [id, recommendBuild(data, id, theirs)])),
    });
    const result = simulateGame(data, { blue: team(blueIds, redIds, 'Xanh'), red: team(redIds, blueIds, 'Đỏ'), seed: game });
    for (const id of blueIds) { record[id].games += 1; if (result.winner === 'blue') record[id].wins += 1; }
    for (const id of redIds) { record[id].games += 1; if (result.winner === 'red') record[id].wins += 1; }
  }
  let spread = 0;
  const rates = [];
  for (const id of ids) {
    const { wins, games } = record[id];
    if (!games) continue;
    const rate = wins / games;
    rates.push(rate);
    // Shrink small samples towards 50% before adjusting.
    const confident = (wins + 10) / (games + 20);
    balance[id] = Math.min(1.35, Math.max(0.72, balance[id] * (1 + 0.6 * (0.5 - confident))));
    spread += (rate - 0.5) ** 2;
  }
  rates.sort((first, second) => first - second);
  const percentile = (share) => (rates[Math.floor(rates.length * share)] * 100).toFixed(1);
  console.log(`Vòng ${round}/${rounds}: tỉ lệ thắng 10%=${percentile(0.1)}% · trung vị=${percentile(0.5)}% · 90%=${percentile(0.9)}% · độ lệch=${Math.sqrt(spread / rates.length).toFixed(3)}`);
}

const rounded = Object.fromEntries(Object.entries(balance).map(([id, value]) => [id, Math.round(value * 1000) / 1000]));
await writeFile(outputUrl, `${JSON.stringify(rounded, null, 2)}\n`, 'utf8');
const sorted = Object.entries(rounded).sort((first, second) => first[1] - second[1]);
console.log(`Đã lưu ${fileURLToPath(outputUrl)}.`);
console.log(`Giảm sức mạnh nhiều nhất: ${sorted.slice(0, 8).map(([id, value]) => `${id} ×${value}`).join(', ')}`);
console.log(`Tăng sức mạnh nhiều nhất: ${sorted.slice(-8).reverse().map(([id, value]) => `${id} ×${value}`).join(', ')}`);
