// 9 emotions: colour themes + custom face parameters (two eyes + a mouth)
// eye: slant (degrees, positive = inner corners down) / open (0 line → 1 circle) / curve (negative = smiling eyes) / asym (left-right asymmetry)
// mouth: curve (positive = upturned) / open / w (width) / tilt
export const EMO = {
  平静: { c: '#9fb3bf', top: '#cdd6d2', topInk: '#22262a', bottom: '#e6e2d9', ink: '#22262a', rule: '#5d6b72', speed: 7,
          eye: { slant: 0, open: .12, curve: 0 }, mouth: { curve: 0, open: 0, w: 12, tilt: 0 } },
  开心: { c: '#f0bf4c', top: '#e7d8b3', topInk: '#2a241a', bottom: '#ece5d5', ink: '#2a241a', rule: '#b8862b', speed: 4,
          eye: { slant: 0, open: .1, curve: -1 }, mouth: { curve: .9, open: .2, w: 16, tilt: 0 } },
  伤心: { c: '#6d8fc4', top: '#1f2733', topInk: '#e6e1d8', bottom: '#e1e3e2', ink: '#1f2733', rule: '#e0533d', speed: 8,
          eye: { slant: 8, open: .25, curve: 0 }, mouth: { curve: -.75, open: 0, w: 13, tilt: 0 }, brow: { tilt: -3.5, y: 0, arch: -.5 } },
  生气: { c: '#e0533d', top: '#2c2220', topInk: '#efe3d9', bottom: '#e8dfd6', ink: '#2c2220', rule: '#d9493b', speed: 2.2,
          eye: { slant: 0, open: .2, curve: 0 }, mouth: { curve: -.35, open: 0, w: 12, tilt: 0 }, brow: { tilt: 4.5, y: 1.5, arch: 0 } },
  焦虑: { c: '#d38b4f', top: '#e5dac8', topInk: '#2e241b', bottom: '#ebe4d8', ink: '#2e241b', rule: '#b8743a', speed: 2.8,
          eye: { slant: 0, open: .7, curve: 0 }, mouth: { curve: 0, open: 0, w: 14, tilt: 0, wave: 1 }, brow: { tilt: -2.5, y: -2, arch: .5 } },
  惊讶: { c: '#9a7fd6', top: '#dad4e6', topInk: '#262233', bottom: '#e9e5df', ink: '#262233', rule: '#7f66c2', speed: 3,
          eye: { slant: 0, open: 1, curve: 0 }, mouth: { curve: 0, open: 1, w: 7, tilt: 0 } },
  厌恶: { c: '#7fa86a', top: '#283027', topInk: '#e4e6da', bottom: '#e3e2d6', ink: '#283027', rule: '#6f9a5c', speed: 5,
          eye: { slant: 8, open: .2, curve: 0, asym: .25 }, mouth: { curve: -.3, open: 0, w: 13, tilt: -12 } },
  疑问: { c: '#8db7ae', top: '#d1dcd8', topInk: '#1f2a28', bottom: '#e7e5dd', ink: '#1f2a28', rule: '#4f8077', speed: 6,
          eye: { slant: 0, open: .55, curve: 0, asym: -.35 }, mouth: { curve: .05, open: 0, w: 10, tilt: 14 } },
  关心: { c: '#e09cb2', top: '#e7d4d6', topInk: '#33232a', bottom: '#ece4de', ink: '#33232a', rule: '#c26f86', speed: 6, headTilt: -8,
          eye: { slant: -8, open: .15, curve: -.6 }, mouth: { curve: .35, open: 0, w: 12, tilt: 0 } },
};
export const EMO_KEYS = Object.keys(EMO);
// English names shown in the UI (Chinese keys are used internally)
export const EN = { 平静: 'calm', 开心: 'happy', 伤心: 'sad', 生气: 'angry', 焦虑: 'anxious', 惊讶: 'surprised', 厌恶: 'disgusted', 疑问: 'puzzled', 关心: 'caring' };
export const en = (k) => EN[k] || k || '';

// any emotion word → one of the 9 (synonyms from lexicon.json)
export function toEmo(word, synonyms) {
  if (EMO[word]) return word;
  for (const [k, words] of Object.entries(synonyms || {})) if (words.some(w => word && word.includes(w))) return k;
  return '平静';
}

