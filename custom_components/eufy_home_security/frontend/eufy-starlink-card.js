// Starlink-Karte (Fork für Mum): Satellit → Schüssel → Router → Geräte im Haus als animiertes Schaubild
// mit fließenden „Strom“-Linien und großen Messwerten darunter. Die Linien fließen schneller, je mehr
// Daten gerade laufen. Grün = alles gut, Orange = Sicht behindert/schwach, Rot/Grau = kein Internet.
//
// type: custom:eufy-starlink-card
// connected: binary_sensor.starlink_konnektivitat
// obstructed: binary_sensor.starlink_beeintrachtigt
// heating: binary_sensor.starlink_heizung
// ping: sensor.starlink_ping
// drop: sensor.starlink_ping_drop_rate
// down: sensor.starlink_downlink_durchsatz
// up: sensor.starlink_uplink_durchsatz
// power: sensor.starlink_leistung
// devices:
//   - {name: NAS + Home Assistant, icon: mdi:nas}
//   - {name: HomeBase, entity: alarm_control_panel.frankhomebase, icon: mdi:shield-home}
//   - {name: Frank, entity: person.frankha, icon: mdi:cellphone}

const W = 720, H = 300;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const GRUEN = '#4caf50', ORANGE = '#ffa726', ROT = '#f44336', GRAU = '#78909c', BLAU = '#29b6f6', LILA = '#7e57c2';

class EufyStarlinkCard extends HTMLElement {
  setConfig(config) {
    if (!config.connected) throw new Error('connected fehlt');
    this._config = { devices: [], ...config };
    if (!this.shadowRoot) this.attachShadow({ mode: 'open' });
    this._sig = '';
  }

  set hass(hass) {
    this._hass = hass;
    const c = this._config;
    // Nur Zustandswechsel bauen das Bild neu; Messwerte werden still aktualisiert (Animation läuft weiter).
    const ids = [c.connected, c.obstructed, c.heating, ...c.devices.map(d => d.entity)];
    const sig = ids.map(i => (i && hass.states[i] ? hass.states[i].state : '')).join('|') + '|' + this._stufe();
    if (sig !== this._sig) { this._sig = sig; this._render(); } else this._werte();
  }

  getCardSize() { return 7; }
  getGridOptions() { return { columns: 'full', rows: 'auto' }; }

  _st(id) { return id && this._hass.states[id]; }
  _num(id) { const s = this._st(id); return s && s.state !== '' && !isNaN(+s.state) ? +s.state : null; }
  _on(id) { const s = this._st(id); return !!s && s.state === 'on'; }
  _ok(id) { const s = this._st(id); return !!s && !['unavailable', 'unknown'].includes(s.state); }

  // Datenmenge grob einteilen, damit die Fließgeschwindigkeit nicht bei jedem Wert neu startet
  _stufe() {
    const v = (this._num(this._config.down) || 0) + (this._num(this._config.up) || 0);
    return v > 20 ? 3 : v > 2 ? 2 : 1;
  }

  _rate(v) {
    if (v === null) return '–';
    if (v < 1) return `${Math.round(v * 1000)} kbit/s`;
    return `${v < 10 ? v.toFixed(1) : Math.round(v)} Mbit/s`;
  }

  _node(x, y, icon, label, sub, color, entity, cls = '') {
    return `<div class="node ${cls}" style="left:${(x / W) * 100}%;top:${(y / H) * 100}%;--c:${color}" data-e="${esc(entity)}">
      <div class="ring"><ha-icon icon="${icon}"></ha-icon></div>
      <div class="lbl">${esc(label)}</div>${sub ? `<div class="sub">${sub}</div>` : ''}</div>`;
  }

  _line(x1, y1, x2, y2, color, state, dur, bogen = true) {
    const mx = (x1 + x2) / 2;
    const d = bogen ? `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}` : `M${x1},${y1} L${x2},${y2}`;
    const dots = state === 'aus' ? '' : [0, 1, 2].map(i => `
      <circle r="${state === 'stark' ? 5 : 3.5}" fill="${color}" filter="url(#glow)">
        <animateMotion dur="${dur}s" begin="-${(i * dur) / 3}s" repeatCount="indefinite" path="${d}"/>
      </circle>`).join('');
    return `<path d="${d}" class="ln ${state}" style="--c:${color};--dur:${dur}s"/>${dots}`;
  }

