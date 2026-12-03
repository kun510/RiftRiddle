import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  GROUPS, createBattleData, recommendBuild, validateBuild, championState, duel, simulateGame, abilityRanks,
} from '../src/battle.js';
import {
  DRAFT_SEQUENCE, createDraft, applyDraftAction, currentStep, isDraftComplete, defaultLanes, validateLanes, fearlessLocked,
} from '../src/draft.js';

const combat = JSON.parse(readFileSync(new URL('../data/combat.json', import.meta.url), 'utf8'));
const catalogue = JSON.parse(readFileSync(new URL('../data/champions.json', import.meta.url), 'utf8'));
const data = createBattleData(combat);

function team(name, ids, enemies) {
  return {
    name,
    lanes: { top: ids[0], jungle: ids[1], mid: ids[2], bottom: ids[3], support: ids[4] },
    items: Object.fromEntries(ids.map((id) => [id, recommendBuild(data, id, enemies)])),
  };
}

test('combat data covers every champion in the catalogue', () => {
  for (const champion of catalogue.champions) {
    assert.ok(combat.champions[champion.id], `${champion.id} needs a combat profile`);
    assert.ok(combat.champions[champion.id].abilities.length >= 4, `${champion.id} needs abilities`);
  }
});

test('analysis weights add up to 100%', () => {
  assert.equal(GROUPS.reduce((sum, group) => sum + group.weight, 0), 100);
});

test('follows the Worlds tournament draft order', () => {
  assert.equal(DRAFT_SEQUENCE.length, 20);
  assert.deepEqual(DRAFT_SEQUENCE.slice(6, 12).map(([, side]) => side), ['blue', 'red', 'red', 'blue', 'blue', 'red']);
  assert.deepEqual(DRAFT_SEQUENCE.slice(12, 16).map(([action, side]) => `${action}:${side}`), ['ban:red', 'ban:blue', 'ban:red', 'ban:blue']);
  assert.deepEqual(DRAFT_SEQUENCE.slice(16).map(([, side]) => side), ['red', 'blue', 'blue', 'red']);
  assert.equal(DRAFT_SEQUENCE.filter(([action]) => action === 'ban').length, 10);
});

test('hard fearless locks champions picked by either side in earlier games', () => {
  const ids = catalogue.champions.map((champion) => champion.id);
  const draft = createDraft();
  let cursor = 0;
  while (!isDraftComplete(draft)) {
    const step = currentStep(draft);
    applyDraftAction(draft, step.side, ids[cursor], []);
    cursor += 1;
  }
  const previous = [{ picks: draft.picks }];
  const locked = fearlessLocked(previous);
  assert.equal(locked.size, 10);
  const next = createDraft();
  assert.throws(() => applyDraftAction(next, 'blue', draft.picks.red[0], previous), /Fearless/);
  assert.doesNotThrow(() => applyDraftAction(next, 'blue', draft.bans.red[0], previous));
  assert.throws(() => applyDraftAction(next, 'blue', ids[150], previous), /lượt/);
});

test('assigns lanes from champion positions and validates manual assignments', () => {
  const ids = ['Thresh', 'Jinx', 'Garen', 'Ahri', 'LeeSin'];
  const positions = (id) => catalogue.champions.find((champion) => champion.id === id).metadata.positions;
  const lanes = defaultLanes(ids, positions);
  assert.deepEqual(lanes, { top: 'Garen', jungle: 'LeeSin', mid: 'Ahri', bottom: 'Jinx', support: 'Thresh' });
  assert.ok(validateLanes({ ...lanes, top: 'Thresh', support: 'Garen' }, ids));
  assert.ok(!validateLanes({ ...lanes, top: 'Jinx' }, ids));
});

test('recommended builds have six unique items and one pair of boots, keeping chosen slots', () => {
  const build = recommendBuild(data, 'Jinx', ['Soraka', 'Darius']);
  assert.equal(validateBuild(data, build), null);
  assert.equal(build.filter((id) => data.itemsById.get(id).boots).length, 1);
  const chosen = data.items.find((item) => item.nameEn === "Rabadon's Deathcap").id;
  const kept = recommendBuild(data, 'Jinx', [], [chosen, null, null, null, null, null]);
  assert.equal(kept[0], chosen);
  assert.equal(validateBuild(data, kept), null);
  assert.match(validateBuild(data, [chosen, chosen, null, null, null, null]), /trùng/);
});

test('skill ranks follow level with ultimate at 6, 11 and 16', () => {
  const profile = combat.champions.Ahri;
  assert.equal(abilityRanks(profile, 5).R, 0);
  assert.equal(abilityRanks(profile, 6).R, 1);
  assert.equal(abilityRanks(profile, 18).R, 3);
  const ranks = abilityRanks(profile, 18);
  assert.equal(ranks.Q + ranks.W + ranks.E + ranks.R, 18);
});

test('items and levels make a champion stronger', () => {
  const unit = { championId: 'Jinx', lane: 'bottom', items: recommendBuild(data, 'Jinx') };
  const target = championState(data, { championId: 'Garen', lane: 'top', items: [] }, 9, 500);
  const early = championState(data, unit, 6, 500);
  const late = championState(data, unit, 18, 18000);
  assert.ok(late.hp > early.hp && late.ad > early.ad);
  assert.ok(duel(late, target).score > duel(early, target).score);
});

