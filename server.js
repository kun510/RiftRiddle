import express from 'express';
import { createServer } from 'node:http';
import { randomInt, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import { buildClues } from './src/game.js';
import {
  createBattleData, recommendBuild, recommendRunes, runePage, simulateAram, simulateGame, validateBuild, validateRunes,
} from './src/battle.js';
import {
  actionDelay, botName, chooseAramReroll, chooseDraft, chooseGuess, chooseLoadout, chooseTftAction, chooseTftInit,
  isBotLevel, thinkDelay,
} from './src/bot.js';
import {
  act as tftAct, beginRound as tftBeginRoundState, aliveIds, buildSet, createTft, finishCombat as tftFinishCombat, forfeit as tftForfeit, initPicker, MAX_LOBBY, opponentOf,
  pickInit, publicPlayer as tftPublicPlayer, roundInfo as tftRoundInfo, startCombat as tftStartCombat, startInit,
} from './src/tft.js';
import {
  LANES, SERIES_WINS_NEEDED, applyDraftAction, createDraft, currentStep, defaultLanes, fearlessLocked,
  isDraftComplete, unavailableChampions, validateLanes,
} from './src/draft.js';

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer);
const rooms = new Map();
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const timerDurations = new Set([0, 15, 30, 45, 60, 90, 120]);
const gameModes = new Set(['classic', 'random', 'emoji', 'splash', 'ability', 'draft', 'aram', 'tft', 'tftrich']);
const isTftMode = (mode) => mode === 'tft' || mode === 'tftrich';
const maxPlayers = (room) => (room.gameMode === 'tftrich' ? MAX_LOBBY : 2);
// TFT Rich is a lobby of 2 to 8; every other mode is a duel.
const enoughPlayers = (room) => (room.gameMode === 'tftrich' ? room.players.size >= 2 : room.players.size === 2);
const teamModes = new Set(['draft', 'aram']);
const ARAM_REROLLS = 2;
// Each game plays out in 7–10 real minutes: short stomps at 7, long games at 10. Tests can set a
// fixed speed (milliseconds per in-game minute) through RIFT_RIDDLE_BATTLE_MINUTE_MS.
const battleMinuteMsOverride = Number(process.env.RIFT_RIDDLE_BATTLE_MINUTE_MS) || 0;
// ARAM games are shorter: 5–7 real minutes.
function battleMinuteMs(gameMinutes, mode = 'draft') {
  if (battleMinuteMsOverride) return battleMinuteMsOverride;
  const aram = mode === 'aram';
  const share = Math.min(1, Math.max(0, aram ? (gameMinutes - 12) / 10 : (gameMinutes - 27) / 18));
  const realMinutes = aram ? 5 + 2 * share : 7 + 3 * share;
  return (realMinutes * 60000) / Math.max(1, gameMinutes);
}
let battleData = null;
let tftSet = null;
let champions = [];
let championById = new Map();
let championMetadataById = new Map();
const abilityHintsByChampionId = new Map();
const splashSkinsByChampionId = new Map();
let dataDragonVersion = '';
const databasePath = process.env.RIFT_RIDDLE_DB_PATH
  || fileURLToPath(new URL('./data/rift-riddle.sqlite', import.meta.url));
