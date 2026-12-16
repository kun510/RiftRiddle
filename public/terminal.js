// Terminal-styled client for the TFT 1v1 mode. To a passer-by it looks like a shell session running
// a deploy tool: no images, no sounds, keyboard driven, and `Esc Esc` swaps in a fake `tail -f` log.
const CELL_WIDTH = 13;
const BOARD_ROWS = ['a', 'b', 'c'];
const FAKE_TITLE = 'zsh — ~/projects/api-gateway';
const FAKE_FAVICON = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="5" fill="#1b1f23"/><path d="M7 9l7 7-7 7" stroke="#3fb950" stroke-width="3" fill="none"/><path d="M17 23h9" stroke="#c9d1d9" stroke-width="3"/></svg>')}`;

const esc = (value) => String(value).replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const pad = (text, width) => {
  const value = String(text);
  return value.length >= width ? value.slice(0, width) : value + ' '.repeat(width - value.length);
};
const clock = (ms = Date.now()) => new Date(ms).toTimeString().slice(0, 8);
const mmss = (ms) => {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};
const costClass = (cost) => `c${cost}`;
const BOSS_PATHS = ['/v1/orders', '/v1/users/me', '/v1/auth/refresh', '/healthz', '/v2/invoices', '/v1/catalog?page=3', '/v1/payments/webhook', '/metrics'];
const BOSS_METHODS = ['GET', 'GET', 'GET', 'POST', 'PUT'];

