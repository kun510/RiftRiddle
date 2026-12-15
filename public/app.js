import { createTerminal } from './terminal.js';

const socket = window.io();
const homeScreen = document.querySelector('#home-screen');
const roomScreen = document.querySelector('#room-screen');
const nameInput = document.querySelector('#player-name');
const codeInput = document.querySelector('#room-code');
const homeError = document.querySelector('#home-error');
const toast = document.querySelector('#toast');
const timerEnabledInput = document.querySelector('#timer-enabled');
const timerDurationInput = document.querySelector('#timer-duration');
const gameModeInput = document.querySelector('#game-mode');
const gameModeLabels = {
  classic: 'Cổ điển',
  random: 'Ngẫu nhiên',
  emoji: 'Emoji',
  splash: 'Splash',
  ability: 'Kỹ năng',
  draft: 'Đấu đội BO5',
  aram: 'ARAM BO5',
  tft: 'Terminal',
  tftrich: 'Terminal Rich',
};
const clueStatusIndicators = {
  correct: ['✓', 'Đúng'],
  wrong: ['✗', 'Sai'],
  partial: ['?', 'Gần đúng'],
  unknown: ['?', 'Chưa rõ'],
  higher: ['↑', 'Mục tiêu có năm ra mắt cao hơn'],
  lower: ['↓', 'Mục tiêu có năm ra mắt thấp hơn'],
};
let champions = [];
let championById = new Map();
let items = [];
let itemById = new Map();
let roomState = null;
let toastTimer;
let timerInterval;
let reconnectingRoom = false;
let roomJoinPending = false;
let reconnectAttempts = 0;
let reconnectRetryTimer;
let roomJoinAttempt = 0;
const SESSION_KEY = 'riftRiddleSession';
let rejoinToken = null;

function saveSession(room, name, token) {
  if (token) rejoinToken = token;
  if (!rejoinToken) return;
  try { sessionStorage.setItem(SESSION_KEY, JSON.stringify({ code: room.code, name, token: rejoinToken })); } catch {}
}

function clearSession() {
  rejoinToken = null;
  try { sessionStorage.removeItem(SESSION_KEY); } catch {}
}

function loadSession() {
  try { return JSON.parse(sessionStorage.getItem(SESSION_KEY)); } catch { return null; }
}

const escapeHtml = (value) =>
  String(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character]);

function showToast(message) {
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 2200);
}

function showHomeError(message = '') {
  homeError.textContent = message;
}

function getName() {
  return nameInput.value.trim();
}

function emitWithAck(eventName, payload, onSuccess) {
  socket.emit(eventName, payload, (response) => {
    if (!response?.ok) {
      if (!roomState) showHomeError(response?.error ?? 'Đã xảy ra lỗi, hãy thử lại.');
      else showToast(response?.error ?? 'Đã xảy ra lỗi, hãy thử lại.');
      return;
    }
    if (!roomState) showHomeError();
    onSuccess?.(response);
  });
}

function enterRoom(room) {
  roomJoinAttempt += 1;
  reconnectingRoom = false;
  roomJoinPending = false;
  reconnectAttempts = 0;
  clearTimeout(reconnectRetryTimer);
  reconnectRetryTimer = null;
  roomState = room;
  showHomeError();
  homeScreen.classList.add('hidden');
  roomScreen.classList.remove('hidden');
  renderRoom();
}

function returnToHome(code, name) {
  clearSession();
  terminal.hide();
  roomJoinAttempt += 1;
  clearTimeout(reconnectRetryTimer);
  reconnectRetryTimer = null;
  reconnectingRoom = false;
  roomJoinPending = false;
  reconnectAttempts = 0;
  clearInterval(timerInterval);
  timerInterval = null;
  roomState = null;
  nameInput.value = name;
  codeInput.value = code;
  homeScreen.classList.remove('hidden');
  roomScreen.classList.add('hidden');
  showHomeError();
}

function reconnectToRoom() {
  if (!reconnectingRoom || !roomState || !socket.connected || roomJoinPending) return;
  clearTimeout(reconnectRetryTimer);
  reconnectRetryTimer = null;
  const self = roomState.players.find((player) => player.isSelf);
  if (!self) {
    const code = roomState.code;
    returnToHome(code, nameInput.value);
    return showHomeError('Không tìm thấy thông tin để kết nối lại phòng. Hãy vào lại bằng mã phòng.');
  }

  roomJoinPending = true;
  const code = roomState.code;
  const attempt = ++roomJoinAttempt;
  socket.timeout(5000).emit('room:join', { name: self.name, code, token: rejoinToken }, (error, response) => {
    if (attempt !== roomJoinAttempt) return;
    roomJoinPending = false;
    if (!error && response?.ok) {
      enterRoom(response.room);
      saveSession(response.room, self.name, response.token);
      showToast('Đã kết nối lại phòng.');
      return;
    }

    if (reconnectAttempts < 10 && (error || response?.error === 'Phòng đã đủ 2 người chơi.')) {
      reconnectAttempts += 1;
      reconnectRetryTimer = setTimeout(() => {
        reconnectRetryTimer = null;
        reconnectToRoom();
      }, 500);
      return;
    }

    returnToHome(code, self.name);
    showHomeError(response?.error ?? 'Không thể kết nối lại phòng. Hãy thử vào lại bằng mã phòng.');
  });
}

document.querySelector('#create-room').addEventListener('click', () => {
  showHomeError();
  const timerSeconds = timerEnabledInput.checked ? Number(timerDurationInput.value) : 0;
  emitWithAck('room:create', {
    name: getName(),
    timerSeconds,
    gameMode: gameModeInput.value,
    vsBot: document.querySelector('#bot-level')?.value || null,
  }, ({ room, token }) => { enterRoom(room); saveSession(room, getName(), token); });
});

document.querySelector('#join-room').addEventListener('click', () => {
  showHomeError();
  emitWithAck('room:join', { name: getName(), code: codeInput.value }, ({ room, token }) => { enterRoom(room); saveSession(room, getName(), token); });
});

timerEnabledInput.addEventListener('change', () => {
  timerDurationInput.disabled = !timerEnabledInput.checked;
});

codeInput.addEventListener('input', () => {
  codeInput.value = codeInput.value.replace(/[^a-z0-9]/gi, '').toUpperCase().slice(0, 5);
});

socket.on('room:state', (state) => {
  roomState = state;
  homeScreen.classList.add('hidden');
  roomScreen.classList.remove('hidden');
  renderRoom();
});

socket.on('disconnect', () => {
  if (!roomState) return;
  roomJoinAttempt += 1;
  reconnectingRoom = true;
  reconnectAttempts = 0;
  roomJoinPending = false;
  clearTimeout(reconnectRetryTimer);
  reconnectRetryTimer = null;
  showToast('Mất kết nối. Đang thử kết nối lại phòng…');
});

let resumeTried = false;
function resumeSavedSession() {
  if (resumeTried || roomState) return;
  resumeTried = true;
  const saved = loadSession();
  if (!saved?.token || !saved.code || !saved.name) return;
  rejoinToken = saved.token;
  socket.timeout(5000).emit('room:join', { name: saved.name, code: saved.code, token: saved.token }, (error, response) => {
    if (!error && response?.ok) {
      enterRoom(response.room);
      saveSession(response.room, saved.name, response.token);
      showToast('Đã quay lại ván đang chơi.');
    } else if (!error) {
      clearSession();
    }
  });
}

socket.on('connect', () => {
  if (!reconnectingRoom) {
    resumeSavedSession();
    return;
  }
  showToast('Đang kết nối lại phòng…');
  reconnectToRoom();
});

socket.on('room:chat-message', (message) => {
  if (!roomState) return;
  roomState.chatMessages ??= [];
  if (roomState.chatMessages.some((existing) => existing.id === message.id)) return;
  roomState.chatMessages.push(message);
  if ((roomState.gameMode === 'tft' || roomState.gameMode === 'tftrich')) {
    terminal.render();
    return;
  }
  renderChatMessages();
});

socket.on('connect_error', () => {
  if (roomState) showToast('Mất kết nối. Đang thử kết nối lại phòng…');
  else showHomeError('Không thể kết nối máy chủ trò chơi. Hãy tải lại trang.');
});

const terminal = createTerminal({
  socket,
  getRoom: () => roomState,
  applyRoom: (state) => { roomState = state; renderRoom(); },
  getItemName: (id) => itemById.get(String(id))?.name ?? String(id),
  sendChat: (text) => socket.emit('room:chat:send', { text }, (response) => {
    if (!response?.ok) terminal.say(response?.error ?? 'error', 'err');
  }),
  onLeave: () => leaveRoomFromTerminal(),
});

function leaveRoomFromTerminal() {
  const self = roomState?.players.find((player) => player.isSelf);
  const code = roomState?.code;
  const name = self?.name ?? getName();
  socket.timeout(5000).emit('room:leave', {}, () => {
    returnToHome(code, name);
    showToast('Đã rời phòng.');
  });
}

function playerById(id) {
  return roomState.players.find((player) => player.id === id);
}