mkdirSync(dirname(databasePath), { recursive: true });
const database = new DatabaseSync(databasePath);
database.exec(`
  CREATE TABLE IF NOT EXISTS matchups (
    player_one_key TEXT NOT NULL,
    player_two_key TEXT NOT NULL,
    player_one_name TEXT NOT NULL,
    player_two_name TEXT NOT NULL,
    player_one_score INTEGER NOT NULL DEFAULT 0,
    player_two_score INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (player_one_key, player_two_key)
  );
  CREATE TABLE IF NOT EXISTS match_history (
    id INTEGER PRIMARY KEY,
    player_one_key TEXT NOT NULL,
    player_one_name TEXT NOT NULL,
    player_two_key TEXT NOT NULL,
    player_two_name TEXT NOT NULL,
    winner_key TEXT NOT NULL,
    winner_name TEXT NOT NULL,
    game_mode TEXT NOT NULL,
    played_at INTEGER NOT NULL,
    player_one_score INTEGER NOT NULL,
    player_two_score INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS match_history_players
    ON match_history (player_one_key, player_two_key);
`);
if (!database.prepare('PRAGMA table_info(match_history)').all().some((column) => column.name === 'detail')) {
  database.exec('ALTER TABLE match_history ADD COLUMN detail TEXT');
}
const getMatchup = database.prepare('SELECT * FROM matchups WHERE player_one_key = ? AND player_two_key = ?');
const saveMatchup = database.prepare(`
  INSERT INTO matchups (
    player_one_key, player_two_key, player_one_name, player_two_name, player_one_score, player_two_score
  ) VALUES (?, ?, ?, ?, ?, ?)
  ON CONFLICT(player_one_key, player_two_key) DO UPDATE SET
    player_one_score = player_one_score + excluded.player_one_score,
    player_two_score = player_two_score + excluded.player_two_score
`);
const addMatchupWin = database.prepare(`
  UPDATE matchups
  SET player_one_score = player_one_score + ?,
      player_two_score = player_two_score + ?
  WHERE player_one_key = ? AND player_two_key = ?
  RETURNING *
`);
const saveMatch = database.prepare(`
  INSERT INTO match_history (
    player_one_key, player_one_name, player_two_key, player_two_name,
    winner_key, winner_name, game_mode, played_at, player_one_score, player_two_score, detail
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);
const getPairMatchHistory = database.prepare(`
  SELECT
    id AS matchNumber,
    player_one_name AS playerOneName,
    player_two_name AS playerTwoName,
    winner_name AS winnerName,
    game_mode AS gameMode,
    played_at AS playedAt,
    player_one_score AS playerOneScore,
    player_two_score AS playerTwoScore,
    detail
  FROM match_history
  WHERE (player_one_key = ? AND player_two_key = ?)
     OR (player_one_key = ? AND player_two_key = ?)
  ORDER BY id DESC
  LIMIT 50
`);

function normalizePlayerName(name) {
  return name.trim().normalize('NFC').replace(/\s+/g, ' ').toLocaleLowerCase('vi-VN');
}

function orderedPlayerKeys(first, second) {
  return first < second ? [first, second] : [second, first];
}

function getOrCreateMatchup(firstPlayer, secondPlayer) {
  const [playerOneKey, playerTwoKey] = orderedPlayerKeys(firstPlayer.scoreId, secondPlayer.scoreId);
  const playerOne = firstPlayer.scoreId === playerOneKey ? firstPlayer : secondPlayer;
  const playerTwo = firstPlayer.scoreId === playerTwoKey ? firstPlayer : secondPlayer;
  saveMatchup.run(playerOneKey, playerTwoKey, playerOne.name, playerTwo.name, 0, 0);
  return getMatchup.get(playerOneKey, playerTwoKey);
}

function getMatchHistory(playerOneId, playerTwoId) {
  if (!playerTwoId) return [];
  return getPairMatchHistory.all(playerOneId, playerTwoId, playerTwoId, playerOneId)
    .map((match) => ({
      matchNumber: match.matchNumber,
      winnerName: match.winnerName,
      gameMode: match.gameMode,
      playedAt: match.playedAt,
      detail: match.detail ?? null,
      scores: [
        { name: match.playerOneName, score: match.playerOneScore },
        { name: match.playerTwoName, score: match.playerTwoScore },
      ],
    }));
}

function recordMatch(room, winner, detail = null) {
  const [firstPlayer, secondPlayer] = [...room.players.values()];
  const [playerOneKey, playerTwoKey] = orderedPlayerKeys(firstPlayer.scoreId, secondPlayer.scoreId);
  const playerOne = firstPlayer.scoreId === playerOneKey ? firstPlayer : secondPlayer;
  const playerTwo = firstPlayer.scoreId === playerTwoKey ? firstPlayer : secondPlayer;
  const winnerIsPlayerOne = winner.scoreId === playerOneKey;
  const playedAt = Date.now();
  database.exec('BEGIN IMMEDIATE');
  try {
    const updatedMatchup = addMatchupWin.get(
      winnerIsPlayerOne ? 1 : 0,
      winnerIsPlayerOne ? 0 : 1,
      playerOneKey,
      playerTwoKey,
    );
    if (!updatedMatchup) throw new Error(`Không tìm thấy bảng điểm của ${playerOne.name} và ${playerTwo.name}.`);
    saveMatch.run(
      playerOneKey,
      playerOne.name,
      playerTwoKey,
      playerTwo.name,
      winner.scoreId,
      winner.name,
      room.gameMode,
      playedAt,
      updatedMatchup.player_one_score,
      updatedMatchup.player_two_score,
      detail,
    );
    database.exec('COMMIT');
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
  const matchup = getMatchup.get(playerOneKey, playerTwoKey);
  room.scores.set(playerOneKey, { id: playerOneKey, name: playerOne.name, score: matchup.player_one_score });
  room.scores.set(playerTwoKey, { id: playerTwoKey, name: playerTwo.name, score: matchup.player_two_score });
  room.matchHistory = getMatchHistory(playerOneKey, playerTwoKey);
}

function migrateRoomRecords() {
  const hasRoomRecords = database.prepare(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'room_records'",
  ).get();
  if (!hasRoomRecords) return;

  const legacyRecords = database.prepare('SELECT scores_json, match_history_json FROM room_records').all();
  database.exec('BEGIN IMMEDIATE');
  try {
    for (const record of legacyRecords) {
      const players = JSON.parse(record.scores_json);
      if (players.length === 2) {
        const [first, second] = players;
        const firstKey = normalizePlayerName(first.name);
        const secondKey = normalizePlayerName(second.name);
        const [playerOneKey, playerTwoKey] = orderedPlayerKeys(firstKey, secondKey);
        const playerOne = firstKey === playerOneKey ? first : second;
        const playerTwo = firstKey === playerTwoKey ? first : second;
        saveMatchup.run(
          playerOneKey,
          playerTwoKey,
          playerOne.name,
          playerTwo.name,
          playerOne.score,
          playerTwo.score,
        );
      }

      for (const match of JSON.parse(record.match_history_json)) {
        if (!Array.isArray(match.scores) || match.scores.length !== 2) continue;
        const [first, second] = match.scores;
        const firstKey = normalizePlayerName(first.name);
        const secondKey = normalizePlayerName(second.name);
        const [playerOneKey, playerTwoKey] = orderedPlayerKeys(firstKey, secondKey);
        const playerOne = firstKey === playerOneKey ? first : second;
        const playerTwo = firstKey === playerTwoKey ? second : first;
        saveMatch.run(
          playerOneKey,
          playerOne.name,
          playerTwoKey,
          playerTwo.name,
          normalizePlayerName(match.winnerName),
          match.winnerName,
          match.gameMode,
          match.playedAt,
          playerOne.score,
          playerTwo.score,
          null,
        );
      }
    }
    database.exec('DROP TABLE room_records; COMMIT');
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}
migrateRoomRecords();
database.exec('DROP TABLE IF EXISTS player_scores');

app.use(express.static('public'));
app.get('/api/champions', (_req, res) => {
  res.json({
    champions: champions.map(({ id, name, title, tags }) => ({ id, name, title, tags })),
  });
});

const itemStatLabels = {
  ad: 'SMCK', ap: 'SMPT', hp: 'Máu', armor: 'Giáp', mr: 'Kháng phép', attackSpeed: '% Tốc đánh',
  crit: '% Chí mạng', critDamage: '% ST chí mạng', lethality: 'Sát lực', armorPen: '% Xuyên giáp',
  magicPen: 'Xuyên phép', magicPenPercent: '% Xuyên phép', haste: 'Điểm hồi kỹ năng', lifesteal: '% Hút máu',
  omnivamp: '% Hút máu toàn phần', moveSpeed: 'Tốc chạy', moveSpeedPercent: '% Tốc chạy',
  healShieldPower: '% Sức mạnh hồi máu/khiên', tenacity: '% Kháng hiệu ứng', mana: 'Năng lượng',
  hpRegen: '% Hồi máu cơ bản', manaRegen: '% Hồi năng lượng cơ bản',
};
app.get('/api/items', (_req, res) => {
  res.json({
    items: (battleData?.items ?? []).map((item) => ({
      id: item.id,
      name: item.name,
      cost: item.cost,
      boots: item.boots,
      tier: item.tier,
      category: item.category,
      plain: item.plain,
      stats: Object.entries(item.stats).map(([stat, value]) => {
        const label = itemStatLabels[stat] ?? stat;
        return label.startsWith('%') ? `${value}${label}` : `${value} ${label}`;
      }).join(', '),
      passive: item.text,
    })),
  });
});
app.get('/api/cosmetics', (_req, res) => {
  res.json({
    runes: (battleData?.runes ?? []).map((tree) => ({ key: tree.key, name: tree.name, keystones: tree.keystones.map(({ key, name }) => ({ key, name })) })),
    wards: battleData?.wards ?? [],
    skins: battleData?.skins ?? {},
  });
});

function makeRoomCode() {
  let code;
  do {
    code = Array.from({ length: 5 }, () => alphabet[randomInt(alphabet.length)]).join('');
  } while (rooms.has(code));
  return code;
}

function publicState(room, selfId) {
  const players = [...room.players.entries()].map(([id, player]) => ({
    id,
    name: player.name,
    ready: player.ready,
    isSelf: id === selfId,
    isBot: room.bots.has(id),
    disconnected: Boolean(player.disconnected),
    score: room.scores.get(player.scoreId).score,
    ownChampion:
      id === selfId && player.targetId ? championById.get(player.targetId)?.name ?? null : null,
  }));
  const state = {
    code: room.code,
    players,
    phase: room.phase,
    gameMode: room.gameMode,
    timerSeconds: room.timerSeconds,
    turnExpiresAt: room.turnExpiresAt,
    turnPlayerId: room.turnPlayerId,
    log: room.log,
    chatMessages: room.chatMessages,
    winnerId: room.winnerId,
    matchHistory: room.matchHistory,
  };

  if (room.phase === 'playing') {
    state.modeHint = room.gameMode === 'classic'
      ? null
      : room.gameMode === 'emoji'
        ? { ...room.sharedModeHint, emojis: room.sharedModeHint.emojis.slice(0, room.revealedEmojiCount) }
        : room.sharedModeHint;
    if (room.gameMode !== 'classic') {
      const wrongGuessCount = room.log.filter((entry) => entry.championId && !entry.isCorrect).length;
      state.revealedSkillHints = room.revealedSkillHints;
      if (room.gameMode === 'ability') state.abilityColorRevealed = room.abilityColorRevealed;
      if (room.gameMode === 'emoji') {
        state.emojiHintsRemaining = Math.max(0, room.sharedModeHint.emojis.length - room.revealedEmojiCount);
      }
      state.wrongGuessCount = wrongGuessCount;
      state.nextHintAt = room.hintNextAt;
      const hasMoreHints = room.gameMode === 'ability'
        ? !room.abilityColorRevealed
        : room.gameMode === 'emoji'
          ? room.revealedEmojiCount < room.sharedModeHint.emojis.length
          : room.revealedSkillHints.length < 4;
      state.hintAvailable = wrongGuessCount >= room.hintNextAt && hasMoreHints;
    }
  }
  if (teamModes.has(room.gameMode)) state.series = publicSeries(room, selfId);
  if (isTftMode(room.gameMode) && room.tft) state.tft = publicTft(room, selfId);
  if (room.phase === 'finished' && !teamModes.has(room.gameMode) && !isTftMode(room.gameMode)) {
    state.revealedTargets = room.gameMode === 'classic'
      ? [...room.players.entries()].map(([id, player]) => ({
        id,
        name: player.name,
        champion: championById.get(player.targetId)?.name ?? 'Chưa chọn',
      }))
      : [{
        name: 'Đáp án chung',
        champion: championById.get(room.sharedTargetId)?.name ?? 'Chưa chọn',
      }];
  }

  return state;
}

function broadcastState(room, skipId = null) {
  for (const id of room.players.keys()) {
    if (id === skipId) continue;
    io.to(id).emit('room:state', publicState(room, id));
  }
}

function clearRoomExpiry(room) {
  if (room.expiryTimer) {
    clearTimeout(room.expiryTimer);
    room.expiryTimer = null;
  }
}

function resetMatch(room) {
  clearTurnTimer(room);
  clearBattleTimer(room);
  clearTftTimer(room);
  room.tft = null;
  room.series = null;
  room.phase = 'lobby';
  room.pendingHintId = null;
  room.revealedSkillHints = [];
  room.revealedEmojiCount = 0;
  room.abilityColorRevealed = false;
  room.hintNextAt = room.gameMode === 'ability' ? 6 : room.gameMode === 'emoji' ? 3 : 7;
  room.pendingGuessId = null;
  room.turnPlayerId = null;
  room.winnerId = null;
  room.log = [];
  room.sharedTargetId = null;
  room.sharedModeHint = null;
  room.starting = false;
  for (const player of room.players.values()) {
    player.ready = false;
    player.targetId = null;
    player.timeouts = 0;
  }
}

const hasHuman = (room) => [...room.players.keys()].some((id) => !room.bots.has(id));

// Takes a player who is already gone out of a running TFT Rich game without stopping it for the others.
function continueWithout(room, leaving) {
  if (room.gameMode !== 'tftrich' || room.phase !== 'tft' || !room.tft || !leaving) return false;
  const tft = room.tft;
  const stage = tft.stage;
  tftForfeit(tft, leaving.scoreId);
  if (tft.stage === 'over') tftFinish(room);
  else if (stage === 'init' && tft.init.turn >= tft.init.order.length) tftBeginRound(room);
  else if (stage === 'plan' && aliveIds(tft).every((scoreId) => tft.players[scoreId].ready)) tftEndPlan(room);
  broadcastState(room);
  return true;
}

function removePlayerFromRoom(socket) {
  const roomCode = socket.data.roomCode;
  const room = rooms.get(roomCode);
  socket.data.roomCode = null;
  if (!room) return;

  const leaving = room.players.get(socket.id);
  if (leaving?.graceTimer) clearTimeout(leaving.graceTimer);
  room.players.delete(socket.id);
  socket.leave(room.code);
  if (room.players.size === 0 || !hasHuman(room)) {
    clearRoomExpiry(room);
    clearTftTimer(room);
    rooms.delete(roomCode);
    return;
  }
  if (continueWithout(room, leaving)) return;

  clearRoomExpiry(room);
  resetMatch(room);
  broadcastState(room);
  room.expiryTimer = setTimeout(() => {
    if (room.players.size < 2) rooms.delete(roomCode);
  }, 30 * 60 * 1000);
  room.expiryTimer.unref?.();
}

const RECONNECT_GRACE_MS = 2 * 60 * 1000;

function removePlayerById(room, id) {
  const player = room.players.get(id);
  if (!player) return;
  const roomCode = room.code;
  if (player.graceTimer) clearTimeout(player.graceTimer);
  room.players.delete(id);
  if (room.players.size === 0 || !hasHuman(room)) {
    clearRoomExpiry(room);
    clearTftTimer(room);
    rooms.delete(roomCode);
    return;
  }
  if (continueWithout(room, player)) return;
  clearRoomExpiry(room);
  resetMatch(room);
  broadcastState(room);
  room.expiryTimer = setTimeout(() => {
    if (room.players.size < 2) rooms.delete(roomCode);
  }, 30 * 60 * 1000);
  room.expiryTimer.unref?.();
}

function holdDisconnectedPlayer(socket) {
  const room = rooms.get(socket.data.roomCode);
  const player = room?.players.get(socket.id);
  socket.data.roomCode = null;
  if (!room || !player) return;
  if (room.phase === 'lobby' || room.players.size < 2) {
    socket.data.roomCode = room.code;
    removePlayerFromRoom(socket);
    return;
  }
  const id = socket.id;
  player.disconnected = true;
  player.graceTimer = setTimeout(() => removePlayerById(room, id), RECONNECT_GRACE_MS);
  player.graceTimer.unref?.();
  broadcastState(room);
}

function rekeyPlayer(room, oldId, newId) {
  const entries = [...room.players.entries()].map(([id, player]) => (id === oldId ? [newId, player] : [id, player]));
  room.players = new Map(entries);
  const player = room.players.get(newId);
  if (player.graceTimer) clearTimeout(player.graceTimer);
  player.graceTimer = null;
  player.disconnected = false;
  if (room.turnPlayerId === oldId) room.turnPlayerId = newId;
  if (room.winnerId === oldId) room.winnerId = newId;
  for (const entry of room.log) if (entry.playerId === oldId) entry.playerId = newId;
  for (const message of room.chatMessages) if (message.playerId === oldId) message.playerId = newId;
}

// Loads the head-to-head record of the two players of a duel.
function syncMatchup(room) {
  const [playerOne, playerTwo] = [...room.players.values()];
  const matchup = getOrCreateMatchup(playerOne, playerTwo);
  const scoreOf = (player) => (player.scoreId === matchup.player_one_key ? matchup.player_one_score : matchup.player_two_score);
  for (const player of [playerOne, playerTwo]) room.scores.set(player.scoreId, { id: player.scoreId, name: player.name, score: scoreOf(player) });
  room.matchHistory = getMatchHistory(matchup.player_one_key, matchup.player_two_key);
}

function sendError(ack, message) {
  if (typeof ack === 'function') ack({ ok: false, error: message });
}

function cleanName(value) {
  return typeof value === 'string' ? value.trim().slice(0, 24) : '';
}

function clearTurnTimer(room) {
  if (room.turnTimer) clearTimeout(room.turnTimer);
  room.turnTimer = null;
  room.turnExpiresAt = null;
}

const MAX_TIMEOUTS = 3;

function startTurn(room, playerId) {
  clearTurnTimer(room);
  room.pendingGuessId = null;
  room.turnPlayerId = playerId;
  if (!room.timerSeconds) return;

  const expiresAt = Date.now() + room.timerSeconds * 1000;
  const turnScoreId = room.players.get(playerId)?.scoreId;
  room.turnExpiresAt = expiresAt;
  room.turnTimer = setTimeout(() => {
    const currentId = socketIdForScoreId(room, turnScoreId);
    if (room.phase !== 'playing' || !currentId || room.turnPlayerId !== currentId || room.turnExpiresAt !== expiresAt) return;
    playerId = currentId;
    const player = room.players.get(playerId);
    const opponentId = [...room.players.keys()].find((id) => id !== playerId);
    if (!player || !opponentId) return;

    room.log.push({ type: 'timeout', playerId, playerName: player.name });
    player.timeouts = (player.timeouts ?? 0) + 1;
    room.log.at(-1).livesLeft = MAX_TIMEOUTS - player.timeouts;
    const opponent = room.players.get(opponentId);
    if (player.timeouts >= MAX_TIMEOUTS) {
      // Three lives per game: the third missed turn (not necessarily in a row) forfeits the game.
      room.log.push({ type: 'forfeit', playerId, playerName: player.name });
      try {
        recordMatch(room, opponent);
      } catch (error) {
        console.error(`Không lưu được điểm trận đấu trong phòng ${room.code}:`, error);
      }
      clearTurnTimer(room);
      room.phase = 'finished';
      room.winnerId = opponentId;
      room.nextStarterScoreId = opponent.scoreId;
      room.turnPlayerId = null;
      broadcastState(room);
      return;
    }
    startTurn(room, opponentId);
    broadcastState(room);
  }, room.timerSeconds * 1000);
  room.turnTimer.unref?.();
}

async function getChampionDetails(championId) {
  const champion = championById.get(championId);
  const metadata = championMetadataById.get(championId);
  if (!champion || !metadata) throw new Error('Không tìm thấy dữ liệu cho vị tướng này.');
  return metadata;
}

async function getAbilityModeHint(champion) {
  if (abilityHintsByChampionId.has(champion.id)) {
    return abilityHintsByChampionId.get(champion.id);
  }

  const pendingHint = (async () => {
    const response = await fetch(
      `https://ddragon.leagueoflegends.com/cdn/${encodeURIComponent(dataDragonVersion)}/data/en_US/champion/${encodeURIComponent(champion.id)}.json`,
      { signal: AbortSignal.timeout(6000) },
    );
    if (!response.ok) throw new Error(`Data Dragon trả về HTTP ${response.status}`);
    const payload = await response.json();
    const spells = payload.data?.[champion.id]?.spells;
    if (!Array.isArray(spells) || spells.length < 4) {
      throw new Error(`Data Dragon thiếu dữ liệu kỹ năng cho ${champion.name}.`);
    }

    return spells.slice(0, 4).map((spell, index) => {
      if (typeof spell.image?.full !== 'string' || !spell.image.full) {
        throw new Error(`Data Dragon thiếu biểu tượng kỹ năng ${index + 1} của ${champion.name}.`);
      }
      return {
        key: ['Q', 'W', 'E', 'R'][index],
        imageUrl: `https://ddragon.leagueoflegends.com/cdn/${encodeURIComponent(dataDragonVersion)}/img/spell/${encodeURIComponent(spell.image.full)}`,
      };
    });
  })();
  abilityHintsByChampionId.set(champion.id, pendingHint);

  try {
    return await pendingHint;
  } catch (error) {
    abilityHintsByChampionId.delete(champion.id);
    throw error;
  }
}