export function createTerminal({ socket, getRoom, applyRoom, getItemName: baseItemName, onLeave, sendChat }) {
  const getItemName = (id) => {
    if (id === 'dup') return 'Nhân bản tướng';
    if (id === 'shovel') return 'Xẻng (+1 đội hình, mở hàng c)';
    if (id === 'pan') return 'Chảo (+1 ô đồ)';
    if (String(id).startsWith('emb:')) return `Ấn ${String(id).slice(4)}`;
    return baseItemName(id);
  };
  const screen = document.querySelector('#tft-screen');
  const view = document.querySelector('#term-view');
  const input = document.querySelector('#term-cmd');
  const bossScreen = document.querySelector('#boss-screen');
  const bossView = document.querySelector('#boss-view');
  const faviconLink = document.querySelector('link[rel="icon"]') ?? Object.assign(document.createElement('link'), { rel: 'icon' });
  if (!faviconLink.isConnected) document.head.append(faviconLink);

  const local = {
    cursor: { row: 1, col: 2 },
    held: null,
    selectedItem: 0,
    detail: false,
    fight: null,
    boss: false,
    lastEsc: 0,
    messages: [],
    visible: false,
    receivedAt: Date.now(),
    originalTitle: document.title,
    originalFavicon: faviconLink.getAttribute('href'),
    bossLines: [],
    bossTimer: null,
    tick: null,
    pending: 0,
    chain: Promise.resolve(),
  };

  // ---------- Messages ----------
  const say = (text, tone = 'ok') => {
    local.messages.push({ at: Date.now(), text, tone });
    if (local.messages.length > 7) local.messages.shift();
    render();
  };
  const fail = (text) => say(text, 'err');

  // ---------- Cursor / board helpers ----------
  const boardRows = () => getRoom()?.tft?.me?.rows ?? 2;
  const cellAt = ({ row, col }) => (row < boardRows() ? `${BOARD_ROWS[row]}${col + 1}` : `z${(row - boardRows()) * 5 + col + 1}`);
  const rowLength = (row) => (row === boardRows() + 1 ? 4 : 5);
  const unitAt = (pos) => getRoom()?.tft?.me?.units.find((unit) => unit.pos === pos) ?? null;

  const send = (action) => new Promise((resolve) => {
    socket.timeout(8000).emit('tft:act', action, (error, response) => {
      if (error) { fail('timeout: no response from server'); resolve(null); return; }
      if (!response?.ok) { fail(response?.error ?? 'error'); resolve(null); return; }
      if (response.room) applyRoom(response.room);
      say(`✔ ${response.message ?? 'ok'}`);
      for (const line of response.extra ?? []) say(`✔ ${line}`);
      resolve(response);
    });
  });

  // Actions go out one at a time and in order, so a slow reply can never be overtaken by (or merged with) the next key press.
  const act = (action) => {
    local.pending += 1;
    render();
    const run = local.chain.then(() => send(action));
    local.chain = run.catch(() => null).then(() => { local.pending -= 1; render(); });
    return run;
  };

  // ---------- Commands ----------
  const copyCode = async () => {
    const code = getRoom()?.code;
    if (!code) return;
    let copied = false;
    try { await navigator.clipboard.writeText(code); copied = true; } catch { /* fall back below */ }
    if (!copied) {
      const area = document.createElement('textarea');
      area.value = code;
      area.style.cssText = 'position:fixed;opacity:0';
      document.body.append(area);
      area.select();
      try { copied = document.execCommand('copy'); } catch { copied = false; }
      area.remove();
    }
    say(copied ? `copied session code ${code}` : `copy failed — code: ${code}`, copied ? 'ok' : 'err');
  };

  const HELP = [
    'keys: 1-5 buy · D roll · F xp · L lock · arrows move cursor · Enter pick up / drop',
    '      E sell · X select item · C equip item · V strip items · Y copy code · R ready · Tab fight details · ` command line · Esc Esc hide',
    'cmds: buy N · roll · xp · lock · sell [cell] · move A B · item N [cell] · strip [cell] · copy · bot easy|normal|hard · unbot · pick N',
    '      ready · logs · say TEXT · rematch · help · exit',
  ];

  const runCommand = async (line) => {
    const [command, ...args] = line.trim().split(/\s+/);
    const room = getRoom();
    const tft = room?.tft;
    switch ((command ?? '').toLowerCase()) {
      case '': return;
      case 'help': case '?': HELP.forEach((text) => say(text, 'dim')); return;
      case 'clear': local.messages = []; render(); return;
      case 'exit': case 'quit': onLeave(); return;
      case 'logs': case 'scout': local.detail = !local.detail; render(); return;
      case 'say': {
        const text = args.join(' ');
        if (text) sendChat(text);
        return;
      }
      case 'rematch': socket.emit('room:rematch', {}, (response) => { if (!response?.ok) fail(response?.error ?? 'error'); }); return;
      case 'ready': case 'r': await readyToggle(); return;
      case 'bot': botSlot(args[0] ?? 'normal'); return;
      case 'unbot': botSlot(null); return;
      case 'buy': case 'b': return tft?.stage === 'init' ? act({ type: 'pick', slot: args[0] }) : act({ type: 'buy', slot: args[0] });
      case 'pick': return act({ type: 'pick', slot: args[0] });
      case 'roll': case 'd': return act({ type: 'roll' });
      case 'xp': case 'f': return act({ type: 'xp' });
      case 'lock': case 'l': return act({ type: 'lock' });
      case 'sell': case 'e': return act({ type: 'sell', target: args[0] ?? cellAt(local.cursor) });
      case 'move': case 'mv': return act({ type: 'move', from: args[0], to: args[1] });
      case 'strip': case 'v': return act({ type: 'strip', target: args[0] ?? cellAt(local.cursor) });
      case 'copy': case 'y': await copyCode(); return;
      case 'item': case 'i': return act({ type: 'item', item: args[0], target: args[1] ?? cellAt(local.cursor) });
      default: fail(`command not found: ${command} (try 'help')`);
    }
  };

  const botSlot = (level) => {
    const done = (response) => { if (!response?.ok) fail(response?.error ?? 'error'); };
    if (level) socket.emit('room:bot:add', { level }, done);
    else socket.emit('room:bot:remove', {}, done);
  };

  const readyToggle = async () => {
    const room = getRoom();
    if (!room) return;
    if (room.phase === 'lobby' || room.phase === 'finished') {
      if (room.phase === 'finished') { socket.emit('room:rematch', {}, () => {}); return; }
      socket.emit('room:ready', {}, (response) => { if (!response?.ok) fail(response?.error ?? 'error'); });
      return;
    }
    await act({ type: 'ready' });
  };

  // ---------- Keyboard ----------
  const toggleBoss = () => {
    local.boss = !local.boss;
    bossScreen.classList.toggle('hidden', !local.boss);
    screen.classList.toggle('hidden', local.boss || !local.visible);
    if (local.boss) {
      input.blur();
      local.bossTimer ??= setInterval(addBossLine, 650);
      while (local.bossLines.length < 28) addBossLine();
    } else {
      clearInterval(local.bossTimer);
      local.bossTimer = null;
      render();
    }
  };

  const addBossLine = () => {
    const now = new Date();
    const stamp = now.toISOString().replace('T', ' ').slice(0, 19);
    const path = BOSS_PATHS[Math.floor(Math.random() * BOSS_PATHS.length)];
    const method = BOSS_METHODS[Math.floor(Math.random() * BOSS_METHODS.length)];
    const status = Math.random() < 0.9 ? 200 : Math.random() < 0.5 ? 204 : 502;
    local.bossLines.push(`10.0.${Math.floor(Math.random() * 6)}.${Math.floor(Math.random() * 90) + 10} - - [${stamp}] "${method} ${path} HTTP/1.1" ${status} ${Math.floor(Math.random() * 4000)} ${Math.floor(Math.random() * 40) + 2}ms`);
    if (local.bossLines.length > 60) local.bossLines.shift();
    bossView.textContent = `$ tail -f /var/log/api-gateway/access.log\n${local.bossLines.join('\n')}`;
    bossScreen.scrollTop = bossScreen.scrollHeight;
  };

  const onKey = async (event) => {
    if (!local.visible) return;
    if (event.key === 'Escape') {
      const now = Date.now();
      if (now - local.lastEsc < 550) { local.lastEsc = 0; toggleBoss(); event.preventDefault(); return; }
      local.lastEsc = now;
      if (!local.boss) {
        local.held = null;
        input.blur();
        render();
      }
      return;
    }
    if (local.boss) return;
    const typing = document.activeElement === input;
    if (typing) {
      if (event.key === 'Enter') {
        const line = input.value;
        input.value = '';
        say(`$ ${line}`, 'dim');
        await runCommand(line);
        event.preventDefault();
      }
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) {
      if (event.key.toLowerCase() === 'k' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); input.focus(); }
      return;
    }
    const room = getRoom();
    const tft = room?.tft;
    // IME layouts (Unikey/Telex...) can report 'Process' or 'Dead' instead of the letter: fall back to the physical key.
    const odd = ['Process', 'Dead', 'Unidentified'].includes(event.key);
    const key = (odd ? event.code.replace(/^Key|^Digit|^Numpad/, '') : event.key).toLowerCase();
    if (event.repeat && !key.startsWith('arrow')) return;
    if (key === '`' || key === '/' || key === ':') { event.preventDefault(); input.focus(); return; }
    if (key === 'tab') { event.preventDefault(); local.detail = !local.detail; render(); return; }
    if (key === 'r') { event.preventDefault(); await readyToggle(); return; }
    if (key === 'y') { event.preventDefault(); await copyCode(); return; }
    if (room?.phase === 'lobby' && isLobbyMode(room) && /^[0-3]$/.test(key)) { botSlot(key === '0' ? null : ['easy', 'normal', 'hard'][Number(key) - 1]); return; }
    if (tft?.stage === 'init') {
      if (/^[0-9]$/.test(key)) await act({ type: 'pick', slot: key === '0' ? 10 : key });
      return;
    }
    if (room?.phase !== 'tft' || tft?.stage !== 'plan') return;
    if (/^[1-5]$/.test(key)) { await act({ type: 'buy', slot: key }); return; }
    switch (key) {
      case 'd': await act({ type: 'roll' }); return;
      case 'f': await act({ type: 'xp' }); return;
      case 'l': await act({ type: 'lock' }); return;
      case 'e': await act({ type: 'sell', target: cellAt(local.cursor) }); return;
      case 'v': await act({ type: 'strip', target: cellAt(local.cursor) }); return;
      case 'x': local.selectedItem = (local.selectedItem + 1) % Math.max(1, tft.me.items.length); render(); return;
      case 'c':
        await act({ type: 'item', item: local.selectedItem + 1, target: cellAt(local.cursor) });
        local.selectedItem = 0;
        return;
      case 'arrowup': local.cursor.row = Math.max(0, local.cursor.row - 1); break;
      case 'arrowdown': local.cursor.row = Math.min(boardRows() + 1, local.cursor.row + 1); break;
      case 'arrowleft': local.cursor.col = Math.max(0, local.cursor.col - 1); break;
      case 'arrowright': local.cursor.col = Math.min(4, local.cursor.col + 1); break;
      case 'enter': case ' ': {
        event.preventDefault();
        const here = cellAt(local.cursor);
        if (local.held == null) {
          if (unitAt(here)) local.held = here;
          else fail('empty cell');
        } else {
          const from = local.held;
          local.held = null;
          if (from !== here) await act({ type: 'move', from, to: here });
        }
        render();
        return;
      }
      default: return;
    }
    local.cursor.col = Math.min(local.cursor.col, rowLength(local.cursor.row) - 1);
    event.preventDefault();
    render();
  };

  document.addEventListener('keydown', onKey);

  // ---------- Rendering ----------
  const traitLine = (traits) => (traits.length
    ? traits.map((trait) => {
      const next = trait.at.find((need) => need > trait.count) ?? trait.at.at(-1);
      const label = `${trait.name} ${trait.count}/${next}`;
      return trait.tier ? `<span class="ok">${esc(label)} ✔ ${esc(trait.text)}</span>` : `<span class="dim">${esc(label)}</span>`;
    }).join('  ')
    : '<span class="dim">(none)</span>');

  const unitCell = (unit, set, selected, held) => {
    const label = unit ? `${(set[unit.id]?.n ?? unit.id).slice(0, 8)} ${unit.star}${unit.items.length ? `+${unit.items.length}` : ''}` : '·';
    const text = pad(label, CELL_WIDTH - 2).trimEnd().padEnd(CELL_WIDTH - 2);
    const cls = [unit ? costClass(set[unit.id]?.c ?? 1) : 'dim', selected ? 'cur' : '', held ? 'held' : ''].filter(Boolean).join(' ');
    return `<span class="${cls}">${esc(text)}</span>`;
  };

  const boardBlock = (player, set, interactive) => {
    const lines = [];
    const byPos = new Map(player.units.map((unit) => [unit.pos, unit]));
    const cursorCell = interactive ? cellAt(local.cursor) : null;
    for (const row of BOARD_ROWS.slice(0, player.rows ?? 2)) {
      const cells = Array.from({ length: 5 }, (_, col) => {
        const pos = `${row}${col + 1}`;
        return `│${unitCell(byPos.get(pos), set, cursorCell === pos, local.held === pos && interactive)}`;
      }).join('');
      lines.push(`   ${row}  ${cells}│`);
    }
    const bench = (start, count) => Array.from({ length: count }, (_, offset) => {
      const pos = `z${start + offset}`;
      return `│${unitCell(byPos.get(pos), set, cursorCell === pos, local.held === pos && interactive)}`;
    }).join('');
    lines.push(`  bench ${bench(1, 5)}│`);
    lines.push(`        ${bench(6, 4)}│`);
    return lines.join('\n');
  };

  const detailLine = (unit, set) => {
    if (!unit) return '<span class="dim">  (empty cell)</span>';
    const info = set[unit.id];
    const items = `${unit.items.map((id) => getItemName(id)).join(', ') || 'no items'}${unit.pans ? ` [${3 + unit.pans} slots]` : ''}`;
    return `  <span class="${costClass(info.c)}">${esc(info.n)} ${unit.star}</span> <span class="dim">${esc(info.t.join(' · '))} · ${esc(items)}</span>`;
  };

  const statusBlock = (tft, room) => {
    const me = tft.me;
    const opp = tft.opponent;
    const left = tft.phaseEndsAt ? mmss(tft.phaseEndsAt - (Date.now() - local.receivedAt + tft.serverNow)) : '';
    const streak = me.streak > 0 ? `W${me.streak}` : me.streak < 0 ? `L${-me.streak}` : '-';
    const income = me.income ? ` <span class="dim">(+${me.income.base} +${me.income.interest}int +${me.income.streak}str)</span>` : '';
    const head = tft.stage === 'plan'
      ? `stage=${tft.round}${tft.suddenDeath ? ' (sudden-death)' : ''} <span class="dim">${tft.roundType}</span>  ready: you ${me.ready ? '<span class="ok">✔</span>' : '✘'}  ${(tft.standings?.length ?? 0) > 2 ? `all ${tft.standings.filter((entry) => !entry.out && entry.ready).length}/${tft.standings.filter((entry) => !entry.out).length}` : `remote ${opp.ready ? '<span class="ok">✔</span>' : '✘'}`}`
      : tft.stage === 'combat' ? `stage=${tft.round} <span class="dim">${tft.roundType}</span>  running` : '';
    return `<span class="prompt">$</span> gw status${' '.repeat(26)}${head}
  hp: <span class="${me.hp <= 20 ? 'err' : 'ok'}">${me.hp}/${me.maxHp ?? 70}</span>   remote.hp: <span class="${opp.hp <= 20 ? 'err' : 'ok'}">${opp.hp}/${opp.maxHp ?? 70}</span> <span class="dim">(${esc(opp.name)}${opp.ghost ? ', ghost' : ''})</span>   gold: <span class="gold">${me.gold}</span>${income}   lvl: ${me.level}<span class="dim"> team ${me.units.filter((unit) => /^[ab]/.test(unit.pos)).length}/${me.cap ?? me.level}</span>${me.xpNeeded ? ` <span class="dim">(${me.xp}/${me.xpNeeded}xp)</span>` : ''}   streak: ${streak}`;
  };

  const summaryLine = (tft) => {
    const summary = tft.summary;
    if (!summary) return '';
    if (summary.type === 'pve') {
      return summary.result === 'win'
        ? `<span class="ok">✔ job ${summary.round} completed</span> <span class="dim">loot: ${summary.loot.map((id) => esc(getItemName(id))).join(', ') || '—'}</span>\n`
        : `<span class="err">✘ job ${summary.round} failed</span> <span class="dim">no loot</span>\n`;
    }
    if (summary.result === 'draw') return `<span class="warn">≈ job ${summary.round} draw</span>\n`;
    return summary.result === 'win'
      ? `<span class="ok">✔ job ${summary.round} completed → remote.hp -${summary.opponentDamage}</span>\n`
      : `<span class="err">✘ job ${summary.round} failed → local.hp -${summary.myDamage}</span>\n`;
  };

  const shopBlock = (tft) => {
    const me = tft.me;
    const set = tft.set;
    const owned = (id) => me.units.filter((unit) => unit.id === id && unit.star === 1).length;
    const lines = me.shop.map((id, index) => {
      if (!id) return `  ${index + 1}  <span class="dim">— sold —</span>`;
      const info = set[id];
      const have = owned(id);
      const hint = have >= 2 ? '  <span class="ok">← merge!</span>' : have === 1 ? `  <span class="warn">${have}/3</span>` : '';
      const afford = me.gold >= info.c ? costClass(info.c) : 'dim';
      return `  ${index + 1}  <span class="${afford}">${esc(pad(info.n, 13))}</span> $${info.c}  <span class="dim">${esc(info.t.join(' · '))}</span>${hint}`;
    });
    return `<span class="prompt">$</span> gw shop${' '.repeat(18)}<span class="dim">[D] roll -2  [F] xp -4  [L] lock${me.locked ? ' (locked)' : ''}</span>\n${lines.join('\n')}`;
  };

  const itemsLine = (tft) => {
    const items = tft.me.items;
    if (!items.length) return '  items  <span class="dim">(none)</span>';
    return `  items  ${items.map((id, index) => `<span class="${index === local.selectedItem ? 'cur' : ''}">[${index + 1}] ${esc(getItemName(id))}</span>`).join('  ')}  <span class="dim">(X chọn · C lắp · V tháo đồ khỏi tướng)</span>`;
  };

  // Formats every event of the current fight once per state update; the view only reveals them over time.
  const captureFight = (tft) => {
    const combat = tft.combat;
    const startedLocal = local.receivedAt - combat.elapsedMs;
    const mine = combat.mySide;
    const tag = (side, name) => `${side === mine ? 'worker' : 'remote'}[${esc(name)}]`;
    const lines = combat.events.map((event) => {
      const stamp = `[${clock(startedLocal + event.t * 1000)}]`;
      let text;
      if (event.k === 'hit') text = `${stamp} INFO  ${tag(event.s, event.a)} → ${tag(1 - event.s, event.b)} dmg=${event.d}`;
      else if (event.k === 'skill') text = `${stamp} INFO  ${tag(event.s, event.a)} <span class="gold">skill</span> → ${tag(1 - event.s, event.b)} dmg=${event.d}`;
      else if (event.k === 'kill') text = `${stamp} <span class="warn">WARN</span>  ${tag(1 - event.s, event.a)} terminated`;
      else {
        const localPct = mine === 0 ? event.a : event.b;
        const remotePct = mine === 0 ? event.b : event.a;
        const localCount = mine === 0 ? event.c : event.d;
        const remoteCount = mine === 0 ? event.d : event.c;
        text = `${stamp} <span class="dim">DEBUG load local=${localPct}% (${localCount}) remote=${remotePct}% (${remoteCount})</span>`;
      }
      return { t: event.t, kill: event.k === 'kill', killedSide: event.k === 'kill' ? 1 - event.s : null, text };
    });
    const span = Math.max(combat.duration, combat.events.at(-1)?.t ?? 1, 1);
    const lineup = (side) => combat.lineup[side].map((unit) => esc(unit.name)).join(', ') || '—';
    local.fight = {
      round: tft.round, type: tft.roundType, lines, span, mine, playbackMs: combat.playbackMs,
      startedLocal, winner: combat.winner, survivors: combat.survivors,
      total: [combat.lineup[mine].length, combat.lineup[1 - mine].length],
      localTeam: lineup(mine), remoteTeam: lineup(1 - mine),
    };
  };

  const fightResult = (fight) => (fight.winner === null
    ? '<span class="warn">≈ job finished: draw</span>'
    : fight.winner === fight.mine
      ? `<span class="ok">✔ job completed: local survivors=${fight.survivors[fight.mine]}</span>`
      : `<span class="err">✘ job failed: remote survivors=${fight.survivors[1 - fight.mine]}</span>`);

  const fightHeader = (fight) => `<span class="prompt">$</span> gw run job=${fight.round} ${fight.type === 'pve' ? 'target=workers' : 'target=remote'}\n  local : ${fight.localTeam}\n  remote: ${fight.remoteTeam}`;

  const combatBlock = (tft) => {
    const fight = local.fight;
    if (!fight) return '<span class="dim">starting job…</span>';
    const elapsed = Date.now() - fight.startedLocal;
    const done = elapsed >= fight.playbackMs;
    const shown = fight.lines.filter((line) => (line.t / fight.span) * fight.playbackMs <= elapsed);
    if (local.detail) {
      return `${fightHeader(fight)}\n${shown.slice(-40).map((line) => line.text).join('\n')}${done ? `\n${fightResult(fight)}` : ''}\n\n<span class="dim">[Tab] ẩn chi tiết</span>`;
    }
    const status = done ? fightResult(fight) : '  <span class="warn">Đang chiến đấu…</span>';
    return `${fightHeader(fight)}\n${status}\n\n<span class="dim">[Tab] xem chi tiết trận đấu</span>`;
  };

  const lastFightBlock = () => {
    const fight = local.fight;
    if (!fight) return '<span class="prompt">$</span> gw logs --last\n  <span class="dim">(no previous job)</span>\n\n<span class="dim">[Tab] back</span>';
    return `<span class="prompt">$</span> gw logs --last\n${fightHeader(fight)}\n${fight.lines.slice(-40).map((line) => line.text).join('\n')}\n${fightResult(fight)}\n\n<span class="dim">[Tab] back</span>`;
  };

  const messagesBlock = () => (local.messages.length
    ? `\n${local.messages.map((entry) => `<span class="${entry.tone}">${esc(entry.text)}</span>`).join('\n')}`
    : '');

  const chatBlock = (room) => {
    const recent = (room.chatMessages ?? []).slice(-4);
    if (!recent.length) return '';
    return `\n<span class="dim"># comments</span>\n${recent.map((message) => `<span class="dim">[${clock(message.createdAt).slice(0, 5)}]</span> &lt;${esc(message.playerName)}&gt; ${esc(message.text)}`).join('\n')}`;
  };

  const isLobbyMode = (room) => room.gameMode === 'tftrich';
  const lobbyHp = (count) => (count >= 7 ? 50 : count >= 5 ? 40 : 35);

  const lobbyBlock = (room) => {
    const rich = isLobbyMode(room);
    const lines = room.players.map((player) => `  ${player.isSelf ? '→' : ' '} ${esc(pad(player.name, 20))} ${player.ready || (rich && player.isBot) ? '<span class="ok">ready</span>' : '<span class="dim">waiting</span>'}  <span class="dim">score ${player.score}</span>`);
    const share = `share code <span class="gold">${esc(room.code)}</span> · press <span class="gold">Y</span> to copy`;
    const start = 'press <span class="gold">R</span> or type <span class="gold">ready</span> to start';
    let hint = room.players.length < 2 ? `waiting for peer… ${share}` : start;
    if (rich) {
      hint = `slots ${room.players.length}/8 · hp ${lobbyHp(Math.max(2, room.players.length))} each  <span class="dim">(≤4: 35 · 5-6: 40 · 7-8: 50)</span>\n  ${share}\n  add a bot: <span class="gold">1</span> easy  <span class="gold">2</span> normal  <span class="gold">3</span> hard · <span class="gold">0</span> remove last bot\n  ${room.players.length < 2 ? '<span class="dim">need at least 2 players</span>' : `${start} <span class="dim">(starts when every human is ready)</span>`}`;
    }
    return `<span class="prompt">$</span> gw session status ${esc(room.code)}\n${lines.join('\n')}\n\n  ${hint}`;
  };

  const standingsBlock = (tft) => {
    if ((tft.standings?.length ?? 0) <= 2) return '';
    const rows = tft.standings.map((entry, index) => {
      const row = `  ${index + 1}. ${esc(pad(entry.name, 22))} ${entry.out ? 'out' : `hp ${String(entry.hp).padStart(2)}  lv ${entry.level}${tft.stage === 'plan' ? (entry.ready ? '  ✔' : '') : ''}`}`;
      return entry.out ? `<span class="dim">${row}</span>` : entry.isSelf ? `<span class="gold">${row}</span>` : row;
    });
    return `\n\n<span class="prompt">$</span> gw peers\n${rows.join('\n')}`;
  };

  const initBlock = (tft) => {
    const init = tft.init;
    const left = mmss(tft.phaseEndsAt - (Date.now() - local.receivedAt + tft.serverNow));
    const options = init?.options.map((option, index) => {
      const info = tft.set[option.id];
      return `  [${(index + 1) % 10}] <span class="${costClass(info.c)}">${esc(pad(info.n, 12))}</span> $${info.c}  <span class="dim">${esc(info.t.join(' · '))}</span>  + ${esc(getItemName(option.item))}`;
    }).join('\n') ?? '';
    return `<span class="prompt">$</span> gw init --pick${' '.repeat(24)}${left}\n  ${init?.myTurn ? '<span class="ok">your pick</span> — press ' + (init.options.length > 9 ? '1-9, 0' : `1-${init.options.length}`) : `<span class="dim">waiting for ${esc(init?.pickerName ?? '')}…</span>`}\n${options}`;
  };

  const finishedBlock = (room) => {
    const winner = room.players.find((player) => player.id === room.winnerId);
    const self = room.players.find((player) => player.isSelf);
    if (isLobbyMode(room)) {
      const ranking = (room.tft?.standings ?? []).slice().sort((first, second) => Number(first.out) - Number(second.out));
      return `<span class="${winner?.isSelf ? 'ok' : 'err'}">session ${esc(room.code)} closed: ${esc(winner?.name ?? ranking[0]?.name ?? '?')} wins</span>\n${ranking.map((entry, index) => `  #${index + 1} ${esc(entry.name)}${entry.isSelf ? ' <span class="gold">← you</span>' : ''}`).join('\n')}\n\n  press <span class="gold">R</span> or type <span class="gold">rematch</span> for another session`;
    }
    return `<span class="${winner?.isSelf ? 'ok' : 'err'}">session ${esc(room.code)} closed: ${esc(winner?.name ?? '?')} wins</span>\n  score ${room.players.map((player) => `${esc(player.name)} ${player.score}`).join(' – ')}\n\n  press <span class="gold">R</span> or type <span class="gold">rematch</span> for another session${self ? '' : ''}`;
  };

  const header = (room) => `<span class="dim">Last login: ${new Date().toDateString().slice(0, 15)} on ttys003   session ${esc(room.code)}</span>${local.pending ? ' <span class="warn">⏳ …</span>' : ''}\n`;

  function render() {
    if (!local.visible || local.boss) return;
    const room = getRoom();
    if (!room) return;
    const tft = room.tft;
    let body;
    if (room.phase === 'lobby') body = lobbyBlock(room);
    else if (room.phase === 'finished') body = finishedBlock(room);
    else if (!tft) body = '<span class="dim">loading…</span>';
    else if (tft.stage === 'init') body = initBlock(tft);
    else if (tft.me?.out) body = `<span class="err">✘ you were eliminated</span> <span class="dim">· spectating · type exit to leave</span>${standingsBlock(tft)}${tft.stage === 'combat' ? `\n\n${combatBlock(tft)}` : ''}`;
    else if (tft.stage === 'combat') body = `${statusBlock(tft, room)}\n\n${combatBlock(tft)}${standingsBlock(tft)}`;
    else if (local.detail && tft.stage === 'plan') body = lastFightBlock();
    else {
      const cursorUnit = unitAt(cellAt(local.cursor));
      body = `${summaryLine(tft)}${statusBlock(tft, room)}\n  <span class="dim">fight starts when every player presses R · [Tab] last job log</span>\n\n  board${local.held ? `  <span class="warn">holding ${esc(local.held)} → Enter on target</span>` : ''}\n${boardBlock(tft.me, tft.set, true)}\n${detailLine(cursorUnit, tft.set)}\n  traits  ${traitLine(tft.me.traits)}\n${itemsLine(tft)}\n\n${shopBlock(tft)}${standingsBlock(tft)}`;
    }
    view.innerHTML = `${header(room)}${body}${messagesBlock()}${chatBlock(room)}`;
  }

  // ---------- Lifecycle ----------
  function show() {
    if (!local.visible) {
      local.visible = true;
      local.originalTitle = document.title;
      local.originalFavicon = faviconLink.getAttribute('href');
      document.title = FAKE_TITLE;
      faviconLink.setAttribute('href', FAKE_FAVICON);
      local.tick = setInterval(() => { if (!local.boss) render(); }, 500);
    }
    screen.classList.toggle('hidden', local.boss);
  }

  function hide() {
    if (!local.visible) return;
    local.visible = false;
    local.boss = false;
    clearInterval(local.tick);
    clearInterval(local.bossTimer);
    local.tick = null;
    local.bossTimer = null;
    screen.classList.add('hidden');
    bossScreen.classList.add('hidden');
    document.title = local.originalTitle;
    if (local.originalFavicon) faviconLink.setAttribute('href', local.originalFavicon);
    else faviconLink.removeAttribute('href');
  }

  function update() {
    local.receivedAt = Date.now();
    const tft = getRoom()?.tft;
    if (tft?.stage === 'plan') {
      local.cursor.row = Math.min(local.cursor.row, boardRows() + 1);
      local.cursor.col = Math.min(local.cursor.col, rowLength(local.cursor.row) - 1);
      const limit = Math.max(0, (tft.me?.items.length ?? 1) - 1);
      local.selectedItem = Math.min(local.selectedItem, limit);
      if (local.held && !unitAt(local.held)) local.held = null;
    }
    if (tft?.stage === 'combat' && tft.combat) captureFight(tft);
    show();
    render();
  }

  return { update, hide, render, say: (text, tone) => say(text, tone), isVisible: () => local.visible };
}
