import { RULES, CATEGORIES } from '../law/cvc';
import type { Violation } from '../law/lawEngine';
import { store, type Settings } from '../core/settings';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

export interface MenuActions {
  practice: (spawn: number) => void;
  roadTest: () => void;
  resume: () => void;
  settingsChanged: () => void;
  resetLicense: () => void;
  mainMenu: () => void;
}

/** All full-screen overlays (menus, ticket, reports). */
export class Menus {
  el: HTMLDivElement;
  open = false;
  private back: (() => void) | null = null;

  constructor(private spawns: { name: string; desc: string }[], private act: MenuActions) {
    this.el = document.createElement('div');
    this.el.className = 'overlay hidden';
    document.body.appendChild(this.el);
    this.el.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('[data-a]') as HTMLElement | null;
      if (b) this.onAction(b.dataset.a!, b.dataset.v);
    });
    this.el.addEventListener('change', (e) => {
      const s = e.target as HTMLSelectElement | HTMLInputElement;
      if (!s.dataset.k) return;
      const k = s.dataset.k as keyof Settings;
      const val = s instanceof HTMLInputElement && s.type === 'checkbox' ? s.checked : s.value;
      (store.settings as unknown as Record<string, unknown>)[k] = k === 'tolerance' ? Number(val) : val;
      store.saveSettings();
      this.act.settingsChanged();
    });
  }

  private show(html: string, back: (() => void) | null = null) {
    this.el.innerHTML = html;
    this.el.classList.remove('hidden');
    this.open = true;
    this.back = back;
  }
  close() { this.el.classList.add('hidden'); this.el.innerHTML = ''; this.open = false; this.back = null; }
  /** Esc inside a menu. Returns true if handled. */
  escape(): boolean { if (this.back) { this.back(); return true; } return false; }

  private onAction(a: string, v?: string) {
    switch (a) {
      case 'practice': this.showSpawn(); break;
      case 'spawn': this.close(); this.act.practice(Number(v)); break;
      case 'test': this.close(); this.act.roadTest(); break;
      case 'handbook': { const f = this.ticketClose; this.ticketClose = null; f?.(); this.showHandbook(); break; }
      case 'settings': this.showSettings(); break;
      case 'controls': this.showControls(); break;
      case 'record': this.showRecord(); break;
      case 'main': this.showMain(); break;
      case 'resume': this.close(); this.act.resume(); break;
      case 'back': if (this.back) this.back(); break;
      case 'tomain': this.close(); this.act.mainMenu(); break;
      case 'reset': this.act.resetLicense(); this.showMain(); break;
      case 'ticketok': { const f = this.ticketClose; this.ticketClose = null; this.close(); f?.(); break; }
    }
  }
  private ticketClose: (() => void) | null = null;
  private inGame = false;

  showMain(inGame = false) {
    this.inGame = inGame;
    const r = store.record;
    this.show(`<div class="card">
      <h1>Learner's Permit</h1>
      <p class="sub">California driving practice: drive anywhere in Valle Verde, learn the rules of the road, and get pulled over when you break them.</p>
      ${matchMedia('(pointer: coarse)').matches && !matchMedia('(pointer: fine)').matches ? '<p class="sub" style="color:#ffc928">This game is played with a keyboard. Open it on a computer to drive.</p>' : ''}
      <div class="btns">
        ${inGame ? '<button class="primary" data-a="resume">Resume driving</button>' : ''}
        <button class="${inGame ? '' : 'primary'}" data-a="practice">Practice (free drive)</button>
        <button data-a="test">DMV Road Test</button>
        <button data-a="handbook">Driver handbook</button>
        <button data-a="controls">Controls</button>
        <button data-a="settings">Settings</button>
        <button data-a="record">My record</button>
      </div>
      <h3>Your license</h3>
      <p>Points: <b>${r.points}</b> / 4 · Tickets: ${r.tickets.length} · Road tests passed: ${r.tests.filter((t) => t.passed).length} of ${r.tests.length}</p>
      <h3>Quick start</h3>
      <div class="keys">
        <span><kbd>B</kbd></span><span>Fasten your seatbelt</span>
        <span><kbd>X</kbd></span><span>Shift up (P → R → N → D); <kbd>Z</kbd> shifts down</span>
        <span><kbd>W</kbd> <kbd>S</kbd></span><span>Gas / brake</span>
        <span><kbd>A</kbd> <kbd>D</kbd></span><span>Steer</span>
        <span><kbd>Q</kbd> <kbd>E</kbd></span><span>Left / right turn signal</span>
      </div>
    </div>`, inGame ? () => { this.close(); this.act.resume(); } : null);
  }

  showSpawn() {
    this.show(`<div class="card"><h2>Where do you want to practice?</h2>
      <div class="grid2">${this.spawns.map((s, i) => `<button class="spawn" data-a="spawn" data-v="${i}"><b>${esc(s.name)}</b><span>${esc(s.desc)}</span></button>`).join('')}</div>
      <div class="btns"><button data-a="back">Back</button></div></div>`, () => this.showMain(this.inGame));
  }

  showPause() { this.showMain(true); }

  showControls() {
    const k = (keys: string, what: string) => `<span>${keys.split(' ').map((x) => `<kbd>${x}</kbd>`).join(' ')}</span><span>${what}</span>`;
    this.show(`<div class="card"><h2>Controls</h2><div class="keys">
      ${k('W ↑', 'Gas (hold; it ramps in smoothly)')}
      ${k('S ↓', 'Brake (in R: brake too). Tap for gentle braking')}
      ${k('A D ← →', 'Steer (less steering at higher speed)')}
      ${k('X', 'Shift up: P → R → N → D (stop first for P and R)')}
      ${k('Z', 'Shift down: D → N → R → P')}
      ${k('Q E', 'Left / right turn signal (cancels after a turn)')}
      ${k('Space', 'Parking brake')}
      ${k('B', 'Seatbelt')}${k('H', 'Headlights')}${k('V', 'Wipers')}${k('G', 'Horn')}
      ${k('C', 'Camera: chase / cockpit / hood')}
      ${k('M', 'Big map')}${k('Tab', 'Glance over your shoulder (hold, with A or D)')}${k('Esc', 'Pause menu')}
      </div><div class="btns"><button data-a="back">Back</button></div></div>`, () => this.showMain(this.inGame));
  }

  showSettings() {
    const s = store.settings;
    const sel = (k: keyof Settings, label: string, opts: [string, string][]) => `<div class="setting"><span>${label}</span><select data-k="${k}">${opts.map(([v, t]) => `<option value="${v}" ${String(s[k]) === v ? 'selected' : ''}>${t}</option>`).join('')}</select></div>`;
    const chk = (k: keyof Settings, label: string) => `<div class="setting"><span>${label}</span><input type="checkbox" data-k="${k}" ${s[k] ? 'checked' : ''}></div>`;
    this.show(`<div class="card"><h2>Settings</h2>
      ${chk('hints', 'Hints (speed limit sign, upcoming stops and signals, tips)')}
      ${sel('tolerance', 'Speed enforcement', [['1', 'Strict (1 mph over)'], ['3', 'Normal (3 mph over)'], ['5', 'Lenient (5 mph over)']])}
      ${sel('time', 'Time of day', [['morning', 'Morning'], ['noon', 'Midday'], ['evening', 'Evening (sunset)'], ['night', 'Night'], ['cycle', 'Day/night cycle']])}
      ${sel('weather', 'Weather', [['clear', 'Clear'], ['rain', 'Rain (slippery, wipers & lights)'], ['fog', 'Fog']])}
      ${sel('traffic', 'Traffic', [['low', 'Light'], ['medium', 'Normal'], ['high', 'Heavy']])}
      ${sel('graphics', 'Graphics', [['low', 'Low (fastest)'], ['medium', 'Medium'], ['high', 'High (sharper, shadows)']])}
      ${chk('voice', 'Examiner voice (road test)')}
      ${chk('sound', 'Sound')}
      ${chk('showFps', 'Show FPS')}
      <div class="btns"><button class="primary" data-a="back">Done</button></div></div>`, () => this.showMain(this.inGame));
  }

  showHandbook() {
    const rules = Object.values(RULES).filter((r) => !r.testOnly);
    const body = CATEGORIES.map((c) => {
      const rs = rules.filter((r) => r.category === c);
      if (!rs.length) return '';
      return `<h3>${c}</h3>${rs.map((r) => `<div class="rule"><b>${esc(r.title)}</b><span class="code">${esc(r.code)} · ${r.points} pt${r.points === 1 ? '' : 's'}</span><p>${esc(r.law)}</p><p style="color:#8fd19e">✔ ${esc(r.how)}</p></div>`).join('')}`;
    }).join('');
    this.show(`<div class="card handbook"><h2>Driver handbook (California)</h2>
      <p class="sub">Every rule the game enforces. In Practice mode, breaking one gets you pulled over and ticketed; 4 points suspends your license. In the Road Test, any of these is a critical error (automatic fail), and more than 15 minor errors also fails.</p>
      ${body}
      <h3>Road test minor errors</h3>
      ${Object.values(RULES).filter((r) => r.testOnly).map((r) => `<div class="rule"><b>${esc(r.title)}</b><p>${esc(r.how)}</p></div>`).join('')}
      <p class="sub" style="margin-top:16px">Summaries for learning; always check the current California Driver's Handbook and Vehicle Code.</p>
      <div class="btns"><button class="primary" data-a="back">Back</button></div></div>`, () => this.showMain(this.inGame));
  }

  showRecord() {
    const r = store.record;
    this.show(`<div class="card"><h2>My driving record</h2>
      <p>Points: <b>${r.points}</b> / 4 · Suspensions: ${r.suspensions} · Miles driven: ${r.miles.toFixed(1)}</p>
      <h3>Tickets</h3>
      ${r.tickets.length ? `<ul class="report-list">${r.tickets.slice(-30).reverse().map((t) => `<li><b>${esc(t.title)}</b> (${esc(t.code)}, ${t.points} pt): ${esc(t.detail)}</li>`).join('')}</ul>` : '<p>No tickets yet.</p>'}
      <h3>Road tests</h3>
      ${r.tests.length ? `<ul class="report-list">${r.tests.slice(-10).reverse().map((t) => `<li>${t.passed ? '✅ Passed' : '❌ Failed'}: ${t.minors} minor errors${t.critical ? ` · critical: ${esc(t.critical)}` : ''}</li>`).join('')}</ul>` : '<p>No road tests yet.</p>'}
      <div class="btns"><button data-a="back">Back</button><button class="danger" data-a="reset">Reset license & record</button></div></div>`, () => this.showMain(this.inGame));
  }

  showTicket(vs: Violation[], notes: string[], pointsBefore: number, pointsAfter: number, onClose: () => void) {
    this.ticketClose = onClose;
    const total = vs.reduce((a, v) => a + v.rule.points, 0);
    const items = vs.map((v) => `
      <div class="row"><span>Violation</span><span><b>${esc(v.rule.title)}</b></span></div>
      <div class="row"><span>Section</span><span>${esc(v.rule.code)}</span></div>
      <div class="row"><span>What happened</span><span>${esc(v.detail)}</span></div>
      <div class="row"><span>Points</span><span>${v.rule.points}</span></div>
      <div class="law"><b>The law:</b> ${esc(v.rule.law)}</div>
      <div class="how"><b>How to do it right:</b> ${esc(v.rule.how)}</div>`).join('<hr style="border:none;border-top:2px solid #c9c2ad;margin:16px 0">');
    const suspended = pointsAfter >= 4;
    this.show(`<div class="card" style="background:transparent;border:none;box-shadow:none;padding:0"><div class="ticket">
      <h2>STATE OF CALIFORNIA: NOTICE TO APPEAR</h2>
      <div class="row"><span>Issued by</span><span>Valle Verde Police Dept.</span></div>
      ${items}
      <div class="row" style="margin-top:12px"><span>License points</span><span><b>${pointsBefore} → ${pointsAfter}</b> (+${total}) of 4</span></div>
      ${notes.map((n) => `<p style="font-family:system-ui;margin:6px 0;color:#2a3a2a">${esc(n)}</p>`).join('')}
      ${suspended ? '<p style="font-family:system-ui;color:#8b1111;font-weight:700">4 points: your license is SUSPENDED.</p>' : ''}
      <div class="btns"><button class="primary" data-a="ticketok">${suspended ? 'See report' : 'Sign & continue driving'}</button></div>
    </div></div>`);
  }

  showSuspended(onClose: () => void) {
    const r = store.record;
    this.ticketClose = onClose;
    const recent = r.tickets.slice(-8).reverse();
    this.show(`<div class="card"><h2 style="color:#ff6b6b">License suspended</h2>
      <p>You reached <b>${r.points} points</b>. In California, 4 points in 12 months makes you a negligent operator, and the DMV can suspend your license.</p>
      <h3>What got you here</h3>
      <ul class="report-list">${recent.map((t) => `<li><b>${esc(t.title)}</b> (${esc(t.code)}): ${esc(t.detail)}</li>`).join('')}</ul>
      <p>Review these rules in the handbook, then start over with a clean record.</p>
      <div class="btns"><button class="primary" data-a="ticketok">Start over with a new license</button><button data-a="handbook">Open handbook</button></div></div>`);
  }

  showTestResult(passed: boolean, minors: Violation[], critical: Violation | null, onClose: () => void) {
    this.ticketClose = onClose;
    const grouped = new Map<string, { n: number; v: Violation }>();
    for (const m of minors) { const g = grouped.get(m.rule.id); if (g) g.n++; else grouped.set(m.rule.id, { n: 1, v: m }); }
    this.show(`<div class="card"><h2 style="color:${passed ? '#7be495' : '#ff6b6b'}">${passed ? 'You passed the road test! 🎉' : 'Road test: not passed'}</h2>
      ${critical ? `<div class="ticket" style="margin:10px 0"><div class="row"><span>Critical error</span><span><b>${esc(critical.rule.title)}</b></span></div><div class="row"><span>Section</span><span>${esc(critical.rule.code)}</span></div><div class="row"><span>What happened</span><span>${esc(critical.detail)}</span></div><div class="law">${esc(critical.rule.law)}</div><div class="how"><b>How to do it right:</b> ${esc(critical.rule.how)}</div></div>` : ''}
      <h3>Minor errors: ${minors.length} (15 allowed)</h3>
      ${grouped.size ? `<ul class="report-list">${[...grouped.values()].map((g) => `<li><b>${esc(g.v.rule.title)}</b>${g.n > 1 ? ` ×${g.n}` : ''}: ${esc(g.v.rule.how)}</li>`).join('')}</ul>` : '<p>None. Excellent driving!</p>'}
      <div class="btns"><button class="primary" data-a="ticketok">Continue</button><button data-a="handbook">Open handbook</button></div></div>`);
  }
}