async function getSplashSkinNumbers(champion) {
  if (splashSkinsByChampionId.has(champion.id)) {
    return splashSkinsByChampionId.get(champion.id);
  }

  const pendingSkins = (async () => {
    const response = await fetch(
      `https://ddragon.leagueoflegends.com/cdn/${encodeURIComponent(dataDragonVersion)}/data/en_US/champion/${encodeURIComponent(champion.id)}.json`,
      { signal: AbortSignal.timeout(6000) },
    );
    if (!response.ok) throw new Error(`Data Dragon trả về HTTP ${response.status}`);
    const payload = await response.json();
    const skins = payload.data?.[champion.id]?.skins;
    if (!Array.isArray(skins)) {
      throw new Error(`Data Dragon thiếu dữ liệu trang phục cho ${champion.name}.`);
    }

    const skinNumbers = skins
      // Chroma entries are named "Skin (Ruby)" and have no splash art (the CDN answers 403).
      .filter((skin) => !/\([^)]*\)\s*$/.test(skin.name ?? ''))
      .map((skin) => skin.num)
      .filter((skinNumber) => Number.isSafeInteger(skinNumber) && skinNumber > 0);
    if (!skinNumbers.length) {
      throw new Error(`Data Dragon thiếu skin thay thế cho ${champion.name}.`);
    }
    return skinNumbers;
  })();
  splashSkinsByChampionId.set(champion.id, pendingSkins);

  try {
    return await pendingSkins;
  } catch (error) {
    splashSkinsByChampionId.delete(champion.id);
    throw error;
  }
}

async function getModeHint(championId, gameMode) {
  if (gameMode === 'classic' || gameMode === 'random') return null;
  const champion = championById.get(championId);
  const metadata = championMetadataById.get(championId);
  if (!champion || !metadata) throw new Error('Không tìm thấy dữ liệu cho vị tướng này.');

  if (gameMode === 'emoji') {
    const roleEmojis = {
      Assassin: '🗡️',
      Fighter: '⚔️',
      Mage: '🔮',
      Marksman: '🏹',
      Support: '✨',
      Tank: '🛡️',
    };
    const regionEmojis = {
      'Bandle-city': '🎪',
      Bilgewater: '🏴‍☠️',
      Demacia: '🏰',
      Freljord: '❄️',
      Ionia: '🌸',
      Ixtal: '🌿',
      Noxus: '🟥',
      Piltover: '⚙️',
      'Shadow-isles': '👻',
      Shurima: '🌞',
      'Mount-targon': '⛰️',
      Void: '🟣',
      Zaun: '🧪',
      Runeterra: '🌍',
    };
    const positionEmojis = { Top: 'Top', Jungle: 'Rừng', Mid: 'Mid', Bottom: 'AD', Support: 'Hỗ trợ' };
    const emojis = [
      regionEmojis[metadata.regions?.[0]],
      roleEmojis[champion.tags?.[0]],
      positionEmojis[metadata.positions?.[0]],
      metadata.rangeType === 'Ranged' ? '🎯' : metadata.rangeType === 'Melee' ? '👊' : null,
    ].filter(Boolean);
    return { kind: 'emoji', emojis };
  }

  if (gameMode === 'splash') {
    const skinNumbers = await getSplashSkinNumbers(champion);
    const splashUrl = (skinNumber) => `https://ddragon.leagueoflegends.com/cdn/img/champion/splash/${encodeURIComponent(champion.id)}_${skinNumber}.jpg`;
    // Make sure the picked image really exists; fall back to the default splash (skin 0).
    let imageUrl = splashUrl(0);
    for (const skinNumber of [...skinNumbers].sort(() => Math.random() - 0.5).slice(0, 4)) {
      try {
        const probe = await fetch(splashUrl(skinNumber), { method: 'HEAD', signal: AbortSignal.timeout(3000) });
        if (probe.ok) {
          imageUrl = splashUrl(skinNumber);
          break;
        }
      } catch {
        imageUrl = splashUrl(skinNumber);
        break;
      }
    }
    return {
      kind: 'splash',
      imageUrl,
      cropX: randomInt(2) * 100,
      cropY: randomInt(2) * 100,
    };
  }

  if (gameMode === 'ability') {
    const abilities = await getAbilityModeHint(champion);
    return { kind: 'ability', abilities: [abilities[randomInt(abilities.length)]] };
  }

  throw new Error('Chế độ chơi không hợp lệ.');
}

// ---------- TFT 1v1 (disguised as a terminal on the client) ----------

const TFT_INIT_MS = 45000;
// A fight only starts once both players are ready; this is just a safety net against a stuck room.
const TFT_PLAN_FALLBACK_MS = 3 * 60 * 1000;

function clearTftTimer(room) {
  if (room.tftTimer) clearTimeout(room.tftTimer);
  room.tftTimer = null;
}

function tftSchedule(room, ms, callback) {
  clearTftTimer(room);
  room.tftTimer = setTimeout(() => {
    if (!room.tft || room.phase !== 'tft' || rooms.get(room.code) !== room) return;
    callback();
    broadcastState(room);
  }, ms);
  room.tftTimer.unref?.();
}

function tftStart(room) {
  const scoreIds = [...room.players.values()].map((player) => player.scoreId);
  room.log = [];
  room.tft = createTft(tftSet, scoreIds, () => randomInt(1_000_000_000) / 1_000_000_000, { rich: room.gameMode === 'tftrich' });
  room.tft.seed = `${room.code}:${Date.now()}`;
  startInit(room.tft);
  room.phase = 'tft';
  room.winnerId = null;
  for (const player of room.players.values()) player.ready = false;
  room.tft.phaseEndsAt = Date.now() + TFT_INIT_MS;
  tftSchedule(room, TFT_INIT_MS, () => tftAutoPick(room));
}