function setPickerOpen(wrapper, isOpen) {
  const input = wrapper.querySelector('input');
  const list = wrapper.querySelector('.champion-suggestions');
  wrapper.classList.toggle('is-open', isOpen);
  list.hidden = !isOpen;
  input.setAttribute('aria-expanded', String(isOpen));
  if (!isOpen) input.removeAttribute('aria-activedescendant');
}

function renderChampionSuggestions(input, list, activeIndex = -1, excluded = null) {
  input.removeAttribute('aria-activedescendant');
  const query = input.value.trim().toLocaleLowerCase();
  const normalize = (text) => text.toLocaleLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd');
  const normalizedQuery = normalize(query);
  const matchingChampions = champions
    .filter((champion) => normalize(champion.name).includes(normalizedQuery))
    .sort((a, b) => {
      const aStarts = normalize(a.name).startsWith(normalizedQuery) ? 0 : 1;
      const bStarts = normalize(b.name).startsWith(normalizedQuery) ? 0 : 1;
      return aStarts - bStarts || a.name.localeCompare(b.name);
    });
  const excludedIds = excluded?.ids ?? new Set(roomState?.log.map((entry) => entry.championId).filter(Boolean));
  const matches = matchingChampions
    .filter((champion) => !excludedIds.has(champion.id));

  if (!matches.length) {
    const message = matchingChampions.length
      ? excluded?.message ?? 'Tướng này đã được đoán trong ván đấu.'
      : 'Không tìm thấy tướng phù hợp.';
    list.innerHTML = `<div class="champion-empty">${message}</div>`;
    input.removeAttribute('aria-activedescendant');
    return matches;
  }

  list.innerHTML = matches.map((champion, index) => {
    const optionId = `${input.id}-option-${index}`;
    if (index === activeIndex) input.setAttribute('aria-activedescendant', optionId);
    return `<button id="${optionId}" class="champion-option${index === activeIndex ? ' active' : ''}" type="button" role="option" aria-selected="${index === activeIndex}" data-index="${index}">
      <span class="champion-option-copy"><span class="champion-option-name">${escapeHtml(champion.name)}</span><span class="champion-option-title">${escapeHtml(champion.title)}</span></span>
      <span class="champion-option-tags">${escapeHtml((champion.tags ?? []).join(' · '))}</span>
    </button>`;
  }).join('');
  return matches;
}

function setupChampionPicker(inputId, onSelect, getExcluded = () => null) {
  const input = document.querySelector(`#${inputId}`);
  if (!input) return;
  const wrapper = input.closest('.champion-picker');
  const list = wrapper.querySelector('.champion-suggestions');
  let matches = [];
  let activeIndex = -1;

  const open = () => {
    matches = renderChampionSuggestions(input, list, activeIndex, getExcluded());
    setPickerOpen(wrapper, true);
  };
  const choose = (champion) => {
    input.value = champion.name;
    setPickerOpen(wrapper, false);
    onSelect(champion);
  };

  input.addEventListener('focus', () => {
    activeIndex = -1;
    open();
  });
  input.addEventListener('input', () => {
    activeIndex = -1;
    open();
  });
  input.addEventListener('blur', () => {
    setTimeout(() => {
      if (!wrapper.contains(document.activeElement)) setPickerOpen(wrapper, false);
    }, 0);
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      setPickerOpen(wrapper, false);
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (list.hidden) open();
      if (!matches.length) return;
      const direction = event.key === 'ArrowDown' ? 1 : -1;
      activeIndex = activeIndex < 0
        ? direction > 0 ? 0 : matches.length - 1
        : (activeIndex + direction + matches.length) % matches.length;
      matches = renderChampionSuggestions(input, list, activeIndex, getExcluded());
      return;
    }
    if (event.key === 'Enter' && !list.hidden) {
      event.preventDefault();
      const exactMatch = matches.find((champion) => champion.name.toLocaleLowerCase() === input.value.trim().toLocaleLowerCase());
      const selected = matches[activeIndex] ?? exactMatch;
      if (selected) choose(selected);
    }
  });
  list.addEventListener('mousedown', (event) => event.preventDefault());
  list.addEventListener('click', (event) => {
    const option = event.target.closest('[data-index]');
    if (!option) return;
    const selected = matches[Number(option.dataset.index)];
    if (selected) choose(selected);
  });
}

document.addEventListener('pointerdown', (event) => {
  const openPicker = document.querySelector('.champion-picker.is-open');
  if (openPicker && !openPicker.contains(event.target)) setPickerOpen(openPicker, false);
});

function updateTimerDisplay() {
  const timer = document.querySelector('#turn-timer');
  if (!timer || !roomState?.turnExpiresAt) return;
  const seconds = Math.max(0, Math.ceil((roomState.turnExpiresAt - Date.now()) / 1000));
  const minutes = Math.floor(seconds / 60);
  const remainder = String(seconds % 60).padStart(2, '0');
  timer.textContent = `⏱ ${String(minutes).padStart(2, '0')}:${remainder}`;
  timer.classList.toggle('urgent', seconds <= 10);
  timer.setAttribute('aria-label', `Còn ${seconds} giây`);
}

function playerCard(player, active, isPlaying) {
  if (!player) {
    return `<div class="player-card"><span class="player-avatar">?</span><div class="player-info"><div class="player-name">Đang chờ đối thủ</div><div class="player-meta">CHƯA KẾT NỐI</div></div></div>`;
  }
  const ownChampion = player.ownChampion ? ` · ${escapeHtml(player.ownChampion)}` : '';
  const meta = player.ready ? `SẴN SÀNG${ownChampion}` : 'ĐANG CHUẨN BỊ';
  const initial = escapeHtml(player.name.slice(0, 1).toUpperCase());
  const turnBadge = isPlaying
    ? `<span class="player-turn-badge${active ? ' active' : ''}">${active ? 'ĐẾN LƯỢT' : 'ĐANG CHỜ'}</span>`
    : '';
  return `<div class="player-card${active ? ' active' : ''}">
    <span class="player-avatar">${initial}</span>
    <div class="player-info"><div class="player-heading"><div class="player-name">${escapeHtml(player.name)}</div>${turnBadge}</div><div class="player-meta">${meta}</div><div class="player-score">${player.score} điểm</div></div>
  </div>`;
}

function renderMatchHistory() {
  const history = roomState.matchHistory ?? [];
  const entries = history.slice().reverse().map((match) => {
    const scores = match.scores
      .map((player) => `${escapeHtml(player.name)}: ${player.score} điểm`)
      .join(' · ');
    const playedAt = new Date(match.playedAt).toLocaleString('vi-VN');
    return `<article class="match-history-entry">
      <span>Trận ${match.matchNumber} · ${escapeHtml(gameModeLabels[match.gameMode] ?? match.gameMode)} · ${playedAt}</span>
      <strong>${scores} · ${escapeHtml(match.winnerName)} +1${match.detail ? ` (${escapeHtml(match.detail)})` : ''}</strong>
    </article>`;
  }).join('');
  return `<div class="history-head"><h3>Lịch sử trận</h3><span class="guess-count">${history.length} TRẬN</span></div>
    <div class="match-history-list">${entries || '<div class="match-history-empty">Chưa có trận thắng nào.</div>'}</div>`;
}

function renderLog() {
  if (!roomState.log.length) {
    return '<div class="empty-history">Các lượt đoán và manh mối sẽ xuất hiện ở đây.<br>Hãy chọn tướng bí mật để bắt đầu.</div>';
  }
  return roomState.log.slice().reverse().map((entry) => {
    if (entry.type === 'forfeit') {
      return `<article class="guess-timeout"><span class="guess-timeout-mark">🏳</span><span><strong>${escapeHtml(entry.playerName)}</strong> đã hết 3 mạng vì hết giờ — xử thua.</span></article>`;
    }
    if (entry.type === 'timeout') {
      return `<article class="guess-timeout"><span class="guess-timeout-mark">⏱</span><span><strong>${escapeHtml(entry.playerName)}</strong> hết giờ — mất 1 mạng${entry.livesLeft !== undefined ? ` (còn ${entry.livesLeft}/3)` : ''}, lượt được tự động bỏ qua.</span></article>`;
    }
    const clues = entry.clues.map((clue) => {
      const [symbol, description] = clueStatusIndicators[clue.status] ?? clueStatusIndicators.unknown;
      return `<div class="clue"><span class="clue-label">${escapeHtml(clue.label)}</span><span class="clue-value">${escapeHtml(clue.value)}</span><span class="clue-symbol" role="img" aria-label="${escapeHtml(description)}">${escapeHtml(symbol)}</span></div>`;
    }).join('');
    const clueGrid = ['classic', 'random'].includes(roomState.gameMode) ? `<div class="clue-grid">${clues}</div>` : '';
    return `<article class="guess-entry${clueGrid ? '' : ' no-clues'}">
      <div><div class="guess-author">${escapeHtml(entry.playerName)} đoán</div><div class="guess-champion-row"><span class="guess-champion">${escapeHtml(entry.championName)}${entry.isCorrect ? ' ✓' : ''}</span></div></div>
      ${clueGrid}
    </article>`;
  }).join('');
}

