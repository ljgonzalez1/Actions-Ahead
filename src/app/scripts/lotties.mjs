// Writes the Lottie animations of the site (src/assets/lottie/*.json). They are drawn here, with
// code, so they can be changed without any design tool: lines that draw themselves (trim paths),
// stations that pop in (scale with overshoot) and soft loops.
//   node scripts/lotties.mjs
import { mkdirSync, writeFileSync } from 'node:fs';

const OUT = new URL('../src/assets/lottie/', import.meta.url);
const FPS = 60;
const SIZE = 512;

/* ───────────── building blocks ───────────── */

const hex = (h) => {
  const n = Number.parseInt(h.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, 1];
};
const fixed = (k) => ({ a: 0, k });
const EASE_OUT = { o: { x: [0.33], y: [0] }, i: { x: [0.2], y: [1] } };
const EASE_IO = { o: { x: [0.42], y: [0] }, i: { x: [0.58], y: [1] } };
/** Keyframes: [[frame, value], …] (values as arrays) */
const anim = (frames, ease = EASE_OUT) => ({
  a: 1,
  k: frames.map(([t, s], i) => (i < frames.length - 1 ? { t, s: [].concat(s), ...ease } : { t, s: [].concat(s) })),
});

const transform = (o = {}) => ({
  ty: 'tr',
  p: o.p ?? fixed([0, 0]),
  a: o.a ?? fixed([0, 0]),
  s: o.s ?? fixed([100, 100]),
  r: o.r ?? fixed(0),
  o: o.o ?? fixed(100),
  sk: fixed(0),
  sa: fixed(0),
});

const polyline = (pts) => ({ ty: 'sh', ks: fixed({ i: pts.map(() => [0, 0]), o: pts.map(() => [0, 0]), v: pts, c: false }) });
const ellipse = (r) => ({ ty: 'el', p: fixed([0, 0]), s: fixed([r * 2, r * 2]) });
const stroke = (color, w) => ({ ty: 'st', c: fixed(hex(color)), o: fixed(100), w: fixed(w), lc: 2, lj: 2, ml: 4 });
const fill = (color) => ({ ty: 'fl', c: fixed(hex(color)), o: fixed(100), r: 1 });
const trim = (end) => ({ ty: 'tm', s: fixed(0), e: end, o: fixed(0), m: 1 });

let index = 0;
const layer = (name, shapes, op, ks = {}) => ({
  ddd: 0,
  ind: ++index,
  ty: 4,
  nm: name,
  sr: 1,
  ks: { o: ks.o ?? fixed(100), r: fixed(0), p: ks.p ?? fixed([0, 0, 0]), a: fixed([0, 0, 0]), s: ks.s ?? fixed([100, 100, 100]) },
  ao: 0,
  shapes,
  ip: 0,
  op,
  st: 0,
  bm: 0,
});

const group = (name, items, tr) => ({ ty: 'gr', nm: name, it: [...items, tr ?? transform()] });

/** A line that draws itself between two frames */
const drawnLine = (name, pts, color, w, from, to, op) => layer(name, [group(name, [polyline(pts), stroke(color, w), trim(anim([[from, 0], [to, 100]]))])], op);

/** A station: a disc with a ring that pops in (overshoot) at a frame */
const station = (name, [x, y], r, ring, fillColor, at, op, pulse = null) => {
  const pop = anim([
    [at, [0, 0]],
    [at + 12, [118, 118]],
    [at + 20, [100, 100]],
  ]);
  const scale = pulse
    ? anim(
        [
          [at, [0, 0]],
          [at + 12, [118, 118]],
          [at + 20, [100, 100]],
          [pulse[0], [100, 100]],
          [(pulse[0] + pulse[1]) / 2, [108, 108]],
          [pulse[1], [100, 100]],
        ],
        EASE_IO,
      )
    : pop;
  return layer(name, [group(name, [ellipse(r), fill(fillColor), stroke(ring, r * 0.42)], transform({ p: fixed([x, y]), s: scale }))], op);
};

const doc = (name, op, layers) => {
  index = 0;
  return { v: '5.7.4', fr: FPS, ip: 0, op, w: SIZE, h: SIZE, nm: name, ddd: 0, assets: [], layers, markers: [] };
};