function tftAutoPick(room) {
  const tft = room.tft;
  if (tft.stage !== 'init') return;
  const result = pickInit(tft, initPicker(tft), 0);
  if (result.ok) tftAfterPick(room, result);
}

function tftAfterPick(room, result) {
  const tft = room.tft;
  if (result.done) {
    tftBeginRound(room);
    return;
  }
  tft.phaseEndsAt = Date.now() + TFT_INIT_MS;
  tftSchedule(room, TFT_INIT_MS, () => tftAutoPick(room));
}

function tftBeginRound(room) {
  const tft = room.tft;
  const info = tftBeginRoundState(tft);
  tft.phaseEndsAt = null;
  tftSchedule(room, TFT_PLAN_FALLBACK_MS, () => tftEndPlan(room));
}

function tftEndPlan(room) {
  const tft = room.tft;
  if (tft.stage !== 'plan') return;
  const combat = tftStartCombat(tft, battleData);
  combat.startedAt = Date.now();
  tft.phaseEndsAt = combat.startedAt + combat.playbackMs + 2500;
  tftSchedule(room, combat.playbackMs + 2500, () => tftEndCombat(room));
  broadcastState(room);
}

function tftEndCombat(room) {
  const tft = room.tft;
  tft.lastSummary = tftFinishCombat(tft);
  if (tft.stage === 'over') {
    tftFinish(room);
    return;
  }
  tftBeginRound(room);
}

function tftFinish(room) {
  clearTftTimer(room);
  const tft = room.tft;
  const winnerScoreId = tft.over.winner;
  const winnerId = socketIdForScoreId(room, winnerScoreId);
  const winner = room.players.get(winnerId);
  if (winner && room.players.size === 2) {
    try {
      recordMatch(room, winner, 'TFT 1v1');
    } catch (error) {
      console.error(`Không lưu được điểm TFT trong phòng ${room.code}:`, error);
    }
    room.nextStarterScoreId = winnerScoreId;
  } else if (winner) {
    const score = room.scores.get(winnerScoreId);
    if (score) score.score += 1;
  }
  room.phase = 'finished';
  room.winnerId = winnerId;
}

function publicTft(room, selfId) {
  const tft = room.tft;
  const self = room.players.get(selfId);
  const alive = aliveIds(tft);
  // the board shown as "remote": this round's opponent, or any other living player when there is none
  const facing = self ? opponentOf(tft, self.scoreId) : null;
  const opponentScoreId = facing?.scoreId ?? alive.find((scoreId) => scoreId !== self?.scoreId)
    ?? tft.scoreIds.find((scoreId) => scoreId !== self?.scoreId);
  const info = tft.round >= 0 ? tftRoundInfo(tft.round) : null;
  const last = tft.lastSummary;
  const summary = last && {
    round: last.round,
    type: last.type,
    result: last.outcome[self?.scoreId] ?? 'draw',
    myDamage: last.damage[self?.scoreId] ?? 0,
    opponentDamage: last.dealt[self?.scoreId] ?? 0,
    loot: last.lootBy[self?.scoreId] ?? [],
    eliminated: last.eliminated.map((scoreId) => playerNameForScoreId(room, scoreId)),
  };
  const botNames = new Set([...room.bots.keys()].map((id) => room.players.get(id)?.scoreId));
  const state = {
    stage: tft.stage,
    round: info?.id ?? null,
    roundType: info?.type ?? null,
    roundNumber: tft.round + 1,
    suddenDeath: Boolean(info?.suddenDeath),
    phaseEndsAt: tft.phaseEndsAt,
    serverNow: Date.now(),
    set: Object.fromEntries(Object.values(tft.set.units).map((unit) => [unit.id, { n: unit.name, c: unit.cost, t: unit.traits }])),
    me: self ? tftPublicPlayer(tft, self.scoreId, true) : null,
    opponent: opponentScoreId ? { ...tftPublicPlayer(tft, opponentScoreId, false), name: playerNameForScoreId(room, opponentScoreId), ghost: Boolean(facing?.ghost) } : null,
    // living players by health, then the eliminated in finishing order
    standings: [...alive].sort((first, second) => tft.players[second].hp - tft.players[first].hp)
      .concat(tft.placements.filter((scoreId) => !alive.includes(scoreId)))
      .map((scoreId) => ({
        name: playerNameForScoreId(room, scoreId), hp: tft.players[scoreId].hp, level: tft.players[scoreId].level, out: tft.players[scoreId].out,
        ready: tft.players[scoreId].ready, isSelf: scoreId === self?.scoreId, isBot: botNames.has(scoreId),
      })),
    summary,
    pool: tft.pool,
  };
  if (tft.stage === 'init' && tft.init) {
    state.init = {
      options: tft.init.options,
      myTurn: initPicker(tft) === self?.scoreId,
      pickerName: playerNameForScoreId(room, initPicker(tft)),
    };
  }
  if (tft.stage === 'combat' && tft.combat) {
    const { playbackMs, startedAt, fights } = tft.combat;
    // everyone watches their own fight; the eliminated spectate the first one
    const fight = fights[self?.scoreId] ?? Object.values(fights)[0];
    const { result, lineup, side } = fight;
    state.combat = {
      elapsedMs: Date.now() - startedAt,
      playbackMs,
      mySide: side,
      events: result.events,
      duration: result.duration,
      survivors: result.survivors,
      winner: result.winner,
      lineup,
    };
  }
  return state;
}

// ---------- Team battle (BO5, Worlds draft, Hard Fearless) ----------

function clearBattleTimer(room) {
  if (room.battleTimer) clearTimeout(room.battleTimer);
  room.battleTimer = null;
}

function socketIdForScoreId(room, scoreId) {
  return [...room.players.entries()].find(([, player]) => player.scoreId === scoreId)?.[0] ?? null;
}

function playerNameForScoreId(room, scoreId) {
  return [...room.players.values()].find((player) => player.scoreId === scoreId)?.name
    ?? room.scores.get(scoreId)?.name
    ?? 'Người chơi';
}

function sideOf(game, scoreId) {
  if (game.sides.blue === scoreId) return 'blue';
  if (game.sides.red === scoreId) return 'red';
  return null;
}

function skinName(championId, num) {
  const skin = (battleData.skins[championId] ?? []).find((entry) => entry.num === Number(num));
  return skin && skin.num ? skin.name : null;
}

function positionsOf(championId) {
  return championMetadataById.get(championId)?.positions ?? [];
}

function startSeries(room) {
  room.series = { games: [], wins: {}, current: null };
  for (const player of room.players.values()) room.series.wins[player.scoreId] = 0;
  const blueScoreId = room.nextStarterScoreId
    ?? [...room.players.values()][0].scoreId;
  startSeriesGame(room, blueScoreId);
}

function startSeriesGame(room, blueScoreId) {
  const redScoreId = [...room.players.values()].find((player) => player.scoreId !== blueScoreId).scoreId;
  room.series.current = {
    number: room.series.games.length + 1,
    sides: { blue: blueScoreId, red: redScoreId },
    draft: createDraft(),
    loadouts: {},
    battle: null,
  };
  room.log = [];
  for (const player of room.players.values()) player.ready = false;
  if (room.gameMode === 'aram') {
    startAramPick(room);
    return;
  }
  room.phase = 'drafting';
  startDraftTurn(room);
}

// ARAM: each player is dealt five random champions, may reroll a slot twice per game, and may swap
// with the shared bench where rerolled champions land.
function startAramPick(room) {
  const game = room.series.current;
  const shuffled = [...champions].sort(() => randomInt(1000) - 500).map((champion) => champion.id);
  game.aram = {
    rolls: {
      [game.sides.blue]: shuffled.slice(0, 5),
      [game.sides.red]: shuffled.slice(5, 10),
    },
    rerolls: { [game.sides.blue]: ARAM_REROLLS, [game.sides.red]: ARAM_REROLLS },
    bench: [],
  };
  room.phase = 'aramPick';
  room.turnPlayerId = null;
  clearTurnTimer(room);
  const seconds = Math.max(60, room.timerSeconds || 0);
  if (!room.timerSeconds) return;
  room.turnExpiresAt = Date.now() + seconds * 1000;
  room.turnTimer = setTimeout(() => {
    if (room.phase !== 'aramPick' || room.series?.current !== game) return;
    finishAramPick(room);
    broadcastState(room);
  }, seconds * 1000);
  room.turnTimer.unref?.();
}

function aramTaken(game) {
  return new Set([...Object.values(game.aram.rolls).flat(), ...game.aram.bench]);
}

function finishAramPick(room) {
  const game = room.series.current;
  game.draft.picks.blue = [...game.aram.rolls[game.sides.blue]];
  game.draft.picks.red = [...game.aram.rolls[game.sides.red]];
  finishDraft(room);
}

function startDraftTurn(room) {
  clearTurnTimer(room);
  const game = room.series.current;
  const step = currentStep(game.draft);
  if (!step) return finishDraft(room);
  room.turnPlayerId = socketIdForScoreId(room, game.sides[step.side]);
  if (!room.timerSeconds) return;

  const expiresAt = Date.now() + room.timerSeconds * 1000;
  const stepIndex = game.draft.step;
  room.turnExpiresAt = expiresAt;
  room.turnTimer = setTimeout(() => {
    if (room.phase !== 'drafting' || room.series?.current !== game || game.draft.step !== stepIndex) return;
    const unavailable = unavailableChampions(game.draft, room.series.games);
    const pool = champions.filter((champion) => !unavailable.has(champion.id));
    const championId = pool[randomInt(pool.length)].id;
    const applied = applyDraftAction(game.draft, step.side, championId, room.series.games);
    room.log.push({
      type: 'draft-timeout',
      playerName: playerNameForScoreId(room, game.sides[step.side]),
      action: applied.action,
      championId,
    });
    startDraftTurn(room);
    broadcastState(room);
  }, room.timerSeconds * 1000);
  room.turnTimer.unref?.();
}