function renderSkillHints(abilities, label = 'GỢI Ý KỸ NĂNG', colorRevealed = true) {
  if (!abilities?.length) return '';
  return `<section class="mode-hint"><div class="mode-hint-label">${label}</div><div class="mode-abilities">${abilities.map((ability) => `<div class="mode-ability"><img class="mode-hint-image${colorRevealed ? '' : ' mode-ability-obscured'}" src="${escapeHtml(ability.imageUrl)}" alt="Kỹ năng ${escapeHtml(ability.key)}"><span>${escapeHtml(ability.key)}</span></div>`).join('')}</div></section>`;
}

function renderModeHint(hint, revealedSkillHints = [], wrongGuessCount = 0, abilityColorRevealed = false) {
  if (!hint) return '';
  if (hint.kind === 'emoji') {
    return `<section class="mode-hint"><div class="mode-hint-label">GỢI Ý EMOJI</div><div class="mode-emojis">${hint.emojis.map((item) => (/\p{L}/u.test(item) ? `<span class="lane-chip">${escapeHtml(item)}</span>` : escapeHtml(item))).join(' ')}</div></section>`;
  }
  if (hint.kind === 'splash') {
    const zoom = Math.max(1, 6 - wrongGuessCount / 2);
    const cropX = Number.isFinite(hint.cropX) ? hint.cropX : 50;
    const cropY = Number.isFinite(hint.cropY) ? hint.cropY : 50;
    return `<section class="mode-hint"><div class="mode-hint-label">GỢI Ý SPLASH</div><div class="mode-splash-frame"><img class="mode-hint-image mode-splash" src="${escapeHtml(hint.imageUrl)}" style="--splash-x:${cropX}%;--splash-y:${cropY}%;--splash-zoom:${zoom}" alt="Gợi ý splash art của đối thủ"></div></section>`;
  }
  if (hint.kind === 'ability') {
    return renderSkillHints(revealedSkillHints.length ? revealedSkillHints : hint.abilities, 'GỢI Ý KỸ NĂNG', abilityColorRevealed);
  }
  return '';
}

function chatMessageMarkup(message) {
  const self = roomState.players.find((player) => player.isSelf);
  const isSelf = message.playerId === self?.id;
  const time = new Date(message.createdAt).toLocaleTimeString('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
  });
  return `<article class="chat-message${isSelf ? ' own' : ''}">
    <div class="chat-message-meta"><span>${isSelf ? 'Bạn' : escapeHtml(message.playerName)}</span><time>${time}</time></div>
    <div class="chat-bubble">${escapeHtml(message.text)}</div>
  </article>`;
}

function renderChatMessages() {
  const list = document.querySelector('#chat-messages');
  if (!list || !roomState) return;
  const messages = roomState.chatMessages ?? [];
  list.innerHTML = messages.length
    ? messages.map(chatMessageMarkup).join('')
    : '<div class="chat-empty">Chưa có tin nhắn.<br>Hãy bắt đầu trò chuyện với đối thủ.</div>';
  list.scrollTop = list.scrollHeight;
}

function setupChat() {
  const form = document.querySelector('#chat-form');
  const input = document.querySelector('#chat-input');
  const counter = document.querySelector('#chat-counter');
  if (!form || !input || !counter) return;

  const updateCounter = () => {
    chatDraft = input.value;
    counter.textContent = `${input.value.length}/500`;
  };
  input.value = chatDraft;
  updateCounter();
  input.addEventListener('input', updateCounter);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      form.requestSubmit();
    }
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    emitWithAck('room:chat:send', { text }, () => {
      chatDraft = '';
      const currentInput = document.querySelector('#chat-input');
      const currentCounter = document.querySelector('#chat-counter');
      if (currentInput) currentInput.value = '';
      if (currentCounter) currentCounter.textContent = '0/500';
      currentInput?.focus();
    });
  });
}

let chatDraft = '';
let privateNote = '';
let privateNoteScope = '';