/* ───────────── the animations ───────────── */

const VIVID = { violet: '#7b5cff', teal: '#00a99d', coral: '#ff6a4d', amber: '#f2a900', green: '#1fbf5f', ink: '#2a2833', paper: '#ffffff' };

/**
 * Start: three lines draw themselves into a central station (the logo), their stops pop in
 * and the station breathes. Intro: frames 0–110; soft loop: 110–170 (played while the site loads).
 */
function splash() {
  const OP = 170;
  const W = 30;
  const l1 = [[144, 80], [144, 304], [256, 416]];
  const l2 = [[256, 80], [256, 416]];
  const l3 = [[368, 80], [368, 304], [256, 416]];
  // Lower layers first in the list are drawn on top in Lottie: stations go first
  index = 0;
  const layers = [
    station('station', [256, 416], 46, VIVID.ink, VIVID.paper, 74, OP, [110, 170]),
    station('stop-1', [144, 176], 22, VIVID.violet, VIVID.paper, 30, OP),
    station('stop-2', [256, 236], 22, VIVID.teal, VIVID.paper, 22, OP),
    station('stop-3', [368, 160], 22, VIVID.coral, VIVID.paper, 38, OP),
    drawnLine('line-3', l3, VIVID.coral, W, 16, 86, OP),
    drawnLine('line-2', l2, VIVID.teal, W, 0, 70, OP),
    drawnLine('line-1', l1, VIVID.violet, W, 8, 78, OP),
  ];
  const d = doc('splash', OP, layers);
  d.markers = [
    { tm: 0, cm: 'intro', dr: 110 },
    { tm: 110, cm: 'idle', dr: 60 },
  ];
  return d;
}

/** A completed line: a ring closes and a check is drawn, with a short burst */
function done() {
  const OP = 90;
  index = 0;
  const ring = layer('ring', [group('ring', [ellipse(150), stroke(VIVID.green, 30), trim(anim([[0, 0], [30, 100]]))], transform({ p: fixed([256, 256]) }))], OP);
  const check = drawnLine('check', [[184, 262], [236, 314], [334, 204]], VIVID.green, 34, 24, 48, OP);
  const rays = [0, 60, 120, 180, 240, 300].map((deg, i) => {
    const a = (deg * Math.PI) / 180;
    const p1 = [256 + Math.cos(a) * 190, 256 + Math.sin(a) * 190];
    const p2 = [256 + Math.cos(a) * 232, 256 + Math.sin(a) * 232];
    const color = [VIVID.amber, VIVID.coral, VIVID.violet][i % 3];
    return layer(`ray-${i}`, [group('ray', [polyline([p1, p2]), stroke(color, 18), { ty: 'tm', s: anim([[48, 0], [70, 100]]), e: anim([[40, 0], [60, 100]]), o: fixed(0), m: 1 }])], OP);
  });
  return doc('done', OP, [check, ring, ...rays]);
}

/** Nothing yet: a dashed route and a pin that bounces softly (loops) */
function empty() {
  const OP = 120;
  index = 0;
  const route = layer(
    'route',
    [group('route', [polyline([[96, 400], [96, 300], [210, 300], [210, 190], [330, 190]]), { ...stroke(VIVID.violet, 20), d: [{ n: 'd', nm: 'dash', v: fixed(36) }, { n: 'g', nm: 'gap', v: fixed(28) }, { n: 'o', nm: 'offset', v: anim([[0, 0], [OP, -128]], EASE_IO) }] }])],
    OP,
  );
  const pin = layer(
    'pin',
    [
      group('pin', [ellipse(46), fill(VIVID.coral)], transform({ p: anim([[0, [380, 150]], [30, [380, 128]], [60, [380, 150]], [90, [380, 128]], [120, [380, 150]]], EASE_IO) })),
    ],
    OP,
  );
  const dot = station('start', [96, 400], 26, VIVID.ink, VIVID.paper, 0, OP);
  return doc('empty', OP, [pin, dot, route]);
}