function finishDraft(room) {
  clearTurnTimer(room);
  const game = room.series.current;
  room.turnPlayerId = null;
  room.phase = 'loadout';
  for (const side of ['blue', 'red']) {
    const picks = game.draft.picks[side];
    const enemies = game.draft.picks[side === 'blue' ? 'red' : 'blue'];
    const recommended = Object.fromEntries(picks.map((championId) => [championId, recommendBuild(battleData, championId, enemies)]));
    game.loadouts[game.sides[side]] = {
      lanes: defaultLanes(picks, positionsOf),
      items: structuredClone(recommended),
      recommended,
      runes: Object.fromEntries(picks.map((championId) => [championId, recommendRunes(battleData, championId)])),
      skins: Object.fromEntries(picks.map((championId) => [championId, 0])),
      ward: 0,
    };
  }
  for (const player of room.players.values()) player.ready = false;
}

function startBattle(room) {
  const game = room.series.current;
  const teams = {};
  for (const side of ['blue', 'red']) {
    const scoreId = game.sides[side];
    const loadout = game.loadouts[scoreId];
    const enemies = game.draft.picks[side === 'blue' ? 'red' : 'blue'];
    teams[side] = {
      name: playerNameForScoreId(room, scoreId),
      lanes: { ...loadout.lanes },
      items: Object.fromEntries(Object.entries(loadout.items)
        .map(([championId, items]) => [championId, recommendBuild(battleData, championId, enemies, items)])),
      runes: { ...loadout.runes },
      runePages: Object.fromEntries(Object.entries(loadout.runes).map(([championId, runes]) => [championId, runePage(battleData, runes)])),
      skins: { ...loadout.skins },
      skinNames: Object.fromEntries(Object.entries(loadout.skins).map(([championId, num]) => [championId, skinName(championId, num)])),
      ward: battleData.wards.find((ward) => ward.id === loadout.ward)?.name ?? 'Mắt Mặc Định',
    };
  }
  const simulate = room.gameMode === 'aram' ? simulateAram : simulateGame;
  const result = simulate(battleData, { ...teams, seed: `${room.code}:${game.number}` });
  game.battle = {
    teams,
    result,
    revealed: 0,
    skipped: new Set(),
    complete: false,
    startedAt: Date.now(),
    minuteMs: battleMinuteMs(result.events.at(-1).minute, room.gameMode),
  };
  room.phase = 'battle';
  for (const player of room.players.values()) player.ready = false;
  scheduleBattleReveal(room);
}

function scheduleBattleReveal(room) {
  clearBattleTimer(room);
  const game = room.series?.current;
  if (!game?.battle || game.battle.complete) return;
  const { events } = game.battle.result;
  const dueAt = (event) => game.battle.startedAt + event.minute * game.battle.minuteMs;
  const now = Date.now();
  let revealed = game.battle.revealed;
  while (revealed < events.length && dueAt(events[revealed]) <= now) revealed += 1;
  if (revealed !== game.battle.revealed) {
    game.battle.revealed = revealed;
    if (revealed >= events.length) {
      completeSeriesGame(room);
      return;
    }
  }
  room.battleTimer = setTimeout(() => {
    if (room.series?.current !== game || room.phase !== 'battle') return;
    scheduleBattleReveal(room);
    broadcastState(room);
  }, Math.max(0, dueAt(events[revealed]) - now));
  room.battleTimer.unref?.();
}

function completeSeriesGame(room) {
  clearBattleTimer(room);
  const series = room.series;
  const game = series.current;
  const { result, teams } = game.battle;
  game.battle.complete = true;
  game.battle.revealed = result.events.length;
  const winnerScoreId = game.sides[result.winner];
  series.wins[winnerScoreId] += 1;
  series.games.push({
    number: game.number,
    sides: { ...game.sides },
    picks: game.draft.picks,
    bans: game.draft.bans,
    teams,
    winner: result.winner,
    duration: result.duration,
    kills: result.kills,
  });
  for (const player of room.players.values()) player.ready = false;

  if (series.wins[winnerScoreId] >= SERIES_WINS_NEEDED) {
    const winnerId = socketIdForScoreId(room, winnerScoreId);
    const winner = room.players.get(winnerId);
    const loserScoreId = game.sides[result.winner === 'blue' ? 'red' : 'blue'];
    const detail = `${room.gameMode === 'aram' ? 'ARAM ' : ''}BO5 ${series.wins[winnerScoreId]}-${series.wins[loserScoreId]}`;
    try {
      recordMatch(room, winner, detail);
    } catch (error) {
      console.error(`Không lưu được điểm BO5 trong phòng ${room.code}:`, error);
    }
    room.phase = 'finished';
    room.winnerId = winnerId;
    room.nextStarterScoreId = winnerScoreId;
    return;
  }
  room.phase = 'intermission';
}

function publicSeries(room, selfId) {
  const series = room.series;
  if (!series) return null;
  const self = room.players.get(selfId);
  const game = series.current;
  const sideFor = (scoreId) => ({
    id: socketIdForScoreId(room, scoreId),
    name: playerNameForScoreId(room, scoreId),
    wins: series.wins[scoreId] ?? 0,
  });
  const publicGame = game && {
    number: game.number,
    blue: sideFor(game.sides.blue),
    red: sideFor(game.sides.red),
    mySide: self ? sideOf(game, self.scoreId) : null,
    draft: {
      bans: game.draft.bans,
      picks: game.draft.picks,
      step: game.draft.step,
      current: currentStep(game.draft),
    },
    loadout: room.phase === 'loadout' && self ? game.loadouts[self.scoreId] ?? null : null,
    aram: game.aram && self ? {
      roll: game.aram.rolls[self.scoreId] ?? [],
      rerolls: game.aram.rerolls[self.scoreId] ?? 0,
      bench: game.aram.bench,
    } : null,
    battle: null,
  };
  if (publicGame && game.battle) {
    const skipped = self && game.battle.skipped.has(self.scoreId);
    const showAll = game.battle.complete || skipped;
    const events = game.battle.result.events;
    const visible = showAll ? events : events.slice(0, game.battle.revealed);
    publicGame.battle = {
      teams: game.battle.teams,
      // The live scoreboard is the state after the latest visible event; events travel without it.
      hud: visible.at(-1)?.hud ?? null,
      events: visible.map(({ hud: _hud, ...event }) => event),
      totalEvents: events.length,
      complete: game.battle.complete,
      skipped: Boolean(skipped),
      result: showAll
        ? { winner: game.battle.result.winner, duration: game.battle.result.duration, kills: game.battle.result.kills }
        : null,
    };
  }
  return {
    bestOf: SERIES_WINS_NEEDED * 2 - 1,
    winsNeeded: SERIES_WINS_NEEDED,
    mode: room.gameMode,
    locked: room.gameMode === 'draft' ? [...fearlessLocked(series.games)] : [],
    current: publicGame,
    games: series.games.map((past) => ({
      number: past.number,
      blue: { name: playerNameForScoreId(room, past.sides.blue), ...past.teams.blue },
      red: { name: playerNameForScoreId(room, past.sides.red), ...past.teams.red },
      bans: past.bans,
      winner: past.winner,
      duration: past.duration,
      kills: past.kills,
    })),
  };
}

function draftRoomFor(socket, ack, phase) {
  const room = rooms.get(socket.data.roomCode);
  const player = room?.players.get(socket.id);
  if (!room || !player) return sendError(ack, 'Bạn không ở trong phòng.');
  if (!teamModes.has(room.gameMode) || !room.series?.current) return sendError(ack, 'Phòng không ở chế độ đấu đội.');
  if (phase && !phase.includes(room.phase)) return sendError(ack, 'Thao tác không hợp lệ ở giai đoạn này.');
  return { room, player, game: room.series.current };
}

