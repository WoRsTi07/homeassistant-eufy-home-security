// eufy Netz-Karte (Fork für Mum): zeigt Kameras → HomeBase → Home Assistant ← eufy-Cloud ← 4G-Kamera
// als Schaubild mit fließenden „Strom“-Linien. Grün = verbunden, Orange = Person erkannt (schneller),
// Grau gestrichelt = nicht erreichbar. Tippen auf einen Knoten öffnet dessen Details.
//
// type: custom:eufy-netz-card
// homebase: alarm_control_panel.frankhomebase
// cameras:            # an der HomeBase
//   - {name: Vordertür, camera: camera.vordertur, person: binary_sensor.vordertur_person, battery: sensor.vordertur_batterie}
// cloud_cameras:      # über Mobilfunk/Cloud
//   - {name: Wohnwagen, camera: camera.wohnwagen, person: binary_sensor.wohnwagen_person, battery: sensor.wohnwagen_batterie, mode: alarm_control_panel.wohnwagen}

const W = 720, H = 300;
const MODE = {
  disarmed: ['Aus', '#4caf50'], armed_home: ['Zuhause', '#ffb300'], armed_away: ['Scharf', '#f44336'],
  armed_night: ['Nacht', '#7e57c2'], triggered: ['ALARM', '#ff1744'], arming: ['wird scharf', '#ffb300'],
  disarming: ['wird aus', '#4caf50'],
};
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

class EufyNetzCard extends HTMLElement {
  setConfig(config) {
    if (!config.homebase) throw new Error('homebase fehlt');
    this._config = { cameras: [], cloud_cameras: [], ...config };
    if (!this.shadowRoot) this.attachShadow({ mode: 'open' });
    this._sig = '';
  }

  set hass(hass) {
    this._hass = hass;
    const ids = [this._config.homebase];
    for (const c of [...this._config.cameras, ...this._config.cloud_cameras]) ids.push(c.camera, c.person, c.battery, c.mode);
    const sig = ids.map(i => (i && hass.states[i] ? hass.states[i].state : '')).join('|');
    if (sig !== this._sig) { this._sig = sig; this._render(); }
  }

  getCardSize() { return 5; }
  getGridOptions() { return { columns: 'full', rows: 'auto' }; }

  _st(id) { return id && this._hass.states[id]; }
  _ok(id) { const s = this._st(id); return !!s && !['unavailable', 'unknown'].includes(s.state); }
  _on(id) { const s = this._st(id); return !!s && s.state === 'on'; }

  _node(x, y, icon, label, sub, color, entity, cls = '') {
    return `<div class="node ${cls}" style="left:${(x / W) * 100}%;top:${(y / H) * 100}%;--c:${color}" data-e="${esc(entity)}">
      <div class="ring"><ha-icon icon="${icon}"></ha-icon></div>
      <div class="lbl">${esc(label)}</div>${sub ? `<div class="sub">${sub}</div>` : ''}</div>`;
  }

  _line(id, x1, y1, x2, y2, color, state) {
    // state: 'ok' | 'aktiv' | 'aus'
    const mx = (x1 + x2) / 2;
    const d = `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`;
    const dur = state === 'aktiv' ? 0.9 : 2.6;
    const dots = state === 'aus' ? '' : [0, 1, 2].map(i => `
      <circle r="${state === 'aktiv' ? 5 : 3.5}" fill="${color}" filter="url(#glow)">
        <animateMotion dur="${dur}s" begin="-${(i * dur) / 3}s" repeatCount="indefinite" path="${d}"/>
      </circle>`).join('');
    return `<path id="${id}" d="${d}" class="ln ${state}" style="--c:${color};--dur:${dur}s"/>${dots}`;
  }