function renderRoom() {
  if (!roomState) return;
  clearInterval(timerInterval);
  if ((roomState.gameMode === 'tft' || roomState.gameMode === 'tftrich')) {
    homeScreen.classList.add('hidden');
    roomScreen.classList.add('hidden');
    terminal.update();
    return;
  }
  terminal.hide();
  roomScreen.classList.remove('hidden');
  const self = roomState.players.find((player) => player.isSelf);
  const nextPrivateNoteScope = `${roomState.code}:${self?.id ?? ''}`;
  if (privateNoteScope !== nextPrivateNoteScope) {
    privateNoteScope = nextPrivateNoteScope;
    privateNote = '';
  }
  const opponent = roomState.players.find((player) => !player.isSelf);
  const isClassic = roomState.gameMode === 'classic';
  const isDraft = roomState.gameMode === 'draft' || roomState.gameMode === 'aram';
  const isAram = roomState.gameMode === 'aram';
  const isPlaying = roomState.phase === 'playing';
  const isMyTurn = isPlaying && roomState.turnPlayerId === self?.id;
  const winner = playerById(roomState.winnerId);
  const gameModeLabel = gameModeLabels[roomState.gameMode] ?? gameModeLabels.classic;
  const revealedSkillHints = roomState.revealedSkillHints ?? [];
  const wrongGuessCount = roomState.log.filter((entry) => entry.championId && !entry.isCorrect).length;
  const modeHintMarkup = isPlaying
    ? `${renderModeHint(roomState.modeHint, revealedSkillHints, wrongGuessCount, roomState.abilityColorRevealed)}${roomState.gameMode === 'ability' ? '' : renderSkillHints(revealedSkillHints, 'KỸ NĂNG ĐÃ MỞ')}`
    : '';
  let mainContent = '';
  if (roomState.phase === 'lobby') {
    const readyLabel = self?.ready ? 'Hủy sẵn sàng' : 'Sẵn sàng';
    const lobbyModeOptions = Object.entries(gameModeLabels)
      .map(([mode, label]) => `<option value="${escapeHtml(mode)}" ${roomState.gameMode === mode ? 'selected' : ''}>${escapeHtml(label)}</option>`)
      .join('');
    const waitText = roomState.players.length < 2
      ? 'Gửi mã phòng cho đối thủ để cùng bắt đầu.'
      : self?.ready && opponent?.ready
        ? 'Đang bắt đầu ván đấu…'
        : isClassic
          ? 'Cả hai người chơi cần chọn tướng riêng và sẵn sàng.'
          : isDraft
            ? (isAram ? 'Cả hai người chơi sẵn sàng để nhận tướng ngẫu nhiên cho Game 1.' : 'Cả hai người chơi sẵn sàng để bắt đầu cấm/chọn Game 1.')
            : 'Cả hai người chơi cần sẵn sàng; máy sẽ chọn một tướng chung.';
    const readyButton = `<button id="ready-button" class="button ${self?.ready ? 'button-secondary' : 'button-primary'} ready-button" ${roomState.players.length < 2 || (isClassic && !self?.ownChampion) ? 'disabled' : ''}>${readyLabel}</button>`;
    const lobbyControls = isClassic
      ? `<div class="champion-select-row">
          <div class="champion-picker">
            <input id="secret-champion" class="text-input" role="combobox" aria-autocomplete="list" aria-haspopup="listbox" aria-expanded="false" aria-controls="secret-champion-list" placeholder="Tìm tướng theo tên..." autocomplete="off" value="${escapeHtml(self?.ownChampion ?? '')}" ${self?.ready ? 'disabled' : ''}>
            <div id="secret-champion-list" class="champion-suggestions" role="listbox" hidden></div>
          </div>
          ${readyButton}
        </div>`
      : isAram
        ? `<p class="lobby-mode-note">ARAM trên Vực Gió Hú, BO5. Mỗi game máy chia ngẫu nhiên 5 tướng cho mỗi người, được đổi tướng ${2} lần và đổi với ghế dự bị chung. Sau đó chọn trang bị, ngọc, trang phục rồi xem hai đội đánh nhau trên một đường.</p>${readyButton}`
      : isDraft
        ? `<p class="lobby-mode-note">BO5, ai thắng 3 game trước sẽ thắng. Mỗi game cấm/chọn theo thể thức CKTG (Fearless: tướng đã chọn không được chọn lại), sau đó xếp vị trí, chọn trang bị riêng và xem hai đội đánh nhau. Kết quả tính từ chất tướng, kỹ năng, chỉ số, trang bị… không có may rủi.</p>${readyButton}`
        : `<p class="lobby-mode-note">Hai người sẽ lần lượt đoán cùng một vị tướng do máy chọn ngẫu nhiên.</p>${readyButton}`;
    mainContent = `<section class="lobby-pick">
      <h3>${isClassic ? 'Chọn tướng bí mật' : 'Sẵn sàng bắt đầu'}</h3>
      <p>${isClassic ? 'Đối thủ sẽ đoán tướng này. Lựa chọn chỉ hiển thị với bạn cho đến khi ván kết thúc.' : isDraft ? 'Đấu đội 5v5 theo loạt BO5.' : `Mode ${escapeHtml(gameModeLabel)} không cần chọn tướng bí mật.`}</p>
      <div class="mode-setting">
        <label class="field-label" for="lobby-game-mode">CHẾ ĐỘ CHƠI</label>
        <select id="lobby-game-mode" class="text-input game-mode-select">${lobbyModeOptions}</select>
        <small class="mode-setting-note">Đổi chế độ sẽ hủy trạng thái sẵn sàng và lựa chọn tướng hiện tại.</small>
      </div>
      ${lobbyControls}
      <div class="lobby-wait">${waitText}</div>
    </section>`;
  } else if (isDraft) {
    mainContent = renderDraftMain();
  } else if (isPlaying) {
    const currentPlayer = playerById(roomState.turnPlayerId);
    const turnPrompt = isClassic ? 'Hãy đoán tướng của đối thủ.' : 'Hãy đoán tướng bí mật.';
    const revealedSkillCount = revealedSkillHints.length;
    const hintAttemptsRemaining = Math.max(0, (roomState.nextHintAt ?? 7) - (roomState.wrongGuessCount ?? 0));
    const hintButtonLabel = roomState.gameMode === 'ability'
      ? roomState.abilityColorRevealed
        ? 'Đã mở màu kỹ năng'
        : roomState.hintAvailable
          ? 'Mở màu kỹ năng'
          : `Mở màu sau ${hintAttemptsRemaining} lượt đoán sai nữa`
      : roomState.gameMode === 'emoji'
        ? roomState.emojiHintsRemaining === 0
          ? 'Đã mở đủ emoji'
          : roomState.hintAvailable
            ? 'Mở thêm 1 emoji'
            : `Mở emoji sau ${hintAttemptsRemaining} lượt đoán sai nữa`
      : revealedSkillCount >= 4
        ? 'Đã mở đủ 4 kỹ năng'
        : roomState.hintAvailable
          ? 'Mở thêm 1 kỹ năng'
          : `Gợi ý sau ${hintAttemptsRemaining} lượt đoán sai nữa`;
    const hintButton = !isClassic
      ? `<button id="hint-button" class="button button-secondary hint-button" type="button" ${roomState.hintAvailable ? '' : 'disabled'}>${escapeHtml(hintButtonLabel)}</button>`
      : '';
    const timerLabel = roomState.timerSeconds
      ? `<span class="turn-timer" id="turn-timer" aria-label="Thời gian còn lại"></span>`
      : '<span class="turn-timer">⏱ Không giới hạn</span>';
    mainContent = `<div class="turn-banner ${isMyTurn ? '' : 'waiting'}"><span class="turn-indicator"></span><span class="turn-banner-message">${isMyTurn ? `<strong>Đến lượt bạn.</strong> ${turnPrompt}` : `Đang chờ ${escapeHtml(currentPlayer?.name ?? 'đối thủ')} đoán.`}</span>${timerLabel}</div>
      <section class="guess-area guess-dock">
        <div class="champion-picker">
          <input id="guess-champion" class="text-input dock-input" role="combobox" aria-autocomplete="list" aria-haspopup="listbox" aria-expanded="false" aria-controls="guess-champion-list" placeholder="${isMyTurn ? 'Nhập tên tướng để đoán…' : 'Chờ đến lượt của bạn…'}" autocomplete="off" ${isMyTurn ? '' : 'disabled'}>
          <div id="guess-champion-list" class="champion-suggestions" role="listbox" hidden></div>
        </div>
        <div class="dock-bar">
          <span class="dock-hint">↑/↓ chọn · Enter xác nhận</span>
          ${hintButton}
          <button id="guess-button" class="dock-send" type="button" title="Đoán tướng" aria-label="Đoán tướng" ${isMyTurn ? '' : 'disabled'}>↑</button>
        </div>
      </section>
      <div class="dock-spacer" aria-hidden="true"></div>`;
  } else {
    mainContent = `<div class="result-banner">
        <h2>${winner?.isSelf ? 'Bạn đã đoán đúng!' : `${escapeHtml(winner?.name ?? 'Đối thủ')} đã chiến thắng!`}</h2>
        <p>Đáp án đã được hé lộ. Sẵn sàng cho một ván mới?</p>
        <div class="revealed">${(roomState.revealedTargets ?? []).map((item) => `<span>${escapeHtml(item.name)}: <strong>${escapeHtml(item.champion)}</strong></span>`).join('')}</div>
        <button id="rematch-button" class="button button-primary rematch-button">Chơi ván mới</button>
      </div>`;
  }

  roomScreen.innerHTML = `<header class="room-head">
      <div><p class="room-caption">BÀN ĐẤU RIÊNG · ${roomState.players.length}/2 NGƯỜI</p><h1 class="room-title">${{
        lobby: 'Chuẩn bị vào trận',
        playing: 'Ván đấu đang diễn ra',
        drafting: 'Cấm / chọn tướng',
        aramPick: 'Chia tướng ARAM',
        loadout: 'Xếp vị trí & trang bị',
        battle: 'Trận đấu đang diễn ra',
        intermission: 'Nghỉ giữa các game',
      }[roomState.phase] ?? 'Kết thúc ván đấu'}</h1></div>
      <div class="room-code-box"><div><small>MÃ PHÒNG · GỬI CHO BẠN</small><span class="room-code">${escapeHtml(roomState.code)}</span></div><button id="copy-code" class="copy-button">Sao chép</button><button id="leave-room" class="copy-button" type="button">Rời phòng</button></div>
    </header>
    <div class="room-grid">
      <section class="panel game-panel">
        <div class="section-kicker">NGƯỜI CHƠI · MODE ${escapeHtml(gameModeLabel.toLocaleUpperCase())}</div>
        <div class="players-row">${playerCard(self, roomState.turnPlayerId === self?.id, isPlaying || roomState.phase === 'drafting')}<span class="versus">VS</span>${playerCard(opponent, roomState.turnPlayerId === opponent?.id, isPlaying || roomState.phase === 'drafting')}</div>
        ${modeHintMarkup}
        ${mainContent}
        ${isDraft ? renderSeriesGames(roomState.series) : `<div class="history-head"><h3>Lịch sử đoán</h3><span class="guess-count">${roomState.log.length} LƯỢT</span></div>
        <div class="history-list">${renderLog()}</div>`}
        ${renderMatchHistory()}
      </section>
      <aside class="side-stack">
        <section class="private-note-panel">
          <div class="private-note-heading">
            <div><label for="private-note">Ghi chú riêng</label><small>Chỉ bạn thấy trên thiết bị này</small></div>
            <button id="clear-note" class="copy-button" type="button">Xóa</button>
          </div>
          <textarea id="private-note" class="text-input private-note-input" rows="4" placeholder="Ghi lại suy luận về vị tướng...">${escapeHtml(privateNote)}</textarea>
        </section>
        <section class="panel chat-panel">
          <div class="chat-heading">
            <div><h2>Trò chuyện</h2><p>Chỉ người trong phòng đọc được.</p></div>
            <span class="chat-room-tag">PHÒNG RIÊNG</span>
          </div>
          <div id="chat-messages" class="chat-messages" role="log" aria-live="polite" aria-relevant="additions text"></div>
          <form id="chat-form" class="chat-form">
            <textarea id="chat-input" class="text-input chat-input" maxlength="500" rows="2" placeholder="Nhắn tin cho đối thủ..." aria-label="Tin nhắn"></textarea>
            <button type="submit" class="button button-primary chat-send" aria-label="Gửi tin nhắn">➤</button>
          </form>
          <div class="chat-footer"><span>Enter gửi · Shift+Enter xuống dòng</span><span id="chat-counter">0/500</span></div>
        </section>
      </aside>
    </div>`;

  const privateNoteInput = roomScreen.querySelector('#private-note');
  privateNoteInput.addEventListener('input', () => {
    privateNote = privateNoteInput.value;
  });
  roomScreen.querySelector('#clear-note').addEventListener('click', () => {
    privateNote = '';
    privateNoteInput.value = '';
  });

  roomScreen.querySelectorAll('.mode-hint-image').forEach((image) => {
    image.addEventListener('error', () => showToast('Không tải được hình gợi ý. Hãy kiểm tra kết nối mạng.'), { once: true });
  });
  renderChatMessages();
  setupChat();
  if (isDraft && roomState.phase !== 'lobby') {
    setupDraftControls();
  } else if (isPlaying) {
    const guessInput = document.querySelector('#guess-champion');
    setupChampionPicker('guess-champion', () => {});
    guessInput.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.defaultPrevented) return;
      event.preventDefault();
      submitGuess();
    });
    if (roomState.timerSeconds) {
      updateTimerDisplay();
      timerInterval = setInterval(updateTimerDisplay, 250);
    }
  } else if (roomState.phase === 'lobby') {
    if (isClassic) {
      setupChampionPicker('secret-champion', (champion) => {
        emitWithAck('room:choose', { championId: champion.id });
      });
    }
  }

  document.querySelector('#copy-code')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(roomState.code);
      showToast('Đã sao chép mã phòng.');
    } catch {
      showToast(`Mã phòng: ${roomState.code}`);
    }
  });

  document.querySelector('#ready-button')?.addEventListener('click', () => {
    emitWithAck('room:ready', {});
  });
  document.querySelector('#lobby-game-mode')?.addEventListener('change', (event) => {
    const select = event.currentTarget;
    socket.emit('room:mode', { gameMode: select.value }, (response) => {
      if (response?.ok) return;
      showToast(response?.error ?? 'Đã xảy ra lỗi, hãy thử lại.');
      if (select.isConnected) select.value = roomState.gameMode;
    });
  });
  document.querySelector('#guess-button')?.addEventListener('click', submitGuess);
  document.querySelector('#hint-button')?.addEventListener('click', (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    socket.emit('room:hint', {}, (response) => {
      if (response?.ok) return;
      showToast(response?.error ?? 'Đã xảy ra lỗi, hãy thử lại.');
      if (button.isConnected) button.disabled = false;
    });
  });
  document.querySelector('#rematch-button')?.addEventListener('click', () => {
    emitWithAck('room:rematch', {});
  });
  document.querySelector('#leave-room')?.addEventListener('click', () => {
    const self = roomState.players.find((player) => player.isSelf);
    const code = roomState.code;
    const name = self?.name ?? getName();
    const finishLeaving = () => {
      returnToHome(code, name);
      showToast('Đã rời phòng. Có thể vào lại bằng mã phòng.');
    };

    if (!socket.connected) {
      finishLeaving();
      return;
    }
    socket.timeout(5000).emit('room:leave', {}, (error, response) => {
      if (error && !socket.connected) {
        finishLeaving();
        return;
      }
      if (error || !response?.ok) {
        showToast(response?.error ?? 'Không thể rời phòng. Hãy thử lại.');
        return;
      }
      finishLeaving();
    });
  });
}