const registerSocket = (socket) => {
  socket.on('room:create', ({ name, timerSeconds = 0, gameMode = 'classic', vsBot = null } = {}, ack) => {
    if (socket.data.roomCode) return sendError(ack, 'Bạn đang ở trong một phòng.');
    const playerName = cleanName(name);
    if (!playerName) return sendError(ack, 'Hãy nhập tên hiển thị của bạn.');
    if (!timerDurations.has(timerSeconds)) return sendError(ack, 'Thời gian mỗi lượt không hợp lệ.');
    if (!gameModes.has(gameMode)) return sendError(ack, 'Chế độ chơi không hợp lệ.');
    if (vsBot && !isBotLevel(vsBot)) return sendError(ack, 'Độ khó của máy không hợp lệ.');

    const scoreId = normalizePlayerName(playerName);
    const room = {
      code: makeRoomCode(),
      players: new Map([[socket.id, { name: playerName, scoreId, ready: false, targetId: null, lastChatAt: 0, token: randomUUID() }]]),
      scores: new Map([[scoreId, { id: scoreId, name: playerName, score: 0 }]]),
      matchHistory: [],
      phase: 'lobby',
      gameMode,
      nextStarterScoreId: scoreId,
      sharedTargetId: null,
      sharedModeHint: null,
      revealedSkillHints: [],
      revealedEmojiCount: 0,
      abilityColorRevealed: false,
      hintNextAt: gameMode === 'ability' ? 6 : gameMode === 'emoji' ? 3 : 7,
      pendingHintId: null,
      pendingGuessId: null,
      starting: false,
      timerSeconds,
      turnExpiresAt: null,
      turnTimer: null,
      turnPlayerId: null,
      winnerId: null,
      log: [],
      chatMessages: [],
      expiryTimer: null,
      series: null,
      battleTimer: null,
      tft: null,
      tftTimer: null,
      bots: new Map(),
    };
    rooms.set(room.code, room);
    socket.data.roomCode = room.code;
    socket.join(room.code);
    if (vsBot) addBot(room, vsBot);
    ack?.({ ok: true, room: publicState(room, socket.id), token: room.players.get(socket.id).token });
  });

  socket.on('room:join', ({ name, code, token } = {}, ack) => {
    if (socket.data.roomCode) return sendError(ack, 'Bạn đang ở trong một phòng.');
    const playerName = cleanName(name);
    const roomCode = typeof code === 'string' ? code.trim().toUpperCase() : '';
    if (!playerName) return sendError(ack, 'Hãy nhập tên hiển thị của bạn.');
    const room = rooms.get(roomCode);
    if (!room) return sendError(ack, 'Không tìm thấy phòng. Hãy kiểm tra lại mã.');
    const returning = typeof token === 'string' && token
      ? [...room.players.entries()].find(([, player]) => player.token === token)
      : null;
    if (returning) {
      const [oldId, player] = returning;
      if (oldId !== socket.id) {
        const oldSocket = io.sockets.sockets.get(oldId);
        if (oldSocket) {
          oldSocket.data.roomCode = null;
          oldSocket.leave(room.code);
          oldSocket.disconnect(true);
        }
        rekeyPlayer(room, oldId, socket.id);
      }
      socket.data.roomCode = room.code;
      socket.join(room.code);
      ack?.({ ok: true, room: publicState(room, socket.id), token: player.token });
      broadcastState(room);
      return;
    }
    if (room.players.size >= maxPlayers(room)) return sendError(ack, `Phòng đã đủ ${maxPlayers(room)} người chơi.`);
    if (room.gameMode === 'tftrich' && room.phase === 'tft') return sendError(ack, 'Ván đang diễn ra, hãy đợi ván sau.');
    const scoreId = normalizePlayerName(playerName);
    if ([...room.players.values()].some((player) => player.scoreId === scoreId)) {
      return sendError(ack, 'Hai người chơi cần có tên khác nhau.');
    }
    clearRoomExpiry(room);
    room.players.set(socket.id, { name: playerName, scoreId, ready: false, targetId: null, lastChatAt: 0, token: randomUUID() });
    room.scores.set(scoreId, { id: scoreId, name: playerName, score: 0 });
    if (room.players.size === 2) syncMatchup(room);
    socket.data.roomCode = room.code;
    socket.join(room.code);
    ack?.({ ok: true, room: publicState(room, socket.id), token: room.players.get(socket.id).token });
    broadcastState(room);
  });

  socket.on('room:mode', ({ gameMode } = {}, ack) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || !room.players.has(socket.id)) return sendError(ack, 'Bạn không ở trong phòng.');
    if (room.phase !== 'lobby' || room.starting) {
      return sendError(ack, 'Chỉ có thể đổi chế độ chơi khi phòng đang chờ.');
    }
    if (!gameModes.has(gameMode)) return sendError(ack, 'Chế độ chơi không hợp lệ.');
    if (room.gameMode === gameMode) return ack?.({ ok: true });
    if (gameMode !== 'tftrich' && room.players.size > 2) return sendError(ack, 'Phòng đang có hơn 2 người, chỉ chơi được TFT Rich.');

    room.gameMode = gameMode;
    resetMatch(room);
    if (room.players.size === 2) syncMatchup(room);
    ack?.({ ok: true });
    broadcastState(room);
  });

  socket.on('room:chat:send', ({ text } = {}, ack) => {
    const room = rooms.get(socket.data.roomCode);
    const player = room?.players.get(socket.id);
    if (!room || !player) return sendError(ack, 'Bạn không ở trong phòng chat này.');
    if (typeof text !== 'string') return sendError(ack, 'Tin nhắn không hợp lệ.');
    const messageText = text.trim();
    if (!messageText) return sendError(ack, 'Hãy nhập nội dung tin nhắn.');
    if (messageText.length > 500) return sendError(ack, 'Tin nhắn tối đa 500 ký tự.');

    const now = Date.now();
    if (now - player.lastChatAt < 700) return sendError(ack, 'Hãy chờ một chút trước khi gửi tiếp.');
    player.lastChatAt = now;
    const message = {
      id: randomUUID(),
      playerId: socket.id,
      playerName: player.name,
      text: messageText,
      createdAt: now,
    };
    room.chatMessages.push(message);
    if (room.chatMessages.length > 100) room.chatMessages.splice(0, room.chatMessages.length - 100);

    ack?.({ ok: true });
    io.to(room.code).emit('room:chat-message', message);
  });

  socket.on('room:choose', ({ championId } = {}, ack) => {
    const room = rooms.get(socket.data.roomCode);
    const player = room?.players.get(socket.id);
    if (!room || !player || room.phase !== 'lobby') return sendError(ack, 'Phòng không ở trạng thái chọn tướng.');
    if (room.gameMode !== 'classic') return sendError(ack, 'Mode này dùng một tướng ngẫu nhiên chung, không cần chọn tướng bí mật.');
    if (!championById.has(championId)) return sendError(ack, 'Không tìm thấy vị tướng này.');
    player.targetId = championId;
    player.ready = false;
    ack?.({ ok: true });
    broadcastState(room);
  });

  socket.on('draft:select', ({ championId } = {}, ack) => {
    const context = draftRoomFor(socket, ack, ['drafting']);
    if (!context) return;
    const { room, player, game } = context;
    if (!championById.has(championId)) return sendError(ack, 'Không tìm thấy vị tướng này.');
    const side = sideOf(game, player.scoreId);
    try {
      applyDraftAction(game.draft, side, championId, room.series.games);
    } catch (error) {
      return sendError(ack, error.message);
    }
    if (isDraftComplete(game.draft)) finishDraft(room);
    else startDraftTurn(room);
    ack?.({ ok: true });
    broadcastState(room);
  });

  socket.on('aram:reroll', ({ slot } = {}, ack) => {
    const context = draftRoomFor(socket, ack, ['aramPick']);
    if (!context) return;
    const { room, player, game } = context;
    const roll = game.aram.rolls[player.scoreId];
    if (!Number.isInteger(slot) || slot < 0 || slot >= roll.length) return sendError(ack, 'Ô tướng không hợp lệ.');
    if (game.aram.rerolls[player.scoreId] <= 0) return sendError(ack, 'Bạn đã hết lượt đổi tướng.');
    const taken = aramTaken(game);
    const pool = champions.filter((champion) => !taken.has(champion.id));
    if (!pool.length) return sendError(ack, 'Không còn tướng để đổi.');
    game.aram.bench.push(roll[slot]);
    roll[slot] = pool[randomInt(pool.length)].id;
    game.aram.rerolls[player.scoreId] -= 1;
    player.ready = false;
    ack?.({ ok: true });
    broadcastState(room);
  });

  socket.on('aram:swap', ({ slot, championId } = {}, ack) => {
    const context = draftRoomFor(socket, ack, ['aramPick']);
    if (!context) return;
    const { room, player, game } = context;
    const roll = game.aram.rolls[player.scoreId];
    const benchIndex = game.aram.bench.indexOf(championId);
    if (!Number.isInteger(slot) || slot < 0 || slot >= roll.length) return sendError(ack, 'Ô tướng không hợp lệ.');
    if (benchIndex < 0) return sendError(ack, 'Tướng này không còn trên ghế dự bị.');
    game.aram.bench[benchIndex] = roll[slot];
    roll[slot] = championId;
    player.ready = false;
    ack?.({ ok: true });
    broadcastState(room);
  });

  socket.on('draft:loadout', ({ lanes, items, runes, skins, ward } = {}, ack) => {
    const context = draftRoomFor(socket, ack, ['loadout']);
    if (!context) return;
    const { room, player, game } = context;
    const picks = game.draft.picks[sideOf(game, player.scoreId)];
    if (!validateLanes(lanes, picks)) return sendError(ack, 'Mỗi vị trí cần một tướng khác nhau trong đội của bạn.');
    if (!items || typeof items !== 'object' || picks.some((championId) => !Array.isArray(items[championId]))) {
      return sendError(ack, 'Thiếu trang bị cho tướng trong đội.');
    }
    const cleanItems = {};
    for (const championId of picks) {
      const build = items[championId].map((id) => (typeof id === 'string' && id ? id : null));
      const error = validateBuild(battleData, build);
      if (error) return sendError(ack, `${championById.get(championId).name}: ${error}`);
      cleanItems[championId] = build;
    }
    const previous = game.loadouts[player.scoreId];
    const cleanRunes = {};
    const cleanSkins = {};
    for (const championId of picks) {
      const page = runes?.[championId] ?? previous.runes[championId];
      const runeError = validateRunes(battleData, page);
      if (runeError) return sendError(ack, `${championById.get(championId).name}: ${runeError}`);
      cleanRunes[championId] = { keystone: page.keystone, secondary: page.secondary };
      const skin = Number(skins?.[championId] ?? previous.skins[championId] ?? 0);
      if (!(battleData.skins[championId] ?? []).some((entry) => entry.num === skin)) return sendError(ack, `${championById.get(championId).name}: trang phục không hợp lệ.`);
      cleanSkins[championId] = skin;
    }
    const wardId = Number(ward ?? previous.ward ?? 0);
    if (!battleData.wards.some((entry) => entry.id === wardId)) return sendError(ack, 'Mẫu mắt không hợp lệ.');
    game.loadouts[player.scoreId] = {
      lanes: Object.fromEntries(LANES.map((lane) => [lane, lanes[lane]])),
      items: cleanItems,
      recommended: previous.recommended,
      runes: cleanRunes,
      skins: cleanSkins,
      ward: wardId,
    };
    const wasReady = player.ready;
    player.ready = false;
    ack?.({ ok: true });
    if (wasReady) broadcastState(room);
    else socket.emit('room:state', publicState(room, socket.id));
  });

  socket.on('draft:ready', (_payload, ack) => {
    const context = draftRoomFor(socket, ack, ['aramPick', 'loadout', 'intermission']);
    if (!context) return;
    const { room, player } = context;
    if (room.players.size !== 2) return sendError(ack, 'Đối thủ đã rời phòng.');
    player.ready = !player.ready;
    if ([...room.players.values()].every((candidate) => candidate.ready)) {
      if (room.phase === 'aramPick') {
        finishAramPick(room);
      } else if (room.phase === 'loadout') {
        startBattle(room);
      } else {
        // The loser of the previous game takes blue side (first pick).
        const last = room.series.games.at(-1);
        startSeriesGame(room, last.sides[last.winner === 'blue' ? 'red' : 'blue']);
      }
    }
    ack?.({ ok: true });
    broadcastState(room);
  });

  socket.on('room:ready', async (_payload, ack) => {
    const room = rooms.get(socket.data.roomCode);
    const player = room?.players.get(socket.id);
    if (!room || !player || room.phase !== 'lobby') return sendError(ack, 'Phòng không ở trạng thái chờ.');
    if (room.starting) return sendError(ack, 'Đang chuẩn bị ván đấu. Hãy chờ một chút.');
    if (!enoughPlayers(room)) return sendError(ack, 'Đang chờ người chơi thứ hai.');
    if (isTftMode(room.gameMode)) {
      player.ready = !player.ready;
      // bots are always ready in a TFT Rich lobby: the game starts when every human is
      const readyNow = [...room.players.entries()].every(([id, candidate]) => candidate.ready || (room.gameMode === 'tftrich' && room.bots.has(id)));
      if (readyNow) tftStart(room);
      ack?.({ ok: true });
      broadcastState(room);
      return;
    }
    if (teamModes.has(room.gameMode)) {
      player.ready = !player.ready;
      if ([...room.players.values()].every((candidate) => candidate.ready)) {
        room.log = [];
        startSeries(room);
      }
      ack?.({ ok: true });
      broadcastState(room);
      return;
    }
    if (room.gameMode === 'classic' && !player.targetId) return sendError(ack, 'Hãy chọn tướng bí mật trước.');
    player.ready = !player.ready;

    if ([...room.players.values()].every((candidate) => candidate.ready)) {
      if (room.gameMode !== 'classic') {
        room.starting = true;
        const sharedTarget = champions[randomInt(champions.length)];
        let sharedModeHint;
        try {
          sharedModeHint = await getModeHint(sharedTarget.id, room.gameMode);
        } catch (error) {
          console.error(`Không tải được gợi ý mode ${room.gameMode} trong phòng ${room.code}:`, error);
          room.starting = false;
          if (room.players.get(socket.id) === player) player.ready = false;
          sendError(ack, 'Không tải được dữ liệu gợi ý. Hãy thử bắt đầu lại sau ít phút.');
          broadcastState(room);
          return;
        }

        if (rooms.get(room.code) !== room || room.phase !== 'lobby' || room.players.size !== 2
          || ![...room.players.values()].every((candidate) => candidate.ready)) {
          room.starting = false;
          return sendError(ack, 'Trạng thái phòng đã thay đổi. Hãy thử sẵn sàng lại.');
        }
        room.sharedTargetId = sharedTarget.id;
        room.sharedModeHint = sharedModeHint;
        room.revealedSkillHints = sharedModeHint?.kind === 'ability'
          ? [...sharedModeHint.abilities]
          : [];
        room.revealedEmojiCount = sharedModeHint?.kind === 'emoji' ? 1 : 0;
        room.abilityColorRevealed = false;
        room.hintNextAt = room.gameMode === 'ability' ? 6 : room.gameMode === 'emoji' ? 3 : 7;
        room.pendingHintId = null;
        room.starting = false;
      }

      room.phase = 'playing';
      room.log = [];
      const firstPlayerId = [...room.players.entries()]
        .find(([, candidate]) => candidate.scoreId === room.nextStarterScoreId)?.[0]
        ?? room.players.keys().next().value;
      startTurn(room, firstPlayerId);
    }

    ack?.({ ok: true });
    broadcastState(room);
  });

  socket.on('room:hint', async (_payload, ack) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.phase !== 'playing') return sendError(ack, 'Ván chơi chưa bắt đầu.');
    if (room.gameMode === 'classic') return sendError(ack, 'Mode Cổ điển không có gợi ý kỹ năng.');
    if (room.pendingGuessId) return sendError(ack, 'Đang xử lý lượt đoán. Hãy chờ một chút.');
    if (room.pendingHintId) return sendError(ack, 'Đang tải gợi ý. Hãy chờ một chút.');

    const wrongGuessCount = room.log.filter((entry) => entry.championId && !entry.isCorrect).length;
    if (wrongGuessCount < room.hintNextAt) {
      return sendError(ack, `Cần thêm ${room.hintNextAt - wrongGuessCount} lượt đoán sai để mở gợi ý.`);
    }
    if (room.gameMode === 'ability') {
      if (room.abilityColorRevealed) return sendError(ack, 'Màu kỹ năng đã được mở.');
      room.abilityColorRevealed = true;
      ack?.({ ok: true });
      broadcastState(room);
      return;
    }
    if (room.gameMode === 'emoji') {
      if (room.revealedEmojiCount >= room.sharedModeHint.emojis.length) {
        return sendError(ack, 'Đã mở đủ emoji.');
      }
      room.revealedEmojiCount += 1;
      room.hintNextAt = wrongGuessCount + 3;
      ack?.({ ok: true });
      broadcastState(room);
      return;
    }
    if (room.revealedSkillHints.length >= 4) return sendError(ack, 'Đã mở đủ bốn kỹ năng.');

    const champion = championById.get(room.sharedTargetId);
    if (!champion) return sendError(ack, 'Không tìm thấy đáp án của ván đấu.');

    const hintRequestId = randomUUID();
    room.pendingHintId = hintRequestId;
    let abilities;
    try {
      abilities = await getAbilityModeHint(champion);
    } catch (error) {
      console.error(`Không tải được gợi ý kỹ năng trong phòng ${room.code}:`, error);
      if (room.pendingHintId === hintRequestId) room.pendingHintId = null;
      return sendError(ack, 'Không tải được kỹ năng. Hãy thử lại sau ít phút.');
    }

    if (rooms.get(room.code) !== room || room.phase !== 'playing' || room.pendingHintId !== hintRequestId) {
      if (room.pendingHintId === hintRequestId) room.pendingHintId = null;
      return sendError(ack, 'Ván chơi đã thay đổi. Hãy thử lại.');
    }

    const nextAbility = abilities[room.revealedSkillHints.length];
    if (!nextAbility) {
      room.pendingHintId = null;
      return sendError(ack, 'Không còn kỹ năng nào để gợi ý.');
    }
    room.revealedSkillHints.push(nextAbility);
    room.hintNextAt = room.log.filter((entry) => entry.championId && !entry.isCorrect).length + 6;
    room.pendingHintId = null;
    ack?.({ ok: true });
    broadcastState(room);
  });

  socket.on('room:guess', async ({ championId } = {}, ack) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.phase !== 'playing') return sendError(ack, 'Ván chơi chưa bắt đầu.');
    if (room.turnPlayerId !== socket.id) return sendError(ack, 'Chưa đến lượt của bạn.');
    if (room.pendingGuessId) return sendError(ack, 'Đang xử lý lượt đoán. Hãy chờ một chút.');
    if (!championById.has(championId)) return sendError(ack, 'Không tìm thấy vị tướng này.');
    if (room.log.some((entry) => entry.championId === championId)) {
      return sendError(ack, 'Vị tướng này đã được đoán trong ván đấu.');
    }

    const opponent = [...room.players.entries()].find(([id]) => id !== socket.id);
    if (!opponent) return sendError(ack, 'Không tìm thấy đối thủ trong phòng.');
    const [opponentId, opponentPlayer] = opponent;
    const targetId = room.gameMode === 'classic' ? opponentPlayer.targetId : room.sharedTargetId;
    if (!targetId) return sendError(ack, 'Chưa có đáp án cho ván đấu này.');
    const guessRequestId = randomUUID();
    room.pendingGuessId = guessRequestId;
    let clues = [];
    if (room.gameMode === 'classic' || room.gameMode === 'random') {
      let guess;
      let target;
      try {
        [guess, target] = await Promise.all([
          getChampionDetails(championId),
          getChampionDetails(targetId),
        ]);
      } catch (error) {
        console.error(`Không tải được dữ liệu lượt đoán trong phòng ${room.code}:`, error);
        if (room.pendingGuessId === guessRequestId) room.pendingGuessId = null;
        return sendError(ack, 'Không tải được dữ liệu tướng. Hãy thử lại sau ít phút.');
      }
      clues = buildClues(guess, target);
    }
    if (rooms.get(room.code) !== room || room.phase !== 'playing' || room.turnPlayerId !== socket.id
      || room.pendingGuessId !== guessRequestId) {
      if (room.pendingGuessId === guessRequestId) room.pendingGuessId = null;
      return sendError(ack, 'Lượt chơi đã thay đổi. Hãy kiểm tra lại lượt của bạn.');
    }

    room.pendingGuessId = null;
    const isCorrect = championId === targetId;
    const player = room.players.get(socket.id);
    room.log.push({
      playerId: socket.id,
      playerName: player.name,
      championId,
      championName: championById.get(championId).name,
      clues,
      isCorrect,
    });

    if (isCorrect) {
      try {
        recordMatch(room, player);
      } catch (error) {
        room.log.pop();
        console.error(`Không lưu được điểm trận đấu trong phòng ${room.code}:`, error);
        return sendError(ack, 'Không lưu được điểm trận đấu. Hãy thử lại.');
      }
      clearTurnTimer(room);
      room.phase = 'finished';
      room.winnerId = socket.id;
      room.nextStarterScoreId = player.scoreId;
      room.turnPlayerId = null;
    } else {
      startTurn(room, opponentId);
    }

    ack?.({ ok: true });
    broadcastState(room);
  });

  socket.on('tft:act', (action, ack) => {
    const room = rooms.get(socket.data.roomCode);
    const player = room?.players.get(socket.id);
    if (!room || !player || !isTftMode(room.gameMode) || !room.tft || room.phase !== 'tft') return sendError(ack, 'Chưa có ván đang chạy.');
    const tft = room.tft;
    let result;
    if (tft.stage === 'init') {
      if (action?.type !== 'pick') return sendError(ack, 'Hãy chọn tướng khởi đầu trước.');
      result = pickInit(tft, player.scoreId, Number(action.slot) - 1);
      if (result.ok) tftAfterPick(room, result);
    } else {
      result = tftAct(tft, player.scoreId, action);
      if (result.ok && action?.type === 'ready'
        && aliveIds(tft).every((scoreId) => tft.players[scoreId].ready) && enoughPlayers(room)) {
        tftEndPlan(room);
      }
    }
    if (!result.ok) return sendError(ack, result.error);
    // The ack carries the fresh state so the actor sees the change at once; only the peer needs a broadcast.
    ack?.({ ok: true, message: result.message, extra: result.extra, room: publicState(room, socket.id) });
    broadcastState(room, socket.id);
  });

  socket.on('room:bot:add', ({ level } = {}, ack) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room?.players.has(socket.id)) return sendError(ack, 'Bạn không ở trong phòng.');
    if (room.gameMode !== 'tftrich') return sendError(ack, 'Chỉ TFT Rich mới thêm được nhiều máy.');
    if (room.phase !== 'lobby') return sendError(ack, 'Chỉ thêm máy khi phòng đang chờ.');
    if (!isBotLevel(level)) return sendError(ack, 'Độ khó của máy không hợp lệ (easy, normal, hard).');
    if (room.players.size >= MAX_LOBBY) return sendError(ack, `Phòng đã đủ ${MAX_LOBBY} người chơi.`);
    addBot(room, level);
    ack?.({ ok: true });
    broadcastState(room);
  });

  socket.on('room:bot:remove', (_payload, ack) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room?.players.has(socket.id)) return sendError(ack, 'Bạn không ở trong phòng.');
    if (room.phase !== 'lobby') return sendError(ack, 'Chỉ bỏ máy khi phòng đang chờ.');
    const id = [...room.bots.keys()].at(-1);
    if (!id) return sendError(ack, 'Phòng không có máy.');
    clearInterval(room.bots.get(id).timer);
    room.bots.delete(id);
    room.players.delete(id);
    ack?.({ ok: true });
    broadcastState(room);
  });

  socket.on('room:rematch', (_payload, ack) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || !enoughPlayers(room)) return sendError(ack, 'Cần có đủ hai người để chơi lại.');
    resetMatch(room);
    ack?.({ ok: true });
    broadcastState(room);
  });

  socket.on('room:leave', (_payload, ack) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room?.players.has(socket.id)) return sendError(ack, 'Bạn không ở trong phòng này.');
    removePlayerFromRoom(socket);
    ack?.({ ok: true });
  });

  socket.on('disconnect', () => {
    holdDisconnectedPlayer(socket);
  });
};

