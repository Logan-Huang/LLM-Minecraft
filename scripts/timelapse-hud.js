// The inventory over the viewer page in the recordings, as a player sees it: the hotbar at the
// bottom with hearts, food, armour, air and experience over it, and the inventory window at the
// right (the player in its armour, the armour and offhand slots, the bag, the hotbar). Drawn with
// the game's own sprites, font and item pictures, served by the viewer from prismarine-viewer's
// textures. The state comes from src/viewer/hud.ts each picture: window.__hud(state).
(() => {
  const ROOT = `/textures/${window.__hudVersion || '1.21.4'}/`;
  const HUD = 'gui/sprites/hud/';
  const images = new Map();
  let fresh = true; // a picture finished loading: draw again
  function load(p) {
    let e = images.get(p);
    if (!e) {
      e = { img: new Image(), ok: false, bad: false };
      e.img.onload = () => {
        e.ok = true;
        fresh = true;
      };
      e.img.onerror = () => {
        e.bad = true;
        fresh = true;
      };
      e.img.src = ROOT + p + '.png';
      images.set(p, e);
    }
    return e;
  }
  const ready = (p) => {
    const e = load(p);
    return e.ok ? e.img : null;
  };
  for (const s of ['hotbar', 'hotbar_selection', 'hotbar_offhand_left', 'experience_bar_background', 'experience_bar_progress',
    'heart/container', 'heart/full', 'heart/half', 'food_empty', 'food_full', 'food_half', 'armor_empty', 'armor_half', 'armor_full',
    'air', 'air_bursting']) load(HUD + s);
  for (const p of ['gui/container/inventory', 'font/ascii', 'entity/player/wide/steve', 'gui/sprites/container/slot/helmet',
    'gui/sprites/container/slot/chestplate', 'gui/sprites/container/slot/leggings', 'gui/sprites/container/slot/boots',
    'gui/sprites/container/slot/shield']) load(p);

  // A texture's first frame (animated ones are strips), tinted (grass, leaves, leather) and shaded
  // (the sides of a cube), cached.
  const variants = new Map();
  function variant(p, tint, shade, crop) {
    const key = `${p}|${tint || ''}|${shade || 1}|${crop || ''}`;
    const hit = variants.get(key);
    if (hit) return hit;
    const img = ready(p);
    if (!img) return null;
    const w = img.width;
    const h = crop === 'whole' ? img.height : Math.min(img.height, w);
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d');
    g.imageSmoothingEnabled = false;
    g.drawImage(img, 0, 0, w, h, 0, 0, w, h);
    if (tint) {
      g.globalCompositeOperation = 'multiply';
      g.fillStyle = tint;
      g.fillRect(0, 0, w, h);
      g.globalCompositeOperation = 'destination-in';
      g.drawImage(img, 0, 0, w, h, 0, 0, w, h);
    }
    if (shade && shade !== 1) {
      g.globalCompositeOperation = 'source-atop';
      g.fillStyle = `rgba(0,0,0,${1 - shade})`;
      g.fillRect(0, 0, w, h);
    }
    variants.set(key, c);
    return c;
  }

  // The game's font (ascii.png: 16 by 16 glyphs of 8 by 8), each glyph as wide as its pixels.
  let glyphW = null;
  function fontReady() {
    if (glyphW) return true;
    const img = ready('font/ascii');
    if (!img) return false;
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    const cell = img.width / 16;
    glyphW = [];
    for (let ch = 0; ch < 256; ch++) {
      const x0 = (ch % 16) * cell;
      const y0 = Math.floor(ch / 16) * cell;
      let w = 0;
      for (let x = cell - 1; x >= 0 && !w; x--) for (let y = 0; y < cell; y++) if (d[((y0 + y) * c.width + x0 + x) * 4 + 3] > 0) { w = x + 1; break; }
      glyphW.push(ch === 32 ? 3 : w);
    }
    return true;
  }
  function textWidth(s) {
    let w = 0;
    for (const ch of s) w += (glyphW[ch.charCodeAt(0)] ?? 5) + 1;
    return w;
  }
  function text(g, s, x, y, colour) {
    const atlas = variant('font/ascii', colour, 1, 'whole');
    if (!atlas || !glyphW) return;
    const cell = atlas.width / 16;
    for (const ch of s) {
      const k = ch.charCodeAt(0) & 255;
      g.drawImage(atlas, (k % 16) * cell, Math.floor(k / 16) * cell, cell, cell, x, y, 8, 8);
      x += glyphW[k] + 1;
    }
  }
  const shadowed = (g, s, x, y) => {
    text(g, s, x + 1, y + 1, '#3f3f3f');
    text(g, s, x, y, '#ffffff');
  };

  // One item in a 16 by 16 slot at x, y (GUI pixels), as the game draws it: a picture, or a block
  // seen from above at an angle (the game's 30 and 225 degrees, at 0.625 of the slot).
  function drawIcon(g, icon, x, y) {
    if (!icon) return;
    if (icon.kind === 'flat') {
      const v = variant(icon.tex, icon.tint, 1);
      if (v) g.drawImage(v, x, y, 16, 16);
      else if (load(icon.tex).bad) drawLabel(g, icon.tex.split('/').pop(), x, y);
      return;
    }
    if (icon.kind === 'shield') {
      const img = ready(icon.tex);
      if (!img) return;
      const k = img.width / 64; // the plate's front face: 12 by 22 at 1,1
      g.drawImage(img, 1 * k, 1 * k, 12 * k, 22 * k, x + 3.6, y, 8.7, 16);
      return;
    }
    if (icon.kind === 'none') {
      drawLabel(g, icon.label, x, y);
      return;
    }
    const tint = icon.tint || [];
    const top = variant(icon.top, tint[0], 1);
    const left = variant(icon.left, tint[1], 0.8);
    const right = variant(icon.right, tint[2], 0.6);
    if (!top || !left || !right) return;
    const W = 14.14;
    const h = 7.07;
    const H = icon.half ? 4.33 : 8.66;
    const x0 = x + (16 - W) / 2;
    const y0 = y + (16 - h - H) / 2;
    const face = (img, a, b, c, d, e, f, half) => {
      g.save();
      g.translate(x0, y0);
      g.transform(a, b, c, d, e, f);
      const s = img.width;
      // A hair over the unit square so the faces meet with no seam.
      if (half) g.drawImage(img, 0, s / 2, s, s / 2, -0.01, -0.01, 1.02, 1.02);
      else g.drawImage(img, 0, 0, s, s, -0.01, -0.01, 1.02, 1.02);
      g.restore();
    };
    face(left, W / 2, h / 2, 0, H, 0, h / 2, icon.half);
    face(right, W / 2, -h / 2, 0, H, W / 2, h, icon.half);
    face(top, W / 2, h / 2, -W / 2, h / 2, W / 2, 0, false);
  }
  function drawLabel(g, label, x, y) {
    g.fillStyle = 'rgba(60,60,60,0.9)';
    g.fillRect(x + 1, y + 1, 14, 14);
    if (fontReady()) {
      g.save();
      g.translate(x + 2, y + 5);
      g.scale(0.5, 0.5);
      text(g, String(label).slice(0, 5), 0, 0, '#ffffff');
      g.restore();
    }
  }
  // An item with its count and its wear, as in a slot.
  function drawSlot(g, s, icons, x, y) {
    if (!s) return;
    drawIcon(g, icons[s.n], x, y);
    if (s.d !== undefined && s.d < 1) {
      const w = Math.round(13 * s.d);
      g.fillStyle = '#000';
      g.fillRect(x + 2, y + 13, 13, 2);
      g.fillStyle = `hsl(${Math.round(s.d * 120)}, 100%, 50%)`;
      g.fillRect(x + 2, y + 13, w, 1);
    }
    if (s.c > 1 && fontReady()) {
      const t = String(s.c);
      shadowed(g, t, x + 19 - 2 - textWidth(t), y + 6 + 3);
    }
  }
  function sprite(g, name, x, y) {
    const img = ready(HUD + name);
    if (img) g.drawImage(img, x, y);
  }

  // The hotbar and what sits over it, in GUI pixels: 240 wide (the hotbar's 182, an offhand slot
  // either side), 50 high; drawn at twice that, as the game does at GUI scale 2.
  const HUD_SCALE = 2;
  const hud = document.createElement('canvas');
  hud.width = 240 * HUD_SCALE;
  hud.height = 50 * HUD_SCALE;
  hud.id = 'tl-hud';
  function drawHud(s) {
    const g = hud.getContext('2d');
    g.setTransform(HUD_SCALE, 0, 0, HUD_SCALE, 0, 0);
    g.clearRect(0, 0, 240, 50);
    g.imageSmoothingEnabled = false;
    const cx = 120;
    const H = 50;
    const L = cx - 91;
    const R = cx + 91;
    sprite(g, 'hotbar', L, H - 22);
    sprite(g, 'hotbar_selection', L - 1 + s.sel * 20, H - 23);
    for (let k = 0; k < 9; k++) drawSlot(g, s.slots[36 + k], s.icons, L + 3 + k * 20, H - 19);
    if (s.slots[45]) {
      sprite(g, 'hotbar_offhand_left', L - 29, H - 23);
      drawSlot(g, s.slots[45], s.icons, L - 26, H - 19);
    }
    sprite(g, 'experience_bar_background', L, H - 29);
    const bar = ready(HUD + 'experience_bar_progress');
    const xpw = Math.floor(Math.max(0, Math.min(1, s.xp)) * 183);
    if (bar && xpw > 0) g.drawImage(bar, 0, 0, xpw, 5, L, H - 29, xpw, 5);
    if (s.level > 0 && fontReady()) {
      const t = String(s.level);
      const x = Math.round(cx - textWidth(t) / 2);
      const y = H - 35;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) text(g, t, x + dx, y + dy, '#000000');
      text(g, t, x, y, '#80ff20');
    }
    const hp = Math.ceil(s.health);
    for (let i = 0; i < 10; i++) {
      const x = L + i * 8;
      sprite(g, 'heart/container', x, H - 39);
      if (hp >= i * 2 + 2) sprite(g, 'heart/full', x, H - 39);
      else if (hp === i * 2 + 1) sprite(g, 'heart/half', x, H - 39);
    }
    if (s.armor > 0) {
      for (let i = 0; i < 10; i++) {
        const k = i * 2 + 1;
        sprite(g, k < s.armor ? 'armor_full' : k === s.armor ? 'armor_half' : 'armor_empty', L + i * 8, H - 49);
      }
    }
    for (let i = 0; i < 10; i++) {
      const x = R - i * 8 - 9;
      sprite(g, 'food_empty', x, H - 39);
      if (i * 2 + 1 < s.food) sprite(g, 'food_full', x, H - 39);
      else if (i * 2 + 1 === s.food) sprite(g, 'food_half', x, H - 39);
    }
    if (s.air < 20) {
      const full = Math.max(0, Math.ceil(((s.air - 2) * 10) / 20));
      const popping = Math.max(0, Math.ceil((s.air * 10) / 20) - full);
      for (let i = 0; i < full + popping; i++) sprite(g, i < full ? 'air' : 'air_bursting', R - i * 8 - 9, H - 49);
    }
  }

  // The inventory window (inventory.png, 176 by 166 GUI pixels), drawn at three times and shown at
  // one and a half.
  const WIN_SCALE = 3;
  const win = document.createElement('canvas');
  win.width = 176 * WIN_SCALE;
  win.height = 166 * WIN_SCALE;
  win.id = 'tl-inv';
  const MATERIAL = { golden: 'gold', turtle: 'turtle_scute' };
  function armourTex(name, legs) {
    const m = /^(\w+?)_(helmet|chestplate|leggings|boots)$/.exec(name || '');
    if (!m) return null;
    const mat = MATERIAL[m[1]] || m[1];
    return variant(`entity/equipment/${legs ? 'humanoid_leggings' : 'humanoid'}/${mat}`, mat === 'leather' ? '#a06540' : undefined, 1, 'whole');
  }
  // The player from the front, as a skin is laid out (64 by 64), two GUI pixels a skin pixel, in its armour.
  function drawPlayer(g, s, x, y) {
    const skin = variant('entity/player/wide/steve', undefined, 1, 'whole');
    if (!skin) return;
    const k = skin.width / 64;
    const part = (img, sx, sy, sw, sh, dx, dy, mirror, grow = 0) => {
      const q = img === skin ? k : img.width / 64;
      g.save();
      g.translate(x + (dx - grow) * 2, y + (dy - grow) * 2);
      const w = (sw + 2 * grow) * 2;
      const h = (sh + 2 * grow) * 2;
      if (mirror) {
        g.translate(w, 0);
        g.scale(-1, 1);
      }
      g.drawImage(img, sx * q, sy * q, sw * q, sh * q, 0, 0, w, h);
      g.restore();
    };
    // Skin, then its outer layer.
    part(skin, 8, 8, 8, 8, 4, 0);
    part(skin, 20, 20, 8, 12, 4, 8);
    part(skin, 44, 20, 4, 12, 0, 8);
    part(skin, 36, 52, 4, 12, 12, 8);
    part(skin, 4, 20, 4, 12, 4, 20);
    part(skin, 20, 52, 4, 12, 8, 20);
    part(skin, 40, 8, 8, 8, 4, 0, false, 0.5);
    part(skin, 20, 36, 8, 12, 4, 8, false, 0.25);
    part(skin, 44, 36, 4, 12, 0, 8, false, 0.25);
    part(skin, 52, 52, 4, 12, 12, 8, false, 0.25);
    part(skin, 4, 36, 4, 12, 4, 20, false, 0.25);
    part(skin, 4, 52, 4, 12, 8, 20, false, 0.25);
    const [helmet, chest, legs, boots] = [5, 6, 7, 8].map((i) => s.slots[i] && s.slots[i].n);
    const lg = armourTex(legs, true);
    if (lg) {
      part(lg, 20, 20, 8, 12, 4, 8, false, 0.4);
      part(lg, 4, 20, 4, 12, 4, 20, false, 0.4);
      part(lg, 4, 20, 4, 12, 8, 20, true, 0.4);
    }
    const bt = armourTex(boots, false);
    if (bt) {
      part(bt, 4, 20, 4, 12, 4, 20, false, 0.6);
      part(bt, 4, 20, 4, 12, 8, 20, true, 0.6);
    }
    const ch = armourTex(chest, false);
    if (ch) {
      part(ch, 20, 20, 8, 12, 4, 8, false, 0.6);
      part(ch, 44, 20, 4, 12, 0, 8, false, 0.6);
      part(ch, 44, 20, 4, 12, 12, 8, true, 0.6);
    }
    const hm = armourTex(helmet, false);
    if (hm) part(hm, 8, 8, 8, 8, 4, 0, false, 0.75);
  }
  function drawWindow(s) {
    const g = win.getContext('2d');
    g.setTransform(WIN_SCALE, 0, 0, WIN_SCALE, 0, 0);
    g.clearRect(0, 0, 176, 166);
    g.imageSmoothingEnabled = false;
    const bg = ready('gui/container/inventory');
    if (bg) g.drawImage(bg, 0, 0, 176, 166, 0, 0, 176, 166);
    // The player in the black box (26,8 to 75,78), standing on its foot (51,75).
    g.save();
    g.beginPath();
    g.rect(26, 8, 49, 70);
    g.clip();
    drawPlayer(g, s, 51 - 16, 75 - 64);
    g.restore();
    if (fontReady()) text(g, 'Crafting', 97, 8, '#404040');
    const empty = ['helmet', 'chestplate', 'leggings', 'boots'];
    for (let i = 0; i < 4; i++) {
      const it = s.slots[5 + i];
      if (it) drawSlot(g, it, s.icons, 8, 8 + i * 18);
      else {
        const img = ready(`gui/sprites/container/slot/${empty[i]}`);
        if (img) g.drawImage(img, 8, 8 + i * 18);
      }
    }
    if (s.slots[45]) drawSlot(g, s.slots[45], s.icons, 77, 62);
    else {
      const img = ready('gui/sprites/container/slot/shield');
      if (img) g.drawImage(img, 77, 62);
    }
    for (let r = 0; r < 2; r++) for (let c = 0; c < 2; c++) drawSlot(g, s.slots[1 + r * 2 + c], s.icons, 98 + c * 18, 18 + r * 18);
    drawSlot(g, s.slots[0], s.icons, 154, 28);
    for (let r = 0; r < 3; r++) for (let c = 0; c < 9; c++) drawSlot(g, s.slots[9 + r * 9 + c], s.icons, 8 + c * 18, 84 + r * 18);
    for (let c = 0; c < 9; c++) {
      if (c === s.sel) {
        // The slot in hand, lit as the game lights a slot under the cursor.
        g.fillStyle = 'rgba(255,255,255,0.5)';
        g.fillRect(8 + c * 18, 142, 16, 16);
      }
      drawSlot(g, s.slots[36 + c], s.icons, 8 + c * 18, 142);
    }
  }

  let last = '';
  window.__hud = (s) => {
    if (!s) return;
    if (!hud.isConnected) document.body.appendChild(hud);
    if (!win.isConnected) document.body.appendChild(win);
    const key = JSON.stringify(s);
    if (key === last && !fresh) return;
    last = key;
    fresh = false;
    drawHud(s);
    drawWindow(s);
  };
})();