test('a game is deterministic, explains its events and always has a winner', () => {
  const blueIds = ['Malphite', 'LeeSin', 'Ahri', 'Jinx', 'Thresh'];
  const redIds = ['Yasuo', 'Amumu', 'Zed', 'Ezreal', 'Lulu'];
  const setup = { blue: team('Xanh', blueIds, redIds), red: team('Đỏ', redIds, blueIds) };
  const first = simulateGame(data, setup);
  const second = simulateGame(data, setup);
  assert.deepEqual(first, second);
  assert.ok(['blue', 'red'].includes(first.winner));
  assert.equal(first.events.at(-1).kind, 'end');
  const explained = first.events.filter((event) => event.winner && event.kind !== 'end');
  assert.ok(explained.length > 0 && explained.every((event) => event.reasons.length > 0));
  const laneEvent = first.events.find((event) => event.kind === 'lane' && event.groups.length);
  assert.equal(laneEvent.groups.length, GROUPS.length);
});

test('off-lane picks are allowed but penalised', () => {
  const enemies = ['Darius', 'LeeSin', 'Ahri', 'Jinx', 'Thresh'];
  const normal = simulateGame(data, { blue: team('A', ['Garen', 'Vi', 'Syndra', 'Caitlyn', 'Nami'], enemies), red: team('B', enemies, []) });
  const offLane = simulateGame(data, { blue: team('A', ['Nami', 'Vi', 'Syndra', 'Caitlyn', 'Garen'], enemies), red: team('B', enemies, []) });
  const topScore = (game) => game.events.find((event) => event.title.includes('cấp 3 · Top')).groups.find((group) => group.key === 'identity').score;
  assert.ok(topScore(offLane) < topScore(normal));
});

test('game length follows the flow of the game and events are in time order', () => {
  const blueIds = ['Malphite', 'LeeSin', 'Ahri', 'Jinx', 'Thresh'];
  const redIds = ['Yasuo', 'Amumu', 'Zed', 'Ezreal', 'Lulu'];
  const game = simulateGame(data, { blue: team('Xanh', blueIds, redIds), red: team('Đỏ', redIds, blueIds) });
  const minutes = game.events.map((event) => event.minute);
  assert.deepEqual(minutes, [...minutes].sort((first, second) => first - second));
  assert.equal(minutes[0], 0);
  assert.ok(game.minutes >= 25 && game.minutes <= 56, `game lasted ${game.minutes} minutes`);
  assert.ok(game.events.length >= 25, 'a game needs enough events to fill several real minutes');
  assert.ok(game.events.at(-2).towers[game.winner] >= 11);
});

test('every champion has a hand-checked crowd control and mobility entry', () => {
  const kits = JSON.parse(readFileSync(new URL('../data/champion-kits.json', import.meta.url), 'utf8'));
  for (const champion of catalogue.champions) {
    assert.equal(typeof kits[champion.id], 'string', `${champion.id} is missing from data/champion-kits.json`);
  }
  // Spot checks against the real kits.
  const ability = (id, key) => combat.champions[id].abilities.find((entry) => entry.key === key);
  assert.deepEqual(ability('Ahri', 'E').cc, { charm: 1.8 });
  assert.deepEqual(ability('Kaisa', 'P').cc, {});
  assert.equal(ability('Malphite', 'R').aoe, true);
  assert.ok(!ability('Garen', 'Q').flags.dash);
  assert.ok(ability('Tryndamere', 'R').flags.invulnerable);
});

test('objectives play out in different ways and levels follow experience', () => {
  const pools = [
    ['Malphite', 'LeeSin', 'Ahri', 'Jinx', 'Thresh'], ['Yasuo', 'Amumu', 'Zed', 'Ezreal', 'Lulu'],
    ['Darius', 'Vi', 'Syndra', 'Caitlyn', 'Nami'], ['Ornn', 'Sejuani', 'Orianna', 'Kaisa', 'Rakan'],
  ];
  const ways = new Set();
  let levelGaps = 0;
  for (let game = 0; game < 24; game += 1) {
    const blueIds = pools[game % 4];
    const redIds = pools[(game + 1) % 4];
    const result = simulateGame(data, { blue: team('Xanh', blueIds, redIds), red: team('Đỏ', redIds, blueIds), seed: `objectives-${game}` });
    for (const event of result.events) {
      if (/^Ăn lẻ/.test(event.title)) ways.add('solo');
      if (/^(Tranh|Giao tranh tổng ở)/.test(event.title)) ways.add('contested');
      if (/^(Đổi mục tiêu|Ăn cả)/.test(event.title)) ways.add('two at once');
    }
    const players = result.events.filter((event) => event.minute <= 15).at(-1).hud.players;
    levelGaps += players.blue.filter((player, index) => player.level !== players.red[index].level).length;
    // Dragons stop after a Soul; a team never has more than four.
    for (const side of ['blue', 'red']) assert.ok(result.events.at(-1).hud.dragons[side].length <= 4);
  }
  assert.deepEqual([...ways].sort(), ['contested', 'solo', 'two at once']);
  assert.ok(levelGaps > 24, 'lanes should not all share the same level at 15:00');
});