// Face: pass an emotion name or a set of (blended) parameters
export function faceSVG(nameOrParams, ink = '#15171b') {
  const e = typeof nameOrParams === 'string' ? EMO[nameOrParams] : nameOrParams;
  const sw = 2.2, cx = 50, eyeY = 44, gap = 11, mouthY = 60;
  const eye = (side) => {
    const x = cx + side * gap, a = e.eye.slant * side, half = 4.5;
    const open = Math.max(0, Math.min(1, e.eye.open + (e.eye.asym || 0) * side));
    let s;
    if (open > .8) s = `<circle r="${2.6 + open}" fill="none" stroke="${ink}" stroke-width="${sw}"/>`;
    else if (Math.abs(e.eye.curve) > .15) s = `<path d="M${-half} 0 Q0 ${e.eye.curve * 4} ${half} 0" fill="none" stroke="${ink}" stroke-width="${sw}" stroke-linecap="round"/>`;
    else s = `<ellipse rx="${half}" ry="${0.6 + open * 3}" fill="${ink}"/>`;
    return `<g transform="translate(${x} ${eyeY}) rotate(${a})">${s}</g>`;
  };
  // Brows: tilt positive = inner ends down (angry), negative = inner ends up (sad / anxious); a = opacity (for blending)
  const brow = (side) => {
    const b = e.brow; if (!b || (b.a ?? 1) < .25) return '';
    const x = cx + side * gap, y = eyeY - 8 + (b.y || 0), inner = x - side * 5, outer = x + side * 5;
    return `<path d="M${inner} ${y + b.tilt} Q${x} ${y + b.tilt / 2 - (b.arch || 0)} ${outer} ${y - b.tilt * .3}" fill="none" stroke="${ink}" stroke-width="${sw}" stroke-linecap="round" opacity="${Math.min(1, b.a ?? 1)}"/>`;
  };
  const m = e.mouth, h = m.w / 2;
  const mouth = m.open > .6
    ? `<ellipse rx="${h * .7}" ry="${3 + m.open * 2}" fill="none" stroke="${ink}" stroke-width="${sw}"/>`
    : m.wave > .5   // wavy mouth (anxious)
    ? `<path d="M${-h} 0 q${h / 3} -2.4 ${h * 2 / 3} 0 t${h * 2 / 3} 0 t${h * 2 / 3} 0" fill="none" stroke="${ink}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"/>`
    : `<path d="M${-h} 0 Q0 ${m.curve * 9} ${h} 0${m.open ? ` Q0 ${m.curve * 9 + m.open * 8} ${-h} 0` : ''}" fill="none" stroke="${ink}" stroke-width="${sw}" stroke-linecap="round"/>`;
  return `<svg viewBox="0 0 100 100" aria-hidden="true"><g transform="rotate(${e.headTilt || 0} 50 50)">${brow(-1)}${brow(1)}${eye(-1)}${eye(1)}<g transform="translate(${cx} ${mouthY}) rotate(${m.tilt})">${mouth}</g></g></svg>`;
}

export function glowStyle(color, speed) {
  return `background:radial-gradient(circle at 45% 42%, ${color} 0%, ${color}cc 45%, ${color}00 72%);--speed:${speed}s`;
}
export function orbHTML(name) {
  const e = EMO[name];
  return `<div class="orb"><div class="glow" style="${glowStyle(e.c, e.speed)}"></div>${faceSVG(name)}</div>`;
}

// Blend several emotions by weight: face parameters and colours are weighted averages
export function blendParams(w) {
  const tot = Object.values(w).reduce((a, b) => a + b, 0) || 1;
  const p = { eye: { slant: 0, open: 0, curve: 0, asym: 0 }, mouth: { curve: 0, open: 0, w: 0, tilt: 0, wave: 0 }, brow: { tilt: 0, y: 0, arch: 0, a: 0 }, headTilt: 0 };
  for (const [k, v] of Object.entries(w)) {
    const e = EMO[k], f = v / tot;
    for (const key of ['slant', 'open', 'curve', 'asym']) p.eye[key] += (e.eye[key] || 0) * f;
    for (const key of ['curve', 'open', 'w', 'tilt', 'wave']) p.mouth[key] += (e.mouth[key] || 0) * f;
    if (e.brow) { for (const key of ['tilt', 'y', 'arch']) p.brow[key] += (e.brow[key] || 0) * f; p.brow.a += f; }
    p.headTilt += (e.headTilt || 0) * f;
  }
  return p;
}
export function mixColor(w) {
  const tot = Object.values(w).reduce((a, b) => a + b, 0) || 1;
  let r = 0, g = 0, b = 0;
  for (const [k, v] of Object.entries(w)) {
    const n = parseInt(EMO[k].c.slice(1), 16);
    r += (n >> 16) * v / tot; g += ((n >> 8) & 255) * v / tot; b += (n & 255) * v / tot;
  }
  const h = (x) => Math.round(x).toString(16).padStart(2, '0');
  return '#' + h(r) + h(g) + h(b);
}

// apply an emotion's colour theme to an element
export function applyTheme(el, name) {
  const e = EMO[name];
  for (const k of ['top', 'topInk', 'bottom', 'ink', 'rule']) el.style.setProperty('--' + k, e[k]);
  el.style.setProperty('--emo', e.c);
}