// ---------- Team battle (BO5 · Worlds draft · Hard Fearless) ----------
const LANES = ['top', 'jungle', 'mid', 'bottom', 'support'];
const LANE_LABELS = { top: 'Top', jungle: 'Rừng', mid: 'Mid', bottom: 'AD', support: 'Hỗ trợ' };
const SIDE_LABELS = { blue: 'Xanh', red: 'Đỏ' };
const openBattleDetails = new Set();
let pendingDraftChampionId = null;
let cosmetics = { runes: [], wards: [], skins: {} };

const championName = (id) => championById.get(id)?.name ?? id;
const itemName = (id) => itemById.get(id)?.name ?? 'Máy tự chọn';

function draftSlots(ids, total) {
  return Array.from({ length: total }, (_, index) => ids[index]
    ? `<li>${escapeHtml(championName(ids[index]))}</li>`
    : '<li class="draft-slot-empty">—</li>').join('');
}

function draftBoard(game) {
  const current = game.draft.current;
  const column = (side) => {
    const active = current?.side === side;
    const owner = game[side];
    return `<section class="draft-side draft-side-${side}${active ? ' active' : ''}">
      <h4>${escapeHtml(SIDE_LABELS[side])} · ${escapeHtml(owner.name)}${game.mySide === side ? ' (bạn)' : ''}</h4>
      <div class="draft-label">CẤM</div><ol class="draft-list draft-bans">${draftSlots(game.draft.bans[side], 5)}</ol>
      <div class="draft-label">CHỌN</div><ol class="draft-list draft-picks">${draftSlots(game.draft.picks[side], 5)}</ol>
    </section>`;
  };
  return `<div class="draft-board">${column('blue')}${column('red')}</div>`;
}

function seriesHeader(series) {
  const game = series.current;
  if (!game) return '';
  return `<div class="series-bar">
    <span>${series.mode === 'aram' ? 'ARAM · ' : ''}BO${series.bestOf} · GAME ${game.number}${series.mode === 'aram' ? ' · VỰC GIÓ HÚ' : ' · FEARLESS'}</span>
    <strong>${escapeHtml(game.blue.name)} ${game.blue.wins} – ${game.red.wins} ${escapeHtml(game.red.name)}</strong>
    <span>Xanh: ${escapeHtml(game.blue.name)} · Đỏ: ${escapeHtml(game.red.name)}</span>
  </div>`;
}

function timerMarkup() {
  return roomState.timerSeconds
    ? '<span class="turn-timer" id="turn-timer" aria-label="Thời gian còn lại"></span>'
    : '<span class="turn-timer">⏱ Không giới hạn</span>';
}

function renderDrafting(series) {
  const game = series.current;
  const current = game.draft.current;
  const isMyTurn = current && game.mySide === current.side;
  const actionLabel = current?.action === 'ban' ? 'cấm' : 'chọn';
  const waitingFor = current ? game[current.side].name : '';
  const locked = series.locked.map(championName);
  return `${seriesHeader(series)}
    <div class="turn-banner ${isMyTurn ? '' : 'waiting'}"><span class="turn-indicator"></span><span class="turn-banner-message">${isMyTurn
      ? `<strong>Đến lượt bạn.</strong> Hãy ${actionLabel} một tướng (lượt ${current.index + 1}/20).`
      : `Đang chờ ${escapeHtml(waitingFor)} ${actionLabel} tướng (lượt ${(current?.index ?? 19) + 1}/20).`}</span>${timerMarkup()}</div>
    ${draftBoard(game)}
    <section class="guess-area">
      <h3>${current?.action === 'ban' ? 'Cấm tướng' : 'Chọn tướng'}</h3>
      <p>Thể thức CKTG: cấm 3 → chọn 3 → cấm 2 → chọn 2. Chọn xong mới xếp tướng vào vị trí. Hết giờ máy sẽ ${actionLabel} ngẫu nhiên.</p>
      <div class="champion-select-row">
        <div class="champion-picker">
          <input id="draft-champion" class="text-input" role="combobox" aria-autocomplete="list" aria-haspopup="listbox" aria-expanded="false" aria-controls="draft-champion-list" placeholder="Nhập tên tướng..." autocomplete="off" ${isMyTurn ? '' : 'disabled'}>
          <div id="draft-champion-list" class="champion-suggestions" role="listbox" hidden></div>
        </div>
        <button id="draft-confirm" class="button button-primary" ${isMyTurn ? '' : 'disabled'}>${current?.action === 'ban' ? 'Cấm' : 'Chọn'} <span>→</span></button>
      </div>
      ${locked.length ? `<p class="draft-locked"><strong>Đã khoá (Fearless):</strong> ${locked.map(escapeHtml).join(', ')}</p>` : ''}
    </section>`;
}

const ITEM_GROUPS = [
  ['boots', 'Giày'],
  ['ad', 'Vật lý · Xạ thủ / Đấu sĩ / Sát thủ AD'],
  ['ap', 'Phép thuật · Pháp sư / AP'],
  ['tank', 'Đỡ đòn · Tank'],
  ['support', 'Hỗ trợ'],
];
const ITEM_TIER_LABELS = { boots: 'Giày', legendary: 'Huyền thoại' };

function itemOptions(selectedId, recommendedIds = []) {
  const option = (item) => `<option value="${escapeHtml(item.id)}" ${item.id === selectedId ? 'selected' : ''}>${escapeHtml(item.name)} · ${item.cost}g · ${ITEM_TIER_LABELS[item.tier] ?? ''}</option>`;
  const recommended = recommendedIds.map((id) => itemById.get(id)).filter(Boolean);
  return `<option value="" ${selectedId ? '' : 'selected'}>— Máy tự chọn —</option>
    ${recommended.length ? `<optgroup label="★ Đề xuất cho tướng này">${recommended.map((item) => `<option value="${escapeHtml(item.id)}" ${item.id === selectedId ? 'selected' : ''}>★ ${escapeHtml(item.name)} · ${item.cost}g</option>`).join('')}</optgroup>` : ''}
    ${ITEM_GROUPS.map(([category, label]) => `<optgroup label="${label}">${items.filter((item) => item.category === category).map(option).join('')}</optgroup>`).join('')}`;
}

function keystoneOptions(selected) {
  return cosmetics.runes.map((tree) => `<optgroup label="${escapeHtml(tree.name)}">${tree.keystones.map((rune) => `<option value="${escapeHtml(rune.key)}" ${rune.key === selected ? 'selected' : ''}>${escapeHtml(rune.name)}</option>`).join('')}</optgroup>`).join('');
}

function secondaryOptions(keystone, selected) {
  const primary = cosmetics.runes.find((tree) => tree.keystones.some((rune) => rune.key === keystone));
  return cosmetics.runes.filter((tree) => tree.key !== primary?.key)
    .map((tree) => `<option value="${escapeHtml(tree.key)}" ${tree.key === selected ? 'selected' : ''}>${escapeHtml(tree.name)}</option>`).join('');
}

function skinOptions(championId, selected) {
  return (cosmetics.skins[championId] ?? [{ num: 0, name: 'Mặc định' }])
    .map((skin) => `<option value="${skin.num}" ${skin.num === Number(selected) ? 'selected' : ''}>${escapeHtml(skin.name)}</option>`).join('');
}