  _werte() {
    const r = this.shadowRoot;
    if (!r || !r.querySelector('.werte')) return;
    const c = this._config;
    const ping = this._num(c.ping), drop = this._num(c.drop), pw = this._num(c.power);
    const set = (k, txt, col) => {
      const el = r.querySelector(`[data-w="${k}"]`);
      if (!el) return;
      el.querySelector('.zahl').textContent = txt;
      if (col) el.style.setProperty('--c', col);
    };
    set('ping', ping === null ? '–' : `${Math.round(ping)} ms`, ping === null ? GRAU : ping < 60 ? GRUEN : ping < 120 ? ORANGE : ROT);
    set('down', this._rate(this._num(c.down)));
    set('up', this._rate(this._num(c.up)));
    set('power', pw === null ? '–' : `${Math.round(pw)} W`);
    set('drop', drop === null ? '–' : `${drop.toFixed(drop ? 1 : 0)} %`, !drop ? GRUEN : drop < 5 ? ORANGE : ROT);
    const dl = r.querySelector('.rate'); if (dl) dl.textContent = `⬇ ${this._rate(this._num(c.down))}   ⬆ ${this._rate(this._num(c.up))}`;
  }

  _render() {
    if (!this._hass || !this.shadowRoot) return;
    const c = this._config;
    const online = this._on(c.connected);
    const behindert = this._on(c.obstructed);
    const heizt = this._on(c.heating);
    const netzCol = !online ? ROT : behindert ? ORANGE : GRUEN;
    const dur = [0, 2.8, 1.6, 0.8][this._stufe()];
    const zustand = online ? (behindert ? 'stark' : 'ok') : 'aus';

    const SAT = [80, 62], DISH = [210, 190], ROUTER = [380, 190], RX = 610;
    let lines = '', nodes = '';

    // Satellit → Schüssel (Funkstrahl, gerade)
    lines += this._line(SAT[0] + 22, SAT[1] + 22, DISH[0] - 22, DISH[1] - 30, online ? (behindert ? ORANGE : '#80deea') : GRAU,
      online ? 'ok' : 'aus', dur * 0.8, false);
    // Schüssel → Router
    lines += this._line(DISH[0] + 34, DISH[1], ROUTER[0] - 30, ROUTER[1], netzCol, zustand, dur);

    nodes += this._node(SAT[0], SAT[1], 'mdi:satellite-variant', 'Satellit', online ? 'im Weltall' : 'keine Verbindung',
      online ? '#80deea' : GRAU, '', online ? 'schweben' : '');
    nodes += this._node(DISH[0], DISH[1], heizt ? 'mdi:snowflake-melt' : 'mdi:satellite-uplink', 'Starlink-Schüssel',
      online ? (behindert ? '<b class="warn">Sicht behindert</b>' : heizt ? '<b style="color:#4fc3f7">heizt (Schnee)</b>' : 'freie Sicht')
        : '<b class="warn rot">kein Internet</b>',
      netzCol, c.connected, `gross ${!online || behindert ? 'puls' : ''}`);
    nodes += this._node(ROUTER[0], ROUTER[1], 'mdi:router-wireless', 'Router', 'WLAN im Haus', online ? BLAU : GRAU, '', 'gross');

    const n = c.devices.length;
    c.devices.forEach((d, i) => {
      const y = n === 1 ? 170 : 50 + (i * 200) / (n - 1);
      const s = this._st(d.entity);
      let ok = true, sub = d.sub || 'verbunden', col = GRUEN;
      if (d.entity) {
        if (d.entity.startsWith('person.') || d.entity.startsWith('device_tracker.')) {
          ok = !!s && s.state === 'home';
          sub = ok ? 'zu Hause' : 'unterwegs';
          col = ok ? GRUEN : LILA;
        } else {
          ok = this._ok(d.entity);
          sub = ok ? 'verbunden' : 'nicht erreichbar';
          col = ok ? GRUEN : GRAU;
        }
      }
      const weg = col === LILA;   // Person unterwegs: kein Fehler, nur keine Verbindung zum WLAN
      const st = ok ? (online ? zustand : 'ok') : 'aus';
      lines += this._line(ROUTER[0] + 30, ROUTER[1], RX - 26, y, ok ? (online ? col : BLAU) : weg ? LILA : GRAU, st, dur);
      nodes += this._node(RX, y, d.icon || 'mdi:devices', d.name, ok || weg ? sub : `<span class="warn">${sub}</span>`,
        ok || weg ? col : GRAU, d.entity || '');
    });

    const kachel = (k, icon, titel) => `<div class="wert" data-w="${k}" style="--c:${BLAU}">
        <ha-icon icon="${icon}"></ha-icon><div><div class="zahl">–</div><div class="wtitel">${titel}</div></div></div>`;

    this.shadowRoot.innerHTML = `
      <style>
        :host { display: block; }
        ha-card { display: block; padding: 12px 8px 10px; overflow: hidden; border-radius: 18px; position: relative; container-type: inline-size;
          background: radial-gradient(ellipse at 12% 10%, rgba(128,222,234,.16), transparent 45%),
                      radial-gradient(ellipse at 55% 70%, rgba(41,182,246,.10), transparent 60%),
                      var(--ha-card-background, var(--card-background-color)); }
        .sterne { position: absolute; inset: 0; pointer-events: none; opacity: .55; }
        .sterne i { position: absolute; width: 2px; height: 2px; border-radius: 50%; background: #b3e5fc; animation: funkeln 3s ease-in-out infinite; }
        @keyframes funkeln { 50% { opacity: .1; } }
        .kopf { display: flex; align-items: center; gap: 10px; padding: 0 10px 2px; position: relative; }
        .kopf ha-icon { color: ${netzCol}; --mdc-icon-size: 30px; }
        .kopf .t1 { font-weight: 700; font-size: 1.15em; }
        .kopf .t2 { font-size: .85em; opacity: .8; }
        .punkt { width: 12px; height: 12px; border-radius: 50%; background: ${netzCol}; margin-left: auto;
          box-shadow: 0 0 10px ${netzCol}; animation: atmen 1.8s ease-in-out infinite; }
        .bild { position: relative; width: 100%; aspect-ratio: ${W} / ${H}; }
        svg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
        .ln { vector-effect: non-scaling-stroke; fill: none; stroke: var(--c); stroke-width: 3; stroke-linecap: round; stroke-dasharray: 10 8;
          opacity: .55; animation: fluss var(--dur) linear infinite; }
        .ln.stark { stroke-width: 4; opacity: .9; }
        .ln.aus { stroke-dasharray: 4 6; animation: none; opacity: .4; }
        @keyframes fluss { to { stroke-dashoffset: -36; } }
        .rate { position: absolute; left: ${((DISH[0] + ROUTER[0]) / 2 / W) * 100}%; top: ${((DISH[1] + 34) / H) * 100}%;
          transform: translateX(-50%); font-size: .72em; font-weight: 600; white-space: pre; opacity: .9;
          background: color-mix(in srgb, var(--card-background-color, #000) 70%, transparent); padding: 2px 8px; border-radius: 10px; }
        .node { position: absolute; transform: translate(-50%, -50%); display: flex; flex-direction: column;
          align-items: center; text-align: center; cursor: pointer; min-width: 70px; animation: auftauchen .6s ease-out both; }
        .ring { width: 44px; height: 44px; border-radius: 50%; display: grid; place-items: center;
          background: color-mix(in srgb, var(--c) 18%, transparent); border: 2px solid var(--c);
          box-shadow: 0 0 12px color-mix(in srgb, var(--c) 55%, transparent); color: var(--c); transition: all .4s; }
        .gross .ring { width: 58px; height: 58px; }
        .gross .ring ha-icon { --mdc-icon-size: 32px; }
        .puls .ring { animation: puls 1.2s ease-in-out infinite; }
        .schweben .ring { animation: schweben 4s ease-in-out infinite; }
        .lbl { font-weight: 600; font-size: .85em; margin-top: 4px; white-space: nowrap; }
        .sub { font-size: .72em; opacity: .85; line-height: 1.25; white-space: nowrap; }
        .warn { color: ${ORANGE}; font-weight: 700; } .warn.rot { color: ${ROT}; animation: atmen 1.2s infinite; }
        @keyframes puls { 0%,100% { transform: scale(1); box-shadow: 0 0 10px color-mix(in srgb, var(--c) 50%, transparent); }
          50% { transform: scale(1.12); box-shadow: 0 0 26px var(--c); } }
        @keyframes schweben { 0%,100% { transform: translateY(0) rotate(-6deg); } 50% { transform: translateY(-6px) rotate(6deg); } }
        @keyframes atmen { 50% { opacity: .4; } }
        @keyframes auftauchen { from { opacity: 0; transform: translate(-50%, -35%); } }
        .werte { display: grid; grid-template-columns: repeat(5, 1fr); gap: 8px; padding: 8px 6px 2px; }
        .wert { display: flex; align-items: center; gap: 8px; padding: 8px 10px; border-radius: 14px;
          background: color-mix(in srgb, var(--c) 12%, transparent); border: 1px solid color-mix(in srgb, var(--c) 40%, transparent);
          animation: auftauchen2 .7s ease-out both; transition: all .5s; }
        .wert ha-icon { color: var(--c); --mdc-icon-size: 26px; }
        .zahl { font-weight: 700; font-size: 1.05em; white-space: nowrap; }
        .wtitel { font-size: .72em; opacity: .75; }
        @keyframes auftauchen2 { from { opacity: 0; transform: translateY(8px); } }
        @container (max-width: 560px) {
          .ring { width: 30px; height: 30px; } .ring ha-icon { --mdc-icon-size: 18px; }
          .gross .ring { width: 40px; height: 40px; } .gross .ring ha-icon { --mdc-icon-size: 24px; }
          .lbl { font-size: .66em; } .sub { font-size: .58em; } .node { min-width: 50px; } .rate { display: none; }
          .bild { aspect-ratio: 720 / 520; }
          .werte { grid-template-columns: repeat(2, 1fr); } .wert:first-child { grid-column: span 2; }
        }
      </style>
      <ha-card>
        <div class="sterne">${Array.from({ length: 22 }, (_, i) =>
          `<i style="left:${(i * 37) % 100}%;top:${(i * 53) % 45}%;animation-delay:-${(i * 0.7) % 3}s"></i>`).join('')}</div>
        <div class="kopf"><ha-icon icon="${online ? 'mdi:web-check' : 'mdi:web-off'}"></ha-icon>
          <div><div class="t1">${esc(c.title || 'Internet über Starlink')}</div>
          <div class="t2">${online ? (behindert ? 'Internet läuft, aber die Sicht ist behindert' : 'Alles in Ordnung – Internet läuft') : 'Kein Internet!'}</div></div>
          <div class="punkt"></div></div>
        <div class="bild">
          <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
            <defs><filter id="glow" x="-50%" y="-50%" width="200%" height="200%">
              <feGaussianBlur stdDeviation="2.5" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
            </filter></defs>
            ${lines}
          </svg>
          ${online ? '<div class="rate"></div>' : ''}
          ${nodes}
        </div>
        <div class="werte">
          ${kachel('ping', 'mdi:timer-outline', 'Reaktionszeit')}
          ${kachel('down', 'mdi:download', 'Download gerade')}
          ${kachel('up', 'mdi:upload', 'Upload gerade')}
          ${kachel('drop', 'mdi:package-variant-remove', 'verlorene Pakete')}
          ${kachel('power', 'mdi:flash', 'Stromverbrauch')}
        </div>
      </ha-card>`;
    this.shadowRoot.querySelectorAll('.node[data-e]').forEach(el => {
      const e = el.dataset.e;
      if (!e) return;
      el.addEventListener('click', () => {
        this.dispatchEvent(new CustomEvent('hass-more-info', { detail: { entityId: e }, bubbles: true, composed: true }));
      });
    });
    const map = { ping: c.ping, down: c.down, up: c.up, drop: c.drop, power: c.power };
    this.shadowRoot.querySelectorAll('.wert[data-w]').forEach(el => {
      const e = map[el.dataset.w];
      if (e) el.addEventListener('click', () =>
        this.dispatchEvent(new CustomEvent('hass-more-info', { detail: { entityId: e }, bubbles: true, composed: true })));
    });
    this._werte();
  }
}

if (!customElements.get('eufy-starlink-card')) {
  customElements.define('eufy-starlink-card', EufyStarlinkCard);
  window.customCards = window.customCards || [];
  window.customCards.push({ type: 'eufy-starlink-card', name: 'Starlink-Karte', description: 'Satellit, Schüssel, Router und Geräte als animiertes Schaubild' });
}
