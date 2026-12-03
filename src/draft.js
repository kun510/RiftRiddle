// Tournament draft (Worlds format) with Hard Fearless across a best-of-five series.
export const LANES = ['top', 'jungle', 'mid', 'bottom', 'support'];
export const LANE_LABELS = { top: 'Top', jungle: 'Rừng', mid: 'Mid', bottom: 'AD', support: 'Hỗ trợ' };
export const SERIES_WINS_NEEDED = 3;

// Ban phase 1 (3 each), pick phase 1 (B1 R1 R2 B2 B3 R3), ban phase 2 (2 each, red first),
// pick phase 2 (R4 B4 B5 R5).
export const DRAFT_SEQUENCE = [
  ['ban', 'blue'], ['ban', 'red'], ['ban', 'blue'], ['ban', 'red'], ['ban', 'blue'], ['ban', 'red'],
  ['pick', 'blue'], ['pick', 'red'], ['pick', 'red'], ['pick', 'blue'], ['pick', 'blue'], ['pick', 'red'],
  ['ban', 'red'], ['ban', 'blue'], ['ban', 'red'], ['ban', 'blue'],
  ['pick', 'red'], ['pick', 'blue'], ['pick', 'blue'], ['pick', 'red'],
];

const positionToLane = { Top: 'top', Jungle: 'jungle', Mid: 'mid', Middle: 'mid', Bottom: 'bottom', Support: 'support' };

export function createDraft() {
  return { step: 0, bans: { blue: [], red: [] }, picks: { blue: [], red: [] } };
}

export function currentStep(draft) {
  const step = DRAFT_SEQUENCE[draft.step];
  return step ? { action: step[0], side: step[1], index: draft.step } : null;
}

export function fearlessLocked(previousGames) {
  return new Set(previousGames.flatMap((game) => [...game.picks.blue, ...game.picks.red]));
}

export function unavailableChampions(draft, previousGames) {
  return new Set([
    ...fearlessLocked(previousGames),
    ...draft.bans.blue, ...draft.bans.red,
    ...draft.picks.blue, ...draft.picks.red,
  ]);
}

export function applyDraftAction(draft, side, championId, previousGames) {
  const step = currentStep(draft);
  if (!step) throw new Error('Lượt cấm/chọn đã kết thúc.');
  if (step.side !== side) throw new Error('Chưa đến lượt của bạn.');
  if (unavailableChampions(draft, previousGames).has(championId)) {
    throw new Error(fearlessLocked(previousGames).has(championId)
      ? 'Tướng này đã được chọn ở game trước (Fearless) nên bị khoá.'
      : 'Tướng này đã bị cấm hoặc đã được chọn.');
  }
  draft[step.action === 'ban' ? 'bans' : 'picks'][side].push(championId);
  draft.step += 1;
  return step;
}

export function isDraftComplete(draft) {
  return draft.step >= DRAFT_SEQUENCE.length;
}

export function laneFit(positions, lane) {
  const lanes = (positions ?? []).map((position) => positionToLane[position]).filter(Boolean);
  if (lanes[0] === lane) return 2;
  return lanes.includes(lane) ? 1 : 0;
}

function permutations(values) {
  if (values.length <= 1) return [values];
  return values.flatMap((value, index) => permutations([...values.slice(0, index), ...values.slice(index + 1)])
    .map((rest) => [value, ...rest]));
}

// Best lane assignment for five champions: maximise main-role matches, then any listed role.
export function defaultLanes(championIds, positionsOf) {
  let best = null;
  for (const order of permutations(championIds)) {
    const score = order.reduce((sum, championId, index) => sum + laneFit(positionsOf(championId), LANES[index]), 0);
    if (!best || score > best.score) best = { score, order };
  }
  return Object.fromEntries(LANES.map((lane, index) => [lane, best.order[index]]));
}

export function validateLanes(lanes, championIds) {
  if (!lanes || typeof lanes !== 'object') return false;
  const assigned = LANES.map((lane) => lanes[lane]);
  return new Set(assigned).size === LANES.length
    && assigned.every((championId) => championIds.includes(championId));
}