function renderLoadout(series) {
  const game = series.current;
  const loadout = game.loadout;
  const aram = series.mode === 'aram';
  const self = roomState.players.find((player) => player.isSelf);
  const opponent = roomState.players.find((player) => !player.isSelf);
  if (!loadout || !game.mySide) return `${seriesHeader(series)}<p class="lobby-wait">Đang chuẩn bị trang bị…</p>`;
  const disabled = self?.ready ? 'disabled' : '';
  const myPicks = game.draft.picks[game.mySide];
  const enemyPicks = game.draft.picks[game.mySide === 'blue' ? 'red' : 'blue'];
  const laneRows = aram ? '' : `<div class="loadout-lanes">${LANES.map((lane) => `<label class="loadout-lane">
      <span>${LANE_LABELS[lane]}</span>
      <select class="text-input" data-lane="${lane}" ${disabled}>${myPicks.map((id) => `<option value="${escapeHtml(id)}" ${loadout.lanes[lane] === id ? 'selected' : ''}>${escapeHtml(championName(id))}</option>`).join('')}</select>
    </label>`).join('')}</div>`;
  const cards = LANES.map((lane) => {
    const championId = loadout.lanes[lane];
    const build = loadout.items[championId] ?? [];
    const recommended = loadout.recommended?.[championId] ?? [];
    const runes = loadout.runes?.[championId] ?? {};
    const slots = build.map((itemId, index) => {
      const item = itemById.get(itemId);
      const move = (step, symbol, hint) => `<button class="slot-move" type="button" data-move-champion="${escapeHtml(championId)}" data-move-slot="${index}" data-move-step="${step}" title="${hint}" ${disabled || index + step < 0 || index + step > 5 ? 'disabled' : ''}>${symbol}</button>`;
      return `<div class="loadout-slot" title="${escapeHtml(item ? `${item.plain ? `${item.plain} — ` : ''}${item.stats}${item.passive ? ` — ${item.passive}` : ''}` : 'Để trống: máy chọn món hợp lý theo tướng và đội đối thủ')}">
        <span class="slot-head">${move(-1, '◀', 'Mua sớm hơn')}<span>Món ${index + 1}${recommended[index] && recommended[index] === itemId ? ' ★' : ''}</span>${move(1, '▶', 'Mua muộn hơn')}</span>
        <select class="text-input" data-champion="${escapeHtml(championId)}" data-slot="${index}" ${disabled}>${itemOptions(itemId, recommended)}</select>
        <small>${escapeHtml(item?.stats ?? 'Máy chọn khi vào trận')}</small>
      </div>`;
    }).join('');
    return `<article class="loadout-champion">
      <h4>${aram ? '' : `${LANE_LABELS[lane]} · `}${escapeHtml(championName(championId))}</h4>
      <div class="loadout-extras">
        <label><span>Trang phục</span><select class="text-input" data-skin="${escapeHtml(championId)}" ${disabled}>${skinOptions(championId, loadout.skins?.[championId])}</select></label>
        <label><span>Ngọc chính</span><select class="text-input" data-keystone="${escapeHtml(championId)}" ${disabled}>${keystoneOptions(runes.keystone)}</select></label>
        <label><span>Nhánh phụ</span><select class="text-input" data-secondary="${escapeHtml(championId)}" ${disabled}>${secondaryOptions(runes.keystone, runes.secondary)}</select></label>
      </div>
      <div class="loadout-slots">${slots}</div>
    </article>`;
  }).join('');
  return `${seriesHeader(series)}
    <section class="lobby-pick loadout">
      <h3>${aram ? 'Trang bị, ngọc &amp; trang phục' : 'Xếp vị trí, trang bị, ngọc &amp; trang phục'} (chỉ bạn thấy)</h3>
      <p>Đội đối thủ: <strong>${enemyPicks.map((id) => escapeHtml(championName(id))).join(', ')}</strong>. Máy đã gợi ý sẵn (★ là đồ đề xuất như trong game) theo tướng và đội đối thủ; đổi ô nào tuỳ bạn, chọn "Máy tự chọn" để máy điền. Trang bị mua theo thứ tự Món 1 → Món 6 khi đủ vàng; ngọc hợp tướng giúp mạnh hơn, trang phục và mẫu mắt chỉ để đẹp.</p>
      <label class="loadout-ward"><span>Mẫu mắt của bạn</span><select id="loadout-ward" class="text-input" ${disabled}>${cosmetics.wards.map((ward) => `<option value="${ward.id}" ${ward.id === Number(loadout.ward) ? 'selected' : ''}>${escapeHtml(ward.name)}</option>`).join('')}</select></label>
      ${laneRows}
      ${cards}
      <div class="loadout-actions">
        <button id="loadout-auto" class="button button-secondary" type="button" ${disabled}>Dùng đồ đề xuất cho tất cả</button>
        <button id="loadout-ready" class="button ${self?.ready ? 'button-secondary' : 'button-primary'}" type="button">${self?.ready ? 'Hủy sẵn sàng' : 'Sẵn sàng vào trận'}</button>
      </div>
      <div class="lobby-wait">${opponent?.ready ? `${escapeHtml(opponent.name)} đã sẵn sàng.` : `${escapeHtml(opponent?.name ?? 'Đối thủ')} đang chuẩn bị trang bị…`}</div>
    </section>`;
}

let aramSwapSlot = 0;

function renderAramPick(series) {
  const game = series.current;
  const aram = game.aram;
  const self = roomState.players.find((player) => player.isSelf);
  const opponent = roomState.players.find((player) => !player.isSelf);
  if (!aram) return `${seriesHeader(series)}<p class="lobby-wait">Đang chia tướng…</p>`;
  aramSwapSlot = Math.min(aramSwapSlot, aram.roll.length - 1);
  const rows = aram.roll.map((championId, slot) => `<li class="aram-slot${slot === aramSwapSlot ? ' selected' : ''}">
      <label><input type="radio" name="aram-slot" value="${slot}" ${slot === aramSwapSlot ? 'checked' : ''}> <strong>${escapeHtml(championName(championId))}</strong></label>
      <button class="copy-button" type="button" data-reroll="${slot}" ${aram.rerolls > 0 ? '' : 'disabled'}>🎲 Đổi</button>
    </li>`).join('');
  const bench = aram.bench.length
    ? aram.bench.map((championId) => `<button class="aram-bench-champion" type="button" data-bench="${escapeHtml(championId)}">${escapeHtml(championName(championId))}</button>`).join('')
    : '<span class="lobby-wait">Chưa có tướng nào trên ghế dự bị. Tướng bị đổi sẽ nằm ở đây.</span>';
  return `${seriesHeader(series)}
    <div class="turn-banner"><span class="turn-indicator"></span><span class="turn-banner-message"><strong>Chia tướng ngẫu nhiên.</strong> Còn ${aram.rerolls} lượt đổi. Chọn một ô rồi bấm tướng trên ghế dự bị để đổi.</span>${timerMarkup()}</div>
    <section class="lobby-pick aram-pick">
      <h3>Đội của bạn</h3>
      <ol class="aram-roll">${rows}</ol>
      <h3>Ghế dự bị chung</h3>
      <div class="aram-bench">${bench}</div>
      <div class="loadout-actions">
        <button id="aram-ready" class="button ${self?.ready ? 'button-secondary' : 'button-primary'}" type="button">${self?.ready ? 'Hủy sẵn sàng' : 'Chốt đội hình'}</button>
      </div>
      <div class="lobby-wait">${opponent?.ready ? `${escapeHtml(opponent.name)} đã chốt đội hình.` : `${escapeHtml(opponent?.name ?? 'Đối thủ')} đang chọn tướng…`}</div>
    </section>`;
}

function teamSheet(team, side, hud) {
  const players = hud?.players?.[side] ?? [];
  return `<section class="team-sheet team-sheet-${side}">
    <h4>${escapeHtml(SIDE_LABELS[side])} · ${escapeHtml(team.name)}${team.ward ? ` <small>· ${escapeHtml(team.ward)}</small>` : ''}</h4>
    ${LANES.map((lane) => {
      const championId = team.lanes[lane];
      const page = team.runePages?.[championId];
      return `<div class="team-sheet-row"><span>${roomState?.series?.mode === 'aram' ? '' : LANE_LABELS[lane]}</span><strong>${escapeHtml(team.skinNames?.[championId] ?? championName(championId))}</strong><small>${page ? `${escapeHtml(page.keystone)} · ${escapeHtml(page.secondary)} — ` : ''}${(team.items[championId] ?? []).map((id) => escapeHtml(itemName(id))).join(' · ')}</small></div>`;
    }).join('')}
  </section>`;
}

const DRAGON_NAMES = { infernal: 'Hỏa', mountain: 'Thổ', ocean: 'Thủy', cloud: 'Phong', hextech: 'Hextech', chemtech: 'Hóa Kỹ' };