/** Working: three stops travel along a track (a seamless loop: each one is a phase of the same wave) */
function loading() {
  const OP = 90;
  const SAMPLES = 12;
  const LINEAR = { o: { x: [0.5], y: [0.5] }, i: { x: [0.5], y: [0.5] } };
  index = 0;
  const track = layer('track', [group('track', [polyline([[96, 256], [416, 256]]), stroke('#b9b4c7', 20)])], OP);
  const colors = [VIVID.violet, VIVID.teal, VIVID.coral];
  const dots = colors.map((c, i) => {
    const frames = [];
    for (let k = 0; k <= SAMPLES; k++) {
      const t = (k / SAMPLES) * OP;
      const phase = (t / OP + i / colors.length) % 1;
      frames.push([t, [96 + 320 * (0.5 - 0.5 * Math.cos(2 * Math.PI * phase)), 256]]);
    }
    return layer(`dot-${i}`, [group('dot', [ellipse(26), fill(c)], transform({ p: anim(frames, LINEAR) }))], OP);
  });
  return doc('loading', OP, [...dots, track]);
}

/*
 * Icons that move (APP_LOTTIES). Their colour is a slot («ink»): the page gives it the colour of the
 * text around them (light and dark themes), so they look like the other icons.
 */
const INK = 'ink';
const inkStroke = (w) => ({ ty: 'st', c: { a: 0, k: hex(VIVID.ink), sid: INK }, o: fixed(100), w: fixed(w), lc: 2, lj: 2, ml: 4 });
const withInk = (d) => ({ ...d, slots: { [INK]: { p: { a: 0, k: hex(VIVID.ink) } } } });

/**
 * The arrow of a bar that does not fit: a chevron pointing right (rotated by the page for the other
 * sides) that nudges forward twice, softly. Frames 0–42; frame 0 is the still icon.
 */
function chevron() {
  const OP = 42;
  index = 0;
  const nudge = anim(
    [
      [0, [256, 256]],
      [12, [292, 256]],
      [24, [256, 256]],
      [33, [270, 256]],
      [42, [256, 256]],
    ],
    EASE_IO,
  );
  const arrow = layer('chevron', [group('chevron', [polyline([[196, 112], [340, 256], [196, 400]]), inkStroke(88)], transform({ p: nudge, a: fixed([268, 256]) }))], OP);
  return withInk(doc('chevron', OP, [arrow]));
}

/**
 * The menu button of phones: three bars that turn into a cross when the menu opens (frames 0–20)
 * and back into bars when it closes (frames 20–40).
 */
function menu() {
  const OP = 40;
  const W = 56;
  const half = 144;
  index = 0;
  const bar = (name, y, toY, rot) =>
    layer(
      name,
      [
        group(
          name,
          [polyline([[-half, 0], [half, 0]]), inkStroke(W)],
          transform({
            p: anim([[0, [256, y]], [20, [256, toY]], [40, [256, y]]], EASE_IO),
            r: anim([[0, 0], [20, rot], [40, 0]], EASE_IO),
          }),
        ),
      ],
      OP,
    );
  const middle = layer(
    'middle',
    [
      group(
        'middle',
        [polyline([[-half, 0], [half, 0]]), inkStroke(W)],
        transform({ p: fixed([256, 256]), s: anim([[0, [100, 100]], [12, [0, 100]], [28, [0, 100]], [40, [100, 100]]], EASE_IO), o: anim([[0, 100], [10, 0], [30, 0], [40, 100]], EASE_IO) }),
      ),
    ],
    OP,
  );
  const d = doc('menu', OP, [bar('top', 160, 256, 45), middle, bar('bottom', 352, 256, -45)]);
  d.markers = [
    { tm: 0, cm: 'open', dr: 20 },
    { tm: 20, cm: 'close', dr: 20 },
  ];
  return withInk(d);
}

mkdirSync(OUT, { recursive: true });
for (const [name, data] of Object.entries({ splash: splash(), done: done(), empty: empty(), loading: loading(), chevron: chevron(), menu: menu() })) {
  writeFileSync(new URL(`${name}.json`, OUT), JSON.stringify(data));
  console.log(`src/assets/lottie/${name}.json`);
}