  _render() {
    if (!this._hass || !this.shadowRoot) return;
    const c = this._config;
    const hb = this._st(c.homebase);
    const [modeTxt, modeCol] = MODE[hb ? hb.state : ''] || [hb ? hb.state : '–', '#90a4ae'];
    const hbOk = this._ok(c.homebase);
    const bat = id => { const s = this._st(id); return s && !isNaN(+s.state) ? +s.state : null; };
    const batTxt = v => (v === null ? '' : `<span class="${v < 20 ? 'low' : ''}">🔋 ${v} %</span>`);

    const HB = [250, 150], HA = [450, 150], CL = [600, 70];
    let lines = '', nodes = '';
    const n = c.cameras.length;
    c.cameras.forEach((cam, i) => {
      const y = n === 1 ? 150 : 60 + (i * 180) / (n - 1);
      const ok = this._ok(cam.camera) && hbOk;
      const akt = this._on(cam.person);
      const col = !ok ? '#78909c' : akt ? '#ff7043' : '#4caf50';
      lines += this._line(`l${i}`, 90, y, HB[0] - 34, HB[1], col, !ok ? 'aus' : akt ? 'aktiv' : 'ok');
      nodes += this._node(70, y, akt ? 'mdi:account-alert' : 'mdi:cctv', cam.name, ok ? batTxt(bat(cam.battery)) : 'nicht erreichbar',
        col, cam.camera, akt ? 'puls' : '');
    });
    const hbCol = hbOk ? modeCol : '#78909c';
    lines += this._line('lhb', HB[0] + 34, HB[1], HA[0] - 34, HA[1], hbOk ? '#29b6f6' : '#78909c', hbOk ? 'ok' : 'aus');
    nodes += this._node(HB[0], HB[1], 'mdi:shield-home', 'HomeBase', `<b style="color:${hbCol}">${esc(modeTxt)}</b>`, hbCol, c.homebase,
      hb && ['armed_away', 'triggered'].includes(hb.state) ? 'puls gross' : 'gross');
    nodes += this._node(HA[0], HA[1], 'mdi:home-assistant', 'Home Assistant', 'Zentrale', '#03a9f4', '', 'gross');

    if (c.cloud_cameras.length) {
      lines += this._line('lcl', CL[0] - 30, CL[1] + 10, HA[0] + 34, HA[1], '#ab47bc', 'ok');
      nodes += this._node(CL[0], CL[1], 'mdi:cloud-outline', 'eufy-Cloud', 'Internet', '#ab47bc', '');
      const m = c.cloud_cameras.length;
      c.cloud_cameras.forEach((cam, i) => {
        const y = 210 + (m === 1 ? 0 : (i * 60) / (m - 1));
        const x = 640;
        const ok = this._ok(cam.camera);
        const akt = this._on(cam.person);
        const col = !ok ? '#78909c' : akt ? '#ff7043' : '#ab47bc';
        const md = MODE[this._st(cam.mode) ? this._st(cam.mode).state : ''];
        lines += this._line(`c${i}`, x - 20, y - 22, CL[0], CL[1] + 26, col, !ok ? 'aus' : akt ? 'aktiv' : 'ok');
        nodes += this._node(x, y, akt ? 'mdi:account-alert' : 'mdi:caravan', cam.name,
          `${md ? `<b style="color:${md[1]}">${md[0]}</b> · ` : ''}${batTxt(bat(cam.battery))}<br>📶 4G`, col, cam.camera, akt ? 'puls' : '');
      });
    }

    this.shadowRoot.innerHTML = `
      <style>
        ha-card { padding: 12px 8px 8px; overflow: hidden; border-radius: 18px;
          background: radial-gradient(ellipse at 35% 50%, rgba(3,169,244,.10), transparent 60%), var(--ha-card-background, var(--card-background-color)); }
        .titel { font-weight: 700; font-size: 1.1em; padding: 0 10px 4px; display:flex; align-items:center; gap:8px; }
        .titel ha-icon { color: #29b6f6; }
        .bild { position: relative; width: 100%; aspect-ratio: ${W} / ${H}; }
        svg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
        .ln { fill: none; stroke: var(--c); stroke-width: 3; stroke-linecap: round; stroke-dasharray: 10 8;
          opacity: .55; animation: fluss var(--dur) linear infinite; }
        .ln.aktiv { stroke-width: 4; opacity: .9; }
        .ln.aus { stroke-dasharray: 4 6; animation: none; opacity: .4; }
        @keyframes fluss { to { stroke-dashoffset: -36; } }
        .node { position: absolute; transform: translate(-50%, -50%); display: flex; flex-direction: column;
          align-items: center; text-align: center; cursor: pointer; min-width: 70px; animation: auftauchen .6s ease-out both; }
        .ring { width: 44px; height: 44px; border-radius: 50%; display: grid; place-items: center;
          background: color-mix(in srgb, var(--c) 18%, transparent); border: 2px solid var(--c);
          box-shadow: 0 0 12px color-mix(in srgb, var(--c) 55%, transparent); color: var(--c); transition: all .4s; }
        .gross .ring { width: 58px; height: 58px; }
        .gross .ring ha-icon { --mdc-icon-size: 32px; }
        .puls .ring { animation: puls 1.2s ease-in-out infinite; }
        .lbl { font-weight: 600; font-size: .85em; margin-top: 4px; white-space: nowrap; }
        .sub { font-size: .72em; opacity: .85; line-height: 1.25; white-space: nowrap; }
        .low { color: #f44336; font-weight: 700; animation: atmen 1.2s infinite; }
        @keyframes puls { 0%,100% { transform: scale(1); box-shadow: 0 0 10px color-mix(in srgb, var(--c) 50%, transparent); }
          50% { transform: scale(1.12); box-shadow: 0 0 26px var(--c); } }
        @keyframes atmen { 50% { opacity: .4; } }
        @keyframes auftauchen { from { opacity: 0; transform: translate(-50%, -35%); } }
        ha-card { container-type: inline-size; }
        @container (max-width: 520px) {
          .ring { width: 30px; height: 30px; } .ring ha-icon { --mdc-icon-size: 18px; }
          .gross .ring { width: 40px; height: 40px; } .gross .ring ha-icon { --mdc-icon-size: 24px; }
          .lbl { font-size: .68em; } .sub { font-size: .6em; } .node { min-width: 50px; }
        }
        .legende { display: flex; gap: 14px; justify-content: center; flex-wrap: wrap; font-size: .72em; opacity: .8; padding-top: 2px; }
        .legende i { display: inline-block; width: 18px; height: 3px; border-radius: 2px; vertical-align: middle; margin-right: 4px; }
      </style>
      <ha-card>
        <div class="titel"><ha-icon icon="mdi:lan-connect"></ha-icon>${esc(c.title || 'Verbindungen')}</div>
        <div class="bild">
          <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">
            <defs><filter id="glow" x="-50%" y="-50%" width="200%" height="200%">
              <feGaussianBlur stdDeviation="2.5" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
            </filter></defs>
            ${lines}
          </svg>
          ${nodes}
        </div>
        <div class="legende"><span><i style="background:#4caf50"></i>verbunden</span><span><i style="background:#ff7043"></i>Person erkannt</span>
          <span><i style="background:#ab47bc"></i>über Mobilfunk</span><span><i style="background:#78909c"></i>nicht erreichbar</span></div>
      </ha-card>`;
    this.shadowRoot.querySelectorAll('.node[data-e]').forEach(el => {
      const e = el.dataset.e;
      if (!e) return;
      el.addEventListener('click', () => {
        this.dispatchEvent(new CustomEvent('hass-more-info', { detail: { entityId: e }, bubbles: true, composed: true }));
      });
    });
  }
}

customElements.define('eufy-netz-card', EufyNetzCard);
window.customCards = window.customCards || [];
window.customCards.push({ type: 'eufy-netz-card', name: 'eufy Netz-Karte', description: 'Kameras, HomeBase und Cloud als animiertes Schaubild' });