function renderHud(battle, game, aram) {
  const hud = battle.hud;
  if (!hud) return '';
  const side = (key) => {
    const extras = aram ? '' : `<span>🐉 ${hud.dragons[key].map((element) => DRAGON_NAMES[element]).join(', ') || '—'}</span>
      <span>Ấu Trùng ${hud.grubs[key]} · Sứ Giả ${hud.heralds[key]} · Baron ${hud.barons[key]}</span>`;
    return `<div class="hud-team hud-${key}">
      <strong>${escapeHtml(game[key].name)}</strong>
      <span class="hud-big">${hud.kills[key]}</span>
      <span>🏰 ${hud.towers[key]} · 💰 ${(hud.gold[key] / 1000).toFixed(1)}k${aram ? '' : ` · 👁 ${hud.wards[key]}`}</span>
      ${extras}
    </div>`;
  };
  const buffs = [
    hud.soul ? `${SIDE_LABELS[hud.soul.side]}: Linh Hồn ${DRAGON_NAMES[hud.soul.element]} Long` : '',
    hud.baron ? `Bùa Baron ${SIDE_LABELS[hud.baron.side]} còn ${hud.baron.remaining}` : '',
    hud.elder ? `Bùa Rồng Ngàn Tuổi ${SIDE_LABELS[hud.elder.side]} còn ${hud.elder.remaining}` : '',
  ].filter(Boolean);
  const OBJECTIVE_HUD = { dragon: '🐉 Rồng', grubs: '🪲 Ấu Trùng', herald: '👁 Sứ Giả', baron: '🟣 Baron', elder: '🔥 Ngàn Tuổi' };
  const timers = Object.entries(hud.objectives ?? {})
    .map(([key, value]) => `<span class="hud-timer${value === 'up' ? ' hud-timer-up' : ''}">${OBJECTIVE_HUD[key]} ${value === 'up' ? 'đang có' : escapeHtml(value)}</span>`)
    .join('');
  const rows = (key) => (hud.players[key] ?? []).map((player) => `<tr class="hud-row-${key}">
      <td>${aram ? '' : `${LANE_LABELS[player.lane]} · `}${escapeHtml(player.skin ?? player.name)}</td>
      <td>${player.level}</td><td>${player.kills}/${player.deaths}/${player.assists}</td><td>${player.cs}</td><td>${(player.gold / 1000).toFixed(1)}k</td>
      <td class="hud-items">${player.items.map((id) => escapeHtml(itemName(id))).join(', ') || '—'}</td>
    </tr>`).join('');
  return `<section class="battle-hud" aria-label="Bảng thông số trực tiếp">
    <div class="hud-top">${side('blue')}<div class="hud-clock">${escapeHtml(hud.time)}${buffs.length ? `<small>${buffs.map(escapeHtml).join('<br>')}</small>` : ''}</div>${side('red')}</div>
    ${timers ? `<div class="hud-timers">${timers}</div>` : ''}
    <details class="hud-details" ${openBattleDetails.has('hud') ? 'open' : ''} data-key="hud">
      <summary>Bảng KDA · lính · vàng · trang bị</summary>
      <table><thead><tr><th>Tướng</th><th>Cấp</th><th>KDA</th><th>Lính</th><th>Vàng</th><th>Trang bị</th></tr></thead>
      <tbody>${rows('blue')}${rows('red')}</tbody></table>
    </details>
  </section>`;
}

function battleEvent(event, index, gameNumber) {
  if (event.kind === 'note') {
    return `<div class="battle-note"><span class="battle-time">${escapeHtml(event.time)}</span><span>${escapeHtml(event.outcome)}</span></div>`;
  }
  const key = `${gameNumber}:${index}`;
  const winnerClass = event.winner ? ` battle-event-${event.winner}` : '';
  const groups = event.groups?.length
    ? `<details class="battle-details" data-key="${escapeHtml(key)}" ${openBattleDetails.has(key) ? 'open' : ''}>
        <summary>Phân tích 13 nhóm (điểm dương nghiêng về Xanh)</summary>
        <table><thead><tr><th>Nhóm</th><th>Trọng số</th><th>Điểm</th><th>Lý do</th></tr></thead><tbody>
        ${event.groups.map((group) => `<tr><td>${escapeHtml(group.label)}</td><td>${group.weight}%</td><td class="${group.score > 0 ? 'score-blue' : group.score < 0 ? 'score-red' : ''}">${group.score > 0 ? '+' : ''}${group.score.toFixed(2)}</td><td>${escapeHtml(group.why)}</td></tr>`).join('')}
        </tbody></table>
      </details>`
    : '';
  return `<article class="battle-event${winnerClass}">
    <div class="battle-event-head"><span class="battle-time">${escapeHtml(event.time)}</span><strong>${escapeHtml(event.title)}</strong><span class="battle-score">Hạ gục ${event.kills.blue}–${event.kills.red} · Trụ ${event.towers.blue}–${event.towers.red} · Vàng ${(event.gold.blue / 1000).toFixed(1)}k–${(event.gold.red / 1000).toFixed(1)}k</span></div>
    ${event.matchup ? `<div class="battle-matchup">${escapeHtml(event.matchup)}</div>` : ''}
    <p class="battle-outcome">${escapeHtml(event.outcome)}</p>
    ${event.highlights?.length ? `<ul class="battle-highlights">${event.highlights.map((line) => `<li>${escapeHtml(line)}</li>`).join('')}</ul>` : ''}
    ${event.reasons?.length ? `<ul class="battle-reasons">${event.reasons.map((reason) => `<li>${escapeHtml(reason)}</li>`).join('')}</ul>` : ''}
    ${event.curveText ? `<p class="battle-curve">Theo cấp: ${escapeHtml(event.curveText)}</p>` : ''}
    ${groups}
  </article>`;
}

function renderBattle(series) {
  const game = series.current;
  const battle = game.battle;
  if (!battle) return seriesHeader(series);
  const self = roomState.players.find((player) => player.isSelf);
  const opponent = roomState.players.find((player) => !player.isSelf);
  const events = battle.events.map((event, index) => battleEvent(event, index, game.number)).reverse().join('');
  let resultBlock = '';
  if (battle.result) {
    const winnerSide = battle.result.winner;
    const winner = game[winnerSide];
    resultBlock = `<div class="result-banner">
      <h2>${escapeHtml(winner.name)} (${SIDE_LABELS[winnerSide]}) thắng Game ${game.number}!</h2>
      <p>Thời lượng ${escapeHtml(battle.result.duration)} · Hạ gục ${battle.result.kills.blue}–${battle.result.kills.red}</p>`;
    if (roomState.phase === 'finished') {
      const champion = roomState.players.find((player) => player.id === roomState.winnerId);
      resultBlock += `<p><strong>${escapeHtml(champion?.name ?? winner.name)} thắng chung cuộc ${Math.max(game.blue.wins, game.red.wins)}–${Math.min(game.blue.wins, game.red.wins)}.</strong></p>
        <button id="rematch-button" class="button button-primary rematch-button">Chơi BO5 mới</button>`;
    } else if (roomState.phase === 'intermission') {
      resultBlock += `<p>Game tiếp theo: người thua game này được làm bên Xanh (chọn trước). Tướng đã chọn sẽ bị khoá (Fearless).</p>
        <button id="next-game" class="button ${self?.ready ? 'button-secondary' : 'button-primary'} rematch-button">${self?.ready ? 'Hủy sẵn sàng' : 'Sẵn sàng game tiếp theo'}</button>
        <p class="lobby-wait">${opponent?.ready ? `${escapeHtml(opponent.name)} đã sẵn sàng.` : `Đang chờ ${escapeHtml(opponent?.name ?? 'đối thủ')}…`}</p>`;
    } else {
      resultBlock += '<p class="lobby-wait">Đối thủ vẫn đang xem trận…</p>';
    }
    resultBlock += '</div>';
  }
  const progress = battle.complete || battle.skipped
    ? ''
    : `<div class="turn-banner"><span class="turn-indicator"></span><span class="turn-banner-message"><strong>Trận đấu đang diễn ra…</strong></span></div>`;
  const aram = series.mode === 'aram';
  return `${seriesHeader(series)}
    ${renderHud(battle, game, aram)}
    ${resultBlock}
    ${progress}
    <details class="team-sheets-wrap" ${openBattleDetails.has('sheets') ? 'open' : ''} data-key="sheets"><summary>Đội hình, ngọc &amp; trang bị đã chọn</summary>
    <div class="team-sheets">${teamSheet(battle.teams.blue, 'blue')}${teamSheet(battle.teams.red, 'red')}</div></details>
    <div class="history-head"><h3>Diễn biến trận đấu</h3><span class="guess-count">${battle.events.filter((event) => event.kind !== 'note').length} SỰ KIỆN</span></div>
    <div class="battle-timeline">${events || '<div class="empty-history">Trận đấu bắt đầu…</div>'}</div>`;
}

function renderSeriesGames(series) {
  if (!series?.games.length) return '';
  const rows = series.games.map((game) => {
    const winner = game[game.winner];
    const line = (team) => LANES.map((lane) => championName(team.lanes[lane])).join(', ');
    return `<article class="match-history-entry">
      <span>Game ${game.number} · ${escapeHtml(game.duration)} · Hạ gục ${game.kills.blue}–${game.kills.red}</span>
      <strong>${escapeHtml(winner.name)} (${SIDE_LABELS[game.winner]}) thắng</strong>
      <span>Xanh ${escapeHtml(game.blue.name)}: ${escapeHtml(line(game.blue))}</span>
      <span>Đỏ ${escapeHtml(game.red.name)}: ${escapeHtml(line(game.red))}</span>
    </article>`;
  }).join('');
  return `<div class="history-head"><h3>Các game trong loạt BO5</h3><span class="guess-count">${series.games.length} GAME</span></div><div class="match-history-list series-games">${rows}</div>`;
}