io.on('connection', registerSocket);

// ---------- Computer opponent ----------

const BOT_HEAD_START_MS = 12000;

// The bot owns a stand-in socket wired to the very same handlers, so everything it does goes
// through the normal validation and broadcasts. It never touches the network.
function addBot(room, level) {
  const handlers = new Map();
  const socket = {
    id: `bot-${randomUUID()}`,
    data: { roomCode: null },
    join() {}, leave() {}, emit() {}, disconnect() {},
    on: (event, handler) => handlers.set(event, handler),
  };
  registerSocket(socket);
  const taken = new Set([...room.players.values()].map((player) => player.scoreId));
  let name = botName(level);
  for (let index = 2; taken.has(normalizePlayerName(name)); index += 1) name = `${botName(level)} ${index}`;
  // registered before joining so the room already knows this player is a bot
  const bot = { id: socket.id, level, handlers, nextAt: Date.now() + 1500, busy: false, memo: {}, memoRound: null, loadoutGame: null };
  room.bots.set(socket.id, bot);
  handlers.get('room:join')({ name, code: room.code }, () => {});
  if (!room.players.has(socket.id)) return void room.bots.delete(socket.id);
  const rand = () => randomInt(1_000_000_000) / 1_000_000_000;
  bot.rand = rand;
  bot.timer = setInterval(() => botTick(room, bot), 600);
  bot.timer.unref?.();
}

const championPower = (id) => {
  const ratings = battleData.champions[id]?.ratings ?? {};
  const sum = (ratings.damage ?? 2) * 1.2 + (ratings.toughness ?? 2) + (ratings.control ?? 2) * 0.8 + (ratings.mobility ?? 2) * 0.6 + (ratings.utility ?? 2) * 0.6;
  return sum * (battleData.balance?.[id] ?? 1);
};

async function botTick(room, bot) {
  if (rooms.get(room.code) !== room || !room.players.has(bot.id)) {
    clearInterval(bot.timer);
    return;
  }
  if (bot.busy || Date.now() < bot.nextAt || !enoughPlayers(room)) return;
  bot.busy = true;
  try {
    const kind = await botAct(room, bot);
    if (kind) bot.nextAt = Date.now() + (kind === 'think' ? thinkDelay(bot.level, bot.rand) : actionDelay(bot.level, bot.rand));
  } catch (error) {
    console.error(`Máy gặp lỗi trong phòng ${room.code}:`, error);
    bot.nextAt = Date.now() + 5000;
  } finally {
    bot.busy = false;
  }
}

async function botAct(room, bot) {
  const me = room.players.get(bot.id);
  const call = (event, payload) => new Promise((resolve) => bot.handlers.get(event)(payload, resolve));
  const { level, rand } = bot;

  if (room.phase === 'lobby') {
    if (me.ready || room.starting || room.gameMode === 'tftrich') return false;
    if (room.gameMode === 'classic' && !me.targetId) {
      await call('room:choose', { championId: champions[randomInt(champions.length)].id });
      return 'act';
    }
    await call('room:ready');
    return 'act';
  }

  if (room.phase === 'playing') {
    if (room.turnPlayerId !== bot.id || room.pendingGuessId || room.pendingHintId) return false;
    const guessed = new Set(room.log.filter((entry) => entry.championId).map((entry) => entry.championId));
    const candidates = champions.map((champion) => champion.id).filter((id) => !guessed.has(id));
    const clueMode = room.gameMode === 'classic' || room.gameMode === 'random';
    const entries = clueMode
      ? room.log.filter((entry) => entry.championId && entry.clues?.length && (room.gameMode !== 'classic' || entry.playerId === bot.id))
      : [];
    const championId = chooseGuess({
      level, mode: room.gameMode, candidates, rand, entries,
      metaOf: (id) => championMetadataById.get(id),
      buildClues,
      targetId: room.sharedTargetId,
      wrongGuesses: room.log.filter((entry) => entry.championId && !entry.isCorrect).length,
      revealed: room.revealedEmojiCount,
    });
    if (!championId) return false;
    await call('room:guess', { championId });
    return 'think';
  }

  const game = room.series?.current;
  if (room.phase === 'drafting' && game) {
    if (room.turnPlayerId !== bot.id) return false;
    const step = currentStep(game.draft);
    const unavailable = unavailableChampions(game.draft, room.series.games);
    const championId = chooseDraft({
      level, action: step.action, rand, power: championPower,
      available: champions.map((champion) => champion.id).filter((id) => !unavailable.has(id)),
      ownPicks: game.draft.picks[step.side],
      positionsOf: (id) => championMetadataById.get(id)?.positions ?? [],
    });
    await call('draft:select', { championId });
    return 'think';
  }

  if (room.phase === 'aramPick' && game?.aram) {
    if (me.ready) return false;
    const slot = chooseAramReroll({
      level, roll: game.aram.rolls[me.scoreId], rerollsLeft: game.aram.rerolls[me.scoreId], power: championPower,
    });
    if (slot !== null) {
      await call('aram:reroll', { slot });
      return 'act';
    }
    await call('draft:ready');
    return 'act';
  }

  if (room.phase === 'loadout' && game) {
    if (bot.loadoutGame !== game.number) {
      bot.loadoutGame = game.number;
      const picks = game.draft.picks[sideOf(game, me.scoreId)];
      const payload = chooseLoadout({ level, picks, loadout: game.loadouts[me.scoreId], items: battleData.items, rand });
      if (payload) {
        await call('draft:loadout', payload);
        return 'act';
      }
    }
    if (!me.ready) {
      await call('draft:ready');
      return 'think';
    }
    return false;
  }

  if (room.phase === 'intermission') {
    if (me.ready) return false;
    await call('draft:ready');
    return 'act';
  }

  if (room.phase === 'tft' && room.tft) {
    const tft = room.tft;
    if (tft.stage === 'init') {
      if (initPicker(tft) !== me.scoreId) return false;
      await call('tft:act', { type: 'pick', slot: chooseTftInit(tft, level, rand) });
      return 'think';
    }
    if (tft.stage !== 'plan' || tft.players[me.scoreId].out) return false;
    if (bot.memoRound !== tft.round) {
      bot.memoRound = tft.round;
      bot.memo = {};
      bot.holdUntil = Date.now() + BOT_HEAD_START_MS;
    }
    if (tft.players[me.scoreId].ready) return false;
    // Humans shop first: bots wait a few seconds, unless every living human has already pressed ready.
    bot.memo.botIds = [...room.bots.keys()].map((id) => room.players.get(id)?.scoreId);
    const humansShopping = aliveIds(tft).some((scoreId) => !bot.memo.botIds.includes(scoreId) && !tft.players[scoreId].ready);
    if (humansShopping && Date.now() < bot.holdUntil) return false;
    const action = chooseTftAction(tft, me.scoreId, level, rand, bot.memo);
    if (action) {
      const result = await call('tft:act', action);
      if (!result?.ok) bot.memo.actions = (bot.memo.actions ?? 0) + 5;
      return 'act';
    }
    await call('tft:act', { type: 'ready' });
    return 'think';
  }
  return false;
}

async function loadChampions() {
  const catalogue = JSON.parse(await readFile(new URL('./data/champions.json', import.meta.url), 'utf8'));
  if (!catalogue.version || !Array.isArray(catalogue.champions) || catalogue.champions.length < 150) {
    throw new Error('Tệp data/champions.json thiếu hoặc không đầy đủ.');
  }

  dataDragonVersion = catalogue.version;
  champions = catalogue.champions.map((entry) => ({
    id: entry.id,
    name: entry.name,
    title: entry.title,
    tags: entry.tags,
  }));
  championById = new Map(champions.map((champion) => [champion.id, champion]));
  championMetadataById = new Map(catalogue.champions.map((entry) => [entry.id, entry.metadata]));
  const combat = JSON.parse(await readFile(new URL('./data/combat.json', import.meta.url), 'utf8'));
  if (champions.some((champion) => !combat.champions?.[champion.id])) {
    throw new Error('Tệp data/combat.json thiếu dữ liệu chiến đấu của một số tướng. Hãy chạy npm run sync:combat.');
  }
  const cosmetics = JSON.parse(await readFile(new URL('./data/cosmetics.json', import.meta.url), 'utf8'));
  let balance = {};
  try {
    balance = JSON.parse(await readFile(new URL('./data/champion-balance.json', import.meta.url), 'utf8'));
  } catch {
    console.warn('Chưa có data/champion-balance.json, các tướng dùng sức mạnh gốc (chạy npm run balance để tạo).');
  }
  battleData = createBattleData(combat, { cosmetics, balance });
  tftSet = buildSet(catalogue.champions, JSON.parse(await readFile(new URL('./data/tft-set.json', import.meta.url), 'utf8')), combat.items);
  if (championById.size !== champions.length || championMetadataById.size !== champions.length) {
    throw new Error('Tệp dữ liệu tướng có mã trùng lặp hoặc thiếu manh mối.');
  }
}

const port = Number(process.env.PORT) || 3000;
try {
  await loadChampions();
  httpServer.listen(port, () => {
    console.log(`Rift Riddle is ready at http://localhost:${port} (Data Dragon ${dataDragonVersion})`);
  });
} catch (error) {
  console.error('Không thể đọc dữ liệu tướng đi kèm dự án:', error);
  process.exitCode = 1;
}