function renderDraftMain() {
  const series = roomState.series;
  if (!series?.current) return '<p class="lobby-wait">Đang tạo loạt BO5…</p>';
  if (roomState.phase === 'drafting') return renderDrafting(series);
  if (roomState.phase === 'aramPick') return renderAramPick(series);
  if (roomState.phase === 'loadout') return renderLoadout(series);
  return renderBattle(series);
}

function currentLoadout() {
  const loadout = roomState.series?.current?.loadout;
  return loadout ? {
    lanes: { ...loadout.lanes },
    items: Object.fromEntries(Object.entries(loadout.items).map(([id, build]) => [id, [...build]])),
    runes: structuredClone(loadout.runes ?? {}),
    skins: { ...(loadout.skins ?? {}) },
    ward: loadout.ward ?? 0,
  } : null;
}

function sendLoadout(loadout) {
  socket.emit('draft:loadout', loadout, (response) => {
    if (!response?.ok) {
      showToast(response?.error ?? 'Không lưu được lựa chọn.');
      renderRoom();
    }
  });
}

function setupDraftControls() {
  const series = roomState.series;
  if (!series?.current) return;
  if (roomState.phase === 'drafting') {
    const locked = new Set([
      ...series.locked,
      ...series.current.draft.bans.blue, ...series.current.draft.bans.red,
      ...series.current.draft.picks.blue, ...series.current.draft.picks.red,
    ]);
    pendingDraftChampionId = null;
    setupChampionPicker('draft-champion', (champion) => { pendingDraftChampionId = champion.id; }, () => ({
      ids: locked,
      message: 'Tướng này đã bị cấm, đã được chọn hoặc bị khoá Fearless.',
    }));
    const confirm = () => {
      const input = document.querySelector('#draft-champion');
      const champion = champions.find((item) => item.id === pendingDraftChampionId)
        ?? champions.find((item) => item.name.toLowerCase() === input.value.trim().toLowerCase());
      if (!champion) return showToast('Chọn một tướng có trong danh sách.');
      if (locked.has(champion.id)) return showToast('Tướng này không còn khả dụng.');
      emitWithAck('draft:select', { championId: champion.id });
    };
    document.querySelector('#draft-confirm')?.addEventListener('click', confirm);
    document.querySelector('#draft-champion')?.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.defaultPrevented) return;
      event.preventDefault();
      confirm();
    });
    if (roomState.timerSeconds) {
      updateTimerDisplay();
      timerInterval = setInterval(updateTimerDisplay, 250);
    }
  }
  if (roomState.phase === 'loadout') {
    roomScreen.querySelectorAll('select[data-lane]').forEach((select) => {
      select.addEventListener('change', () => {
        const loadout = currentLoadout();
        const lane = select.dataset.lane;
        const previous = loadout.lanes[lane];
        const swapLane = LANES.find((candidate) => loadout.lanes[candidate] === select.value);
        loadout.lanes[lane] = select.value;
        if (swapLane && swapLane !== lane) loadout.lanes[swapLane] = previous;
        sendLoadout(loadout);
      });
    });
    roomScreen.querySelectorAll('select[data-slot]').forEach((select) => {
      select.addEventListener('change', () => {
        const loadout = currentLoadout();
        loadout.items[select.dataset.champion][Number(select.dataset.slot)] = select.value || null;
        sendLoadout(loadout);
      });
    });
    roomScreen.querySelectorAll('button[data-move-slot]').forEach((button) => {
      button.addEventListener('click', () => {
        const loadout = currentLoadout();
        const build = loadout.items[button.dataset.moveChampion];
        const from = Number(button.dataset.moveSlot);
        const to = from + Number(button.dataset.moveStep);
        if (!build || to < 0 || to >= build.length) return;
        [build[from], build[to]] = [build[to], build[from]];
        sendLoadout(loadout);
      });
    });
    document.querySelector('#loadout-auto')?.addEventListener('click', () => {
      const loadout = currentLoadout();
      const recommended = roomState.series.current.loadout.recommended ?? {};
      for (const championId of Object.keys(loadout.items)) loadout.items[championId] = [...(recommended[championId] ?? Array(6).fill(null))];
      sendLoadout(loadout);
    });
    roomScreen.querySelectorAll('select[data-skin]').forEach((select) => {
      select.addEventListener('change', () => {
        const loadout = currentLoadout();
        loadout.skins[select.dataset.skin] = Number(select.value);
        sendLoadout(loadout);
      });
    });
    roomScreen.querySelectorAll('select[data-keystone]').forEach((select) => {
      select.addEventListener('change', () => {
        const loadout = currentLoadout();
        const championId = select.dataset.keystone;
        const page = loadout.runes[championId];
        page.keystone = select.value;
        const primary = cosmetics.runes.find((tree) => tree.keystones.some((rune) => rune.key === page.keystone));
        if (page.secondary === primary?.key) page.secondary = cosmetics.runes.find((tree) => tree.key !== primary.key).key;
        sendLoadout(loadout);
      });
    });
    roomScreen.querySelectorAll('select[data-secondary]').forEach((select) => {
      select.addEventListener('change', () => {
        const loadout = currentLoadout();
        loadout.runes[select.dataset.secondary].secondary = select.value;
        sendLoadout(loadout);
      });
    });
    document.querySelector('#loadout-ward')?.addEventListener('change', (event) => {
      const loadout = currentLoadout();
      loadout.ward = Number(event.target.value);
      sendLoadout(loadout);
    });
    document.querySelector('#loadout-ready')?.addEventListener('click', () => emitWithAck('draft:ready', {}));
  }
  if (roomState.phase === 'aramPick') {
    roomScreen.querySelectorAll('input[name="aram-slot"]').forEach((input) => {
      input.addEventListener('change', () => {
        aramSwapSlot = Number(input.value);
        roomScreen.querySelectorAll('.aram-slot').forEach((row, index) => row.classList.toggle('selected', index === aramSwapSlot));
      });
    });
    roomScreen.querySelectorAll('[data-reroll]').forEach((button) => {
      button.addEventListener('click', () => emitWithAck('aram:reroll', { slot: Number(button.dataset.reroll) }));
    });
    roomScreen.querySelectorAll('[data-bench]').forEach((button) => {
      button.addEventListener('click', () => emitWithAck('aram:swap', { slot: aramSwapSlot, championId: button.dataset.bench }));
    });
    document.querySelector('#aram-ready')?.addEventListener('click', () => emitWithAck('draft:ready', {}));
    if (roomState.timerSeconds) {
      updateTimerDisplay();
      timerInterval = setInterval(updateTimerDisplay, 250);
    }
  }
  document.querySelector('#next-game')?.addEventListener('click', () => emitWithAck('draft:ready', {}));
  roomScreen.querySelectorAll('.battle-details, .hud-details, .team-sheets-wrap').forEach((details) => {
    details.addEventListener('toggle', () => {
      if (details.open) openBattleDetails.add(details.dataset.key);
      else openBattleDetails.delete(details.dataset.key);
    });
  });
}

function submitGuess() {
  const guessInput = document.querySelector('#guess-champion');
  const champion = champions.find((item) => item.name.toLowerCase() === guessInput.value.trim().toLowerCase());
  if (!champion) return showToast('Chọn một tướng có trong danh sách.');
  if (roomState.log.some((entry) => entry.championId === champion.id)) {
    return showToast('Vị tướng này đã được đoán trong ván đấu.');
  }
  emitWithAck('room:guess', { championId: champion.id }, () => { guessInput.value = ''; });
}

async function loadChampions() {
  document.querySelector('#create-room').disabled = true;
  document.querySelector('#join-room').disabled = true;
  try {
    const response = await fetch('/api/champions');
    if (!response.ok) throw new Error(`Máy chủ trả về HTTP ${response.status}`);
    const payload = await response.json();
    champions = payload.champions;
    championById = new Map(champions.map((champion) => [champion.id, champion]));
    const itemResponse = await fetch('/api/items');
    if (!itemResponse.ok) throw new Error(`Máy chủ trả về HTTP ${itemResponse.status}`);
    items = (await itemResponse.json()).items;
    itemById = new Map(items.map((item) => [item.id, item]));
    const cosmeticsResponse = await fetch('/api/cosmetics');
    if (!cosmeticsResponse.ok) throw new Error(`Máy chủ trả về HTTP ${cosmeticsResponse.status}`);
    cosmetics = await cosmeticsResponse.json();
    document.querySelector('#create-room').disabled = false;
    document.querySelector('#join-room').disabled = false;
  } catch (error) {
    showHomeError(`Không tải được danh sách tướng: ${error.message}`);
    document.querySelector('#create-room').disabled = true;
    document.querySelector('#join-room').disabled = true;
  }
}

loadChampions();
