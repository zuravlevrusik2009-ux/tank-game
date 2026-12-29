// world.js — карта с рельефом: земля, небо, свет, препятствия (здания и камни) и их коллизии.
//
// Разделение для будущего переноса в Godot:
//   • ДАННЫЕ карты (BUILDINGS, ROCKS) — простые массивы чисел → станут сценой с StaticBody3D.
//   • ЛОГИКА коллизий (collideCircle, isPointBlocked, raycastBlocked) — только числа, без Three.js.
//     В Godot её заменит физический движок, а tank.js будет вызывать move_and_slide().
//   • ВИЗУАЛ (методы _build*) — только Three.js, в Godot это просто MeshInstance3D.
//
// Координаты: плоскость XZ, высота Y. Земля — это getGroundHeight(x, z) (см. блок «РЕЛЬЕФ» ниже), а не y = 0.
// Размер карты: 200 × 200 м. У препятствий высоты абсолютные: y0 — низ (заглублён в землю), h — верх.

import * as THREE from 'three';
import { clamp, mulberry32 } from './mathUtils.js';

export const MAP_HALF = 100; // карта: от -100 до +100 по X и Z

// Здания и низкие стены-укрытия: центр (x, z), размеры w (по X), d (по Z), высота h, поворот yaw (рад).
const BUILDINGS = [
  { x: -28, z: -30, w: 14, d: 10, h: 7, yaw: 0.15 },
  { x: 34, z: -22, w: 10, d: 16, h: 9, yaw: -0.1 },
  { x: -40, z: 25, w: 18, d: 9, h: 6, yaw: 0.4 },
  { x: 22, z: 40, w: 12, d: 12, h: 11, yaw: 0 },
  { x: 62, z: 30, w: 8, d: 8, h: 5, yaw: 0.7 },
  { x: -65, z: -55, w: 16, d: 12, h: 8, yaw: -0.3 },
  { x: 24, z: -76, w: 24, d: 6, h: 4.5, yaw: 0.05 },
  // низкие стены — удобно проверять столкновения рядом со стартом
  { x: 12, z: -14, w: 6, d: 1.2, h: 1.8, yaw: 0.5 },
  { x: -14, z: 12, w: 1.2, d: 7, h: 1.8, yaw: 0.2 },
  { x: -7, z: -32, w: 5, d: 1.2, h: 1.8, yaw: -0.4 },
];

// Камни: центр (x, z) и радиус r.
const ROCKS = [
  { x: 10, z: -12, r: 2.2 }, { x: -10, z: -8, r: 1.6 }, { x: 18, z: 8, r: 3.2 },
  { x: -18, z: -22, r: 4 }, { x: 45, z: -62, r: 5 }, { x: -50, z: 5, r: 3 },
  { x: 70, z: -10, r: 4.5 }, { x: -75, z: 40, r: 3.5 }, { x: 30, z: 70, r: 3 },
  { x: -30, z: 62, r: 2.5 }, { x: 80, z: 70, r: 4 }, { x: -85, z: -20, r: 3.2 },
  { x: 55, z: -82, r: 3.8 }, { x: -10, z: 45, r: 1.8 }, { x: 8, z: 25, r: 1.4 },
  { x: -60, z: 75, r: 5 },
];

// Зоны, свободные от препятствий: здания и камни, попавшие в зону, не создаются. Зоны двух видов:
//   • круг {x, z, radius}: КОНТУР препятствия ближе radius метров к центру;
//   • квадрат {x, z, halfSize}: контур препятствия пересекает квадрат |dx| ≤ halfSize, |dz| ≤ halfSize.
// Обе зоны — вокруг точки захвата в центре карты: круг 32 м (как раньше) и квадрат 27 м = зона захвата 50 × 50 (halfSize 25,
// см. capturePoint.js) + 2 м запаса, чтобы ни одно препятствие не вставало вплотную к угловым вешкам (без квадрата здание
// (-28,-30) оказывалось в 0.4 м от угла зоны). Затрагивает только генераторы зданий и камней; рельеф
// (getGroundHeight/getGroundNormal) и стены по краю карты не меняются.
const OBSTACLE_EXCLUSION_ZONES = [
  { x: 0, z: 0, radius: 32 },
  { x: 0, z: 0, halfSize: 27 },
];

/** Расстояние от точки (px, pz) до контура препятствия: прямоугольник (x, z, w, d, yaw) или круг (x, z, r). 0 — точка внутри. */
function distanceToFootprint(o, px, pz) {
  const dx = px - o.x;
  const dz = pz - o.z;
  if (o.r !== undefined) return Math.max(0, Math.hypot(dx, dz) - o.r);
  const c = Math.cos(o.yaw);
  const s = Math.sin(o.yaw);
  const lx = dx * c - dz * s; // точка в локальных осях прямоугольника (как в collideCircle)
  const lz = dx * s + dz * c;
  return Math.hypot(lx - clamp(lx, -o.w / 2, o.w / 2), lz - clamp(lz, -o.d / 2, o.d / 2));
}

/** Пересекает ли контур препятствия квадрат зоны (центр x, z; полуразмер halfSize). */
function footprintTouchesSquare(o, zone) {
  const inside = (px, pz) => Math.abs(px - zone.x) <= zone.halfSize && Math.abs(pz - zone.z) <= zone.halfSize;
  if (o.r !== undefined) {
    const ex = Math.max(0, Math.abs(o.x - zone.x) - zone.halfSize);
    const ez = Math.max(0, Math.abs(o.z - zone.z) - zone.halfSize);
    return Math.hypot(ex, ez) < o.r;
  }
  if (distanceToFootprint(o, zone.x, zone.z) === 0) return true; // препятствие накрывает центр зоны целиком
  const c = Math.cos(o.yaw);
  const s = Math.sin(o.yaw);
  // обход четырёх сторон прямоугольника с шагом ≤ 0.5 м (локальные оси → мировые: как у rotation.y)
  const at = (lx, lz) => inside(o.x + lx * c + lz * s, o.z - lx * s + lz * c);
  const nx = Math.max(1, Math.ceil(o.w / 0.5));
  const nz = Math.max(1, Math.ceil(o.d / 0.5));
  for (let i = 0; i <= nx; i++) {
    const lx = (i / nx - 0.5) * o.w;
    if (at(lx, -o.d / 2) || at(lx, o.d / 2)) return true;
  }
  for (let j = 0; j <= nz; j++) {
    const lz = (j / nz - 0.5) * o.d;
    if (at(-o.w / 2, lz) || at(o.w / 2, lz)) return true;
  }
  return false;
}

function inExclusionZone(o) {
  return OBSTACLE_EXCLUSION_ZONES.some((zone) =>
    zone.halfSize !== undefined ? footprintTouchesSquare(o, zone) : distanceToFootprint(o, zone.x, zone.z) < zone.radius
  );
}

const FOG_COLOR = 0xc9d9e4;

// ───────────────────────────── РЕЛЬЕФ: единая точка правды ─────────────────────────────
// Высота земли — ОДНА чистая функция getGroundHeight(x, z) (без Three.js, только числа). От неё зависит всё:
//   • сетка земли (PlaneGeometry) строится по ней, дороги и трава — тоже;
//   • танк садится на неё (tank.js), камера держится над ней, снаряды и прицел летят по ней (raycast);
//   • здания, камни, декали и частицы берут высоту оттуда же.
// Форма карты (зеркальная и по X, и по Z, ось симметрии — центр карты):
//   • два возвышенных спавна (плато +5.5 м) по краям, на z = ±78, пологий спуск к центру;
//   • неглубокая чаша в центре и низины-фланги по бокам (x = ±74, до −3 м);
//   • четыре холма-укрытия (x = ±42, z = ±24) и лёгкая рябь рельефа (на плато она гасится);
//   • за стенами карты рельеф плавно сходит к нулю и на |x|,|z| ≥ 140 м ровно 0 (дальше — плоская равнина).
// Уклоны подобраны так, чтобы быть не круче ~14° (проверено перебором по сетке 0.5 м): тяжёлый танк (3 м/с²)
// спокойно въезжает, а склон ощущается в разгоне (см. tank.js → config.terrain.slopeGravity).
export const TERRAIN = {
  spawnZ: 78, // центры площадок спавна: (0, ±78)
  padHeight: 5.5, // высота плато спавна над «нулевым» уровнем, м
  moundRadius: [70, 62], // полуоси холма-платформы по X и Z, м
  padFlat: 0.35, // доля радиуса, внутри которой плато плоское (≈ ±24 × ±22 м)
  centerDepth: 1.4, // глубина центральной чаши, м
  flankDepth: 3.2, // глубина боковых низин, м
  flankX: 74, // x центров низин
  hillHeight: 2.4, // высота холмов-укрытий, м
  hillX: 42, hillZ: 24, // их положение (зеркально в 4 четвертях)
  fadeStart: 100, fadeEnd: 140, // за стенами карты рельеф сходит к нулю
};

const GROUND_PATCH_HALF = TERRAIN.fadeEnd; // сетка земли покрывает ±140 м — там рельеф уже ровно 0
const GROUND_CELL = 2; // м — размер ячейки сетки земли
const ROAD_LIFT = 0.05; // м — на сколько лента дороги приподнята над землёй (против мерцания; ещё есть polygonOffset)
const BUILDING_EMBED = 0.45; // м — на сколько основание здания заглублено под самую низкую точку земли под ним

/** Верхняя оценка |∇h| (тангенс макс. уклона с запасом). Нужна raycast для безопасного шага по рельефу. */
const TERRAIN_SLOPE_BOUND = 0.45;
const NORMAL_EPS = 0.5; // м — шаг центральной разности для нормали

const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const gauss = (dx, dz, sx, sz) => Math.exp(-0.5 * ((dx / sx) ** 2 + (dz / sz) ** 2));
const fadeOut = (t) => 1 - smoothstep(TERRAIN.fadeStart, TERRAIN.fadeEnd, Math.abs(t));

function moundShape(x, dz) {
  const r = Math.hypot(x / TERRAIN.moundRadius[0], dz / TERRAIN.moundRadius[1]);
  return 1 - smoothstep(TERRAIN.padFlat, 1, r); // 1 на плато → 0 на подножии (гладкая S-кривая)
}

/** Высота земли в точке (x, z), м. Единственный источник правды о рельефе. */
export function getGroundHeight(x, z) {
  const T = TERRAIN;
  const m = moundShape(x, z - T.spawnZ) + moundShape(x, z + T.spawnZ); // 0..1: площадки спавна
  let y = T.padHeight * m;
  y -= T.centerDepth * gauss(x, z, 34, 24);
  y -= T.flankDepth * (gauss(x - T.flankX, z, 17, 46) + gauss(x + T.flankX, z, 17, 46));
  y += T.hillHeight * (
    gauss(x - T.hillX, z - T.hillZ, 11, 13) + gauss(x + T.hillX, z - T.hillZ, 11, 13) +
    gauss(x - T.hillX, z + T.hillZ, 11, 13) + gauss(x + T.hillX, z + T.hillZ, 11, 13)
  );
  // Рябь: произведения косинусов чётны по x и по z, поэтому карта остаётся зеркальной; на плато гасится.
  const roll = 0.5 * Math.cos(x / 13) * Math.cos(z / 16) + 0.12 * Math.cos(x / 7) * Math.cos(z / 9);
  y += roll * (1 - m);
  return y * fadeOut(x) * fadeOut(z);
}

/**
 * Нормаль земли в точке (x, z) — единичный вектор {x, y, z}, y > 0. Считается градиентом той же высоты
 * (центральные разности), поэтому всегда согласована с getGroundHeight. out — необязательный объект для результата.
 */
export function getGroundNormal(x, z, out = { x: 0, y: 1, z: 0 }) {
  const e = NORMAL_EPS;
  const gx = (getGroundHeight(x + e, z) - getGroundHeight(x - e, z)) / (2 * e);
  const gz = (getGroundHeight(x, z + e) - getGroundHeight(x, z - e)) / (2 * e);
  const inv = 1 / Math.sqrt(gx * gx + 1 + gz * gz);
  out.x = -gx * inv;
  out.y = inv;
  out.z = -gz * inv;
  return out;
}

/** Точки спавна: возвышенные площадки по краям карты, смотрят в центр (heading — как у танка, 0 = на −Z). */
export const SPAWN_POINTS = [
  { x: 0, z: TERRAIN.spawnZ, heading: 0 },
  { x: 0, z: -TERRAIN.spawnZ, heading: Math.PI },
];

/**
 * Расстояние t вдоль луча (o + d·t, d — единичный) до первого пересечения с землёй на [0, maxDist] либо −1.
 * Начало луча обязано быть НАД землёй. «Шагание по сфере»: безопасный шаг = просвет / максимальная скорость
 * сближения с землёй (−dy + уклон·|dxz|), поэтому над землёй шаги большие, у земли — мелкие. Затем бисекция.
 */
const RAY_MIN_STEP = 0.25;
function terrainHitDistance(ox, oy, oz, dx, dy, dz, maxDist) {
  const closing = -dy + TERRAIN_SLOPE_BOUND * Math.hypot(dx, dz);
  if (closing <= 1e-6) return -1; // луч уходит вверх быстрее, чем рельеф может подниматься
  const below = (t) => oy + dy * t - getGroundHeight(ox + dx * t, oz + dz * t) <= 0;
  let lo = 0;
  for (let i = 0; i < 300; i++) {
    const clearance = oy + dy * lo - getGroundHeight(ox + dx * lo, oz + dz * lo);
    let hi = lo + Math.max(RAY_MIN_STEP, clearance / closing);
    const last = hi >= maxDist;
    if (last) hi = maxDist;
    if (below(hi)) {
      for (let k = 0; k < 14; k++) {
        const mid = 0.5 * (lo + hi);
        if (below(mid)) hi = mid; else lo = mid;
      }
      return hi;
    }
    if (last) return -1;
    lo = hi;
  }
  return -1;
}
const _GN = { x: 0, y: 1, z: 0 }; // рабочая нормаль для raycast

// Рабочие массивы для raycast (чтобы не создавать мусор каждый вызов).
const _P = [0, 0, 0];
const _D = [0, 0, 0];
const _LO = [0, 0, 0];
const _HI = [0, 0, 0];

// ───────────────────────────── процедурные текстуры ─────────────────────────────

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function canvasTexture(canvas, { repeat = true } = {}) {
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  return t;
}

function makeGroundTexture() {
  const size = 512;
  const c = makeCanvas(size, size);
  const ctx = c.getContext('2d');
  const rnd = mulberry32(11);
  ctx.fillStyle = '#6f7e45';
  ctx.fillRect(0, 0, size, size);
  // Бесшовные пятна: каждое рисуем со смещениями на размер тайла.
  const blob = (x, y, r, style) => {
    ctx.fillStyle = style;
    for (let ox = -1; ox <= 1; ox++) {
      for (let oy = -1; oy <= 1; oy++) {
        ctx.beginPath();
        ctx.arc(x + ox * size, y + oy * size, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  };
  for (let i = 0; i < 40; i++) {
    blob(rnd() * size, rnd() * size, 50 + rnd() * 70, `hsla(${60 + rnd() * 40}, 30%, ${30 + rnd() * 14}%, 0.10)`);
  }
  for (let i = 0; i < 1800; i++) {
    blob(rnd() * size, rnd() * size, 1.5 + rnd() * 7, `hsla(${55 + rnd() * 50}, ${18 + rnd() * 20}%, ${24 + rnd() * 24}%, ${0.15 + rnd() * 0.25})`);
  }
  return canvasTexture(c);
}

function makeRoadTexture() {
  const c = makeCanvas(128, 8);
  const ctx = c.getContext('2d');
  const g = ctx.createLinearGradient(0, 0, 128, 0);
  g.addColorStop(0, 'rgba(139,125,94,0)');
  g.addColorStop(0.18, 'rgba(139,125,94,0.95)');
  g.addColorStop(0.82, 'rgba(139,125,94,0.95)');
  g.addColorStop(1, 'rgba(139,125,94,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 8);
  return canvasTexture(c, { repeat: false });
}

/** Бетон с окнами (withWindows) или просто бетон. Тайл = одно «окно-секция» ~4 × 3.5 м. */
function makeFacadeTexture(withWindows) {
  const size = 128;
  const c = makeCanvas(size, size);
  const ctx = c.getContext('2d');
  const rnd = mulberry32(withWindows ? 5 : 9);
  ctx.fillStyle = '#9a978d';
  ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 500; i++) {
    const l = 55 + rnd() * 25;
    ctx.fillStyle = `hsla(40, 6%, ${l}%, 0.25)`;
    ctx.fillRect(rnd() * size, rnd() * size, 2 + rnd() * 6, 1 + rnd() * 3);
  }
  // горизонтальный шов этажа
  ctx.fillStyle = 'rgba(60,58,52,0.5)';
  ctx.fillRect(0, size - 4, size, 4);
  if (withWindows) {
    ctx.fillStyle = '#4b5560';
    ctx.fillRect(30, 26, 68, 62);
    ctx.fillStyle = 'rgba(255,255,255,0.18)';
    ctx.fillRect(30, 26, 68, 14);
    ctx.strokeStyle = '#6d6a62';
    ctx.lineWidth = 5;
    ctx.strokeRect(30, 26, 68, 62);
    ctx.beginPath();
    ctx.moveTo(64, 26);
    ctx.lineTo(64, 88);
    ctx.stroke();
  }
  return canvasTexture(c);
}

// ───────────────────────────── мир ─────────────────────────────

export class World {
  /** @param {THREE.Scene} scene */
  constructor(scene) {
    this.scene = scene;
    /** Данные для коллизий. Круг: {kind:'circle', x, z, r, h}. Прямоугольник: {kind:'box', x, z, hw, hd, cos, sin, h} */
    this.obstacles = [];

    scene.background = new THREE.Color(FOG_COLOR);
    scene.fog = new THREE.Fog(FOG_COLOR, 130, 520);

    this._facadeTex = { windows: makeFacadeTexture(true), plain: makeFacadeTexture(false) };

    this._buildLighting();
    this._buildSky();
    this._buildGround();
    this._buildBoundary();
    this._buildBuildings();
    this._buildRocks();
    this._buildTufts();
  }

  // ───────────── коллизии (чистая логика, без Three.js) ─────────────

  /**
   * Пересечение круга (x, z, radius) со всеми препятствиями.
   * Возвращает список контактов: нормаль (nx, nz) направлена ОТ препятствия к кругу,
   * depth — глубина проникновения (на столько круг нужно вытолкнуть вдоль нормали).
   */
  collideCircle(x, z, radius) {
    const contacts = [];
    for (const o of this.obstacles) {
      if (o.kind === 'circle') {
        const dx = x - o.x;
        const dz = z - o.z;
        const dist = Math.hypot(dx, dz);
        const minDist = o.r + radius;
        if (dist < minDist) {
          if (dist > 1e-6) contacts.push({ nx: dx / dist, nz: dz / dist, depth: minDist - dist });
          else contacts.push({ nx: 1, nz: 0, depth: minDist });
        }
      } else {
        // Переводим центр круга в локальные оси прямоугольника.
        const dx = x - o.x;
        const dz = z - o.z;
        const lx = dx * o.cos - dz * o.sin;
        const lz = dx * o.sin + dz * o.cos;
        const qx = clamp(lx, -o.hw, o.hw);
        const qz = clamp(lz, -o.hd, o.hd);
        const ddx = lx - qx;
        const ddz = lz - qz;
        const dist = Math.hypot(ddx, ddz);
        let nlx, nlz, depth;
        if (dist > 1e-6) {
          if (dist >= radius) continue;
          nlx = ddx / dist;
          nlz = ddz / dist;
          depth = radius - dist;
        } else {
          // центр внутри прямоугольника — выталкиваем через ближайшую грань
          const px = o.hw - Math.abs(lx);
          const pz = o.hd - Math.abs(lz);
          if (px < pz) { nlx = Math.sign(lx) || 1; nlz = 0; depth = px + radius; }
          else { nlx = 0; nlz = Math.sign(lz) || 1; depth = pz + radius; }
        }
        // локальная нормаль → мировая
        contacts.push({ nx: nlx * o.cos + nlz * o.sin, nz: -nlx * o.sin + nlz * o.cos, depth });
      }
    }
    return contacts;
  }

  // ───────────── рельеф (методы-обёртки: так танку и остальным не нужно импортировать функции) ─────────────

  /** Высота земли в точке (x, z), м. См. блок «РЕЛЬЕФ» вверху файла. */
  getGroundHeight(x, z) {
    return getGroundHeight(x, z);
  }

  /** Единичная нормаль земли {x, y, z} в точке (x, z). out — необязательный объект для результата. */
  getGroundNormal(x, z, out) {
    return getGroundNormal(x, z, out);
  }

  /**
   * Находится ли точка в 3D внутри земли или препятствия (с запасом margin). Нужно камере:
   * холмы блокируют обзор так же, как стены (точка ниже земли + margin считается занятой).
   */
  isPointBlocked(x, y, z, margin = 0) {
    return y < getGroundHeight(x, z) + margin || this.isObstacleAt(x, y, z, margin);
  }

  /** Только препятствия (здания, камни, стены) — без земли. Нужно, например, чтобы не сажать траву внутрь камней. */
  isObstacleAt(x, y, z, margin = 0) {
    for (const o of this.obstacles) {
      // у пограничных стен верх следует за рельефом: высота стены над землёй постоянна
      const top = o.wallHeight !== undefined ? getGroundHeight(x, z) + o.wallHeight : o.h;
      if (y > top + margin) continue;
      if (o.kind === 'circle') {
        const rr = o.r + margin;
        if ((x - o.x) ** 2 + (z - o.z) ** 2 < rr * rr) return true;
      } else {
        const dx = x - o.x;
        const dz = z - o.z;
        const lx = dx * o.cos - dz * o.sin;
        const lz = dx * o.sin + dz * o.cos;
        if (Math.abs(lx) < o.hw + margin && Math.abs(lz) < o.hd + margin) return true;
      }
    }
    return false;
  }

  /** Расстояние от начала луча до первого препятствия (шагами), либо maxDist, если свободно. */
  raycastBlocked(ox, oy, oz, dx, dy, dz, maxDist, margin = 0.4) {
    const step = 0.4;
    const blocked = (t) => this.isPointBlocked(ox + dx * t, oy + dy * t, oz + dz * t, margin);
    for (let t = step; t <= maxDist; t += step) {
      if (blocked(t)) {
        // Нашли занятый шаг [t − step, t]. Уточняем границу бисекцией: на холмах дистанция меняется плавно,
        // и без уточнения камера подтягивалась бы «ступеньками» по 0.4 м.
        let lo = t - step;
        let hi = t;
        for (let k = 0; k < 6; k++) {
          const mid = 0.5 * (lo + hi);
          if (blocked(mid)) hi = mid; else lo = mid;
        }
        return Math.max(0, lo);
      }
    }
    return maxDist;
  }

  /**
   * Точный луч: начало (ox, oy, oz), ЕДИНИЧНОЕ направление (dx, dy, dz), длина maxDist.
    * Ищет ближайшее пересечение с рельефом (getGroundHeight), зданиями (повёрнутые прямоугольники от y0 до h)
    * и камнями (вертикальные цилиндры). Возвращает {t, x, y, z, nx, ny, nz, surface} или null.
    * У попадания в землю нормаль — реальная нормаль склона (getGroundNormal), а не (0, 1, 0).
   * surface: 'ground' | 'concrete' | 'rock'; нормаль направлена НАРУЖУ поверхности.
   * Если начало луча уже внутри препятствия — попадание в t = 0.
   * ignore — необязательный владелец препятствий, которого луч пропускает (у препятствий мира владельца нет;
   * когда в мире появятся танки-цели, у их коллайдеров будет owner, и стрелок передаст сюда себя).
   * Чистые числа без Three.js: используется снарядами и расчётом точки падения для прицела.
   * В Godot это заменит PhysicsRayQueryParameters3D / RayCast3D.
   */
  raycast(ox, oy, oz, dx, dy, dz, maxDist, ignore = null) {
    // Начало луча под землёй (дуло в склоне, снаряд ушёл в холм) — попадание сразу, на поверхности.
    const g0 = getGroundHeight(ox, oz);
    if (oy <= g0) {
      const n0 = getGroundNormal(ox, oz, _GN);
      return { t: 0, x: ox, y: g0, z: oz, nx: n0.x, ny: n0.y, nz: n0.z, surface: 'ground' };
    }

    let bestT = maxDist;
    let nx = 0, ny = 0, nz = 0;
    let surface = null;

    // Рельеф
    const tg = terrainHitDistance(ox, oy, oz, dx, dy, dz, maxDist);
    if (tg >= 0) {
      const n = getGroundNormal(ox + dx * tg, oz + dz * tg, _GN);
      bestT = tg; nx = n.x; ny = n.y; nz = n.z; surface = 'ground';
    }

    for (const o of this.obstacles) {
      if (ignore && o.owner === ignore) continue; // свои препятствия (например, танк стрелка) в луч не попадают
      if (o.kind === 'circle') {
        const px = ox - o.x;
        const pz = oz - o.z;
        const r2 = o.r * o.r;
        const c = px * px + pz * pz - r2;
        if (c < 0 && oy <= o.h && oy >= o.y0) return { t: 0, x: ox, y: oy, z: oz, nx: -dx, ny: -dy, nz: -dz, surface: o.surface };
        // боковая поверхность цилиндра
        const a = dx * dx + dz * dz;
        if (a > 1e-12) {
          const b = px * dx + pz * dz;
          const disc = b * b - a * c;
          if (disc >= 0) {
            const t = (-b - Math.sqrt(disc)) / a;
            if (t >= 0 && t < bestT) {
              const y = oy + dy * t;
              if (y >= o.y0 && y <= o.h) {
                bestT = t;
                nx = (px + dx * t) / o.r; ny = 0; nz = (pz + dz * t) / o.r;
                surface = o.surface;
              }
            }
          }
        }
        // верхняя крышка
        if (dy < -1e-9 && oy > o.h) {
          const t = (o.h - oy) / dy;
          if (t >= 0 && t < bestT) {
            const qx = px + dx * t;
            const qz = pz + dz * t;
            if (qx * qx + qz * qz <= r2) { bestT = t; nx = 0; ny = 1; nz = 0; surface = o.surface; }
          }
        }
      } else {
        // Луч в локальных осях прямоугольника; метод «плит» (slab) по осям x, y, z.
        const rx = ox - o.x;
        const rz = oz - o.z;
        _P[0] = rx * o.cos - rz * o.sin; _P[1] = oy; _P[2] = rx * o.sin + rz * o.cos;
        _D[0] = dx * o.cos - dz * o.sin; _D[1] = dy; _D[2] = dx * o.sin + dz * o.cos;
        _LO[0] = -o.hw; _LO[1] = o.y0; _LO[2] = -o.hd;
        _HI[0] = o.hw; _HI[1] = o.h; _HI[2] = o.hd;
        let tmin = -Infinity;
        let tmax = Infinity;
        let axis = -1;
        let sgn = 0;
        let miss = false;
        for (let i = 0; i < 3; i++) {
          const p = _P[i];
          const d = _D[i];
          if (Math.abs(d) < 1e-12) {
            if (p < _LO[i] || p > _HI[i]) { miss = true; break; }
            continue;
          }
          let t1 = (_LO[i] - p) / d;
          let t2 = (_HI[i] - p) / d;
          let s = -1; // входим через нижнюю грань → нормаль «минус»
          if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; s = 1; }
          if (t1 > tmin) { tmin = t1; axis = i; sgn = s; }
          if (t2 < tmax) tmax = t2;
          if (tmin > tmax) { miss = true; break; }
        }
        if (miss || tmax < 0) continue;
        if (o.wallHeight !== undefined) {
          // Пограничная стена: её верх = рельеф + wallHeight. Если луч входит в стену выше верха — он её перелетает.
          const te = Math.max(tmin, 0);
          const ex = ox + dx * te;
          const ez = oz + dz * te;
          if (oy + dy * te > getGroundHeight(ex, ez) + o.wallHeight) continue;
        }
        if (tmin < 0) return { t: 0, x: ox, y: oy, z: oz, nx: -dx, ny: -dy, nz: -dz, surface: o.surface };
        if (tmin < bestT) {
          bestT = tmin;
          surface = o.surface;
          if (axis === 0) { nx = sgn * o.cos; ny = 0; nz = -sgn * o.sin; }
          else if (axis === 1) { nx = 0; ny = sgn; nz = 0; }
          else { nx = sgn * o.sin; ny = 0; nz = sgn * o.cos; }
        }
      }
    }

    if (!surface) return null;
    return { t: bestT, x: ox + dx * bestT, y: oy + dy * bestT, z: oz + dz * bestT, nx, ny, nz, surface };
  }

  // ───────────── обновление каждый кадр ─────────────

  /** Двигаем «солнце» (и его тень) за игроком, небо — за камерой. */
  update(focusX, focusZ, cameraPosition) {
    // Освещение не меняем — только следим, чтобы рамка теней ехала за землёй под игроком, а не за уровнем y = 0.
    const gy = getGroundHeight(focusX, focusZ);
    this.sun.target.position.set(focusX, gy, focusZ);
    this.sun.position.set(focusX + 55, gy + 95, focusZ + 35);
    this.sun.target.updateMatrixWorld();
    this.sky.position.copy(cameraPosition);
  }

  // ───────────── визуал ─────────────

  _buildLighting() {
    const hemi = new THREE.HemisphereLight(0xcfe3f5, 0x6b6a4e, 1.4);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xfff0d2, 3.0);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    const cam = sun.shadow.camera;
    cam.left = -48;
    cam.right = 48;
    cam.top = 48;
    cam.bottom = -48;
    cam.near = 1;
    cam.far = 300;
    sun.shadow.bias = -0.0003;
    sun.shadow.normalBias = 0.06;
    this.scene.add(sun, sun.target);
    this.sun = sun;
  }

  _buildSky() {
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        // значения заданы сразу в sRGB (без конвертации цветового пространства)
        top: { value: new THREE.Vector3(0.33, 0.55, 0.82) },
        bottom: { value: new THREE.Vector3(0.79, 0.85, 0.89) },
      },
      vertexShader: `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: `
        varying vec3 vDir;
        uniform vec3 top;
        uniform vec3 bottom;
        void main() {
          float h = clamp(vDir.y, 0.0, 1.0);
          gl_FragColor = vec4(mix(bottom, top, pow(h, 0.55)), 1.0);
        }`,
    });
    const sky = new THREE.Mesh(new THREE.SphereGeometry(900, 24, 12), mat);
    sky.frustumCulled = false;
    sky.renderOrder = -1;
    this.scene.add(sky);
    this.sky = sky;
  }

  _buildGround() {
    const tex = makeGroundTexture(); // тайл = 16 м; UV считаем сами по мировым координатам (u = x/16, v = z/16)
    const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 1, metalness: 0 });
    const TILE = 16;

    // Основная сетка: PlaneGeometry 280 × 280 м с ячейкой 2 м, вершины сдвинуты ровно на getGroundHeight(x, z),
    // нормали — из getGroundNormal (тот же градиент, что у физики). Вершины лежат на чётных координатах, поэтому
    // линия стен карты (x, z = ±100) проходит точно по рёбрам сетки.
    const half = GROUND_PATCH_HALF;
    const cells = (half * 2) / GROUND_CELL;
    const geo = new THREE.PlaneGeometry(half * 2, half * 2, cells, cells).rotateX(-Math.PI / 2);
    const pos = geo.attributes.position;
    const nor = geo.attributes.normal;
    const uv = geo.attributes.uv;
    const n = { x: 0, y: 1, z: 0 };
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      pos.setY(i, getGroundHeight(x, z));
      getGroundNormal(x, z, n);
      nor.setXYZ(i, n.x, n.y, n.z);
      uv.setXY(i, x / TILE, z / TILE);
    }
    const ground = new THREE.Mesh(geo, mat);
    ground.receiveShadow = true;
    this.scene.add(ground);

    // Дальняя равнина до ±600 м: за пределами сетки рельеф ровно 0, поэтому плоские плиты стыкуются без щелей.
    const far = 600;
    const rects = [[-far, -far, -half, far], [half, -far, far, far], [-half, -far, half, -half], [-half, half, half, far]];
    const fp = [];
    const fu = [];
    for (const [x0, z0, x1, z1] of rects) {
      fp.push(x0, 0, z0, x0, 0, z1, x1, 0, z0, x0, 0, z1, x1, 0, z1, x1, 0, z0);
      for (let k = 0; k < 18; k += 3) fu.push(fp[fp.length - 18 + k] / TILE, fp[fp.length - 18 + k + 2] / TILE);
    }
    const farGeo = new THREE.BufferGeometry();
    farGeo.setAttribute('position', new THREE.Float32BufferAttribute(fp, 3));
    farGeo.setAttribute('normal', new THREE.Float32BufferAttribute(fp.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
    farGeo.setAttribute('uv', new THREE.Float32BufferAttribute(fu, 2));
    const farGround = new THREE.Mesh(farGeo, mat);
    farGround.receiveShadow = true;
    this.scene.add(farGround);

    // Две грунтовые дороги — ориентиры на местности. Это ленты, подогнанные под рельеф: каждая вершина ленты
    // стоит на getGroundHeight + небольшой подъём (иначе лента утонула бы в склонах или повисла над ними).
    const roadMat = new THREE.MeshStandardMaterial({
      map: makeRoadTexture(),
      transparent: true,
      roughness: 1,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    const road = (width, length, x, z, yaw) => {
      const g = new THREE.PlaneGeometry(width, length, 4, Math.ceil(length / 2)).rotateX(-Math.PI / 2).rotateY(yaw);
      const p = g.attributes.position;
      const gn = g.attributes.normal;
      for (let i = 0; i < p.count; i++) {
        const wx = p.getX(i) + x;
        const wz = p.getZ(i) + z;
        p.setXYZ(i, wx, getGroundHeight(wx, wz) + ROAD_LIFT, wz);
        getGroundNormal(wx, wz, n);
        gn.setXYZ(i, n.x, n.y, n.z);
      }
      const m = new THREE.Mesh(g, roadMat);
      m.receiveShadow = true;
      this.scene.add(m);
    };
    road(10, 200, 0, 0, 0); // север–юг, на ней стартует танк
    road(9, 200, 0, -48, Math.PI / 2); // запад–восток
  }

  /** Материалы граней BoxGeometry [+x, −x, +y, −y, +z, −z]. H — высота стены (от неё зависит повтор окон). */
  _facadeMaterials(w, d, H, windows, tint) {
    const sideMat = (len) => {
      const t = this._facadeTex[windows ? 'windows' : 'plain'].clone();
      t.needsUpdate = true;
      t.repeat.set(Math.max(1, Math.round(len / 4)), Math.max(1, Math.round(H / 3.5)));
      return new THREE.MeshStandardMaterial({ map: t, color: tint, roughness: 0.95 });
    };
    const matX = sideMat(d);
    const matZ = sideMat(w);
    const roofMat = new THREE.MeshStandardMaterial({ color: 0x5a5853, roughness: 1 });
    return { mats: [matX, matX, roofMat, roofMat, matZ, matZ], roofMat };
  }

  /** Высота земли под повёрнутым прямоугольником (сетка 5 × 5 точек): {min, max, center}. */
  _footprintGround(x, z, w, d, yaw) {
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    let min = Infinity;
    let max = -Infinity;
    for (let i = -2; i <= 2; i++) {
      for (let j = -2; j <= 2; j++) {
        const lx = (i / 2) * (w / 2);
        const lz = (j / 2) * (d / 2);
        const gh = getGroundHeight(x + lx * c + lz * s, z - lx * s + lz * c);
        if (gh < min) min = gh;
        if (gh > max) max = gh;
      }
    }
    return { min, max, center: getGroundHeight(x, z) };
  }

  _addBox({ x, z, w, d, h, yaw }, { windows, tint = 0xffffff }) {
    // Посадка на рельеф. Верх здания = земля в центре + h (но не ниже самой высокой точки земли под ним + 1 м).
    // Основание заглублено на BUILDING_EMBED под самую НИЗКУЮ точку земли: на склоне стена «фундамента» уходит
    // вниз до y0, поэтому щели между зданием и землёй на спуске не бывает, а на подъёме здание врезано в склон.
    const g = this._footprintGround(x, z, w, d, yaw);
    const y0 = g.min - BUILDING_EMBED;
    const top = Math.max(g.center + h, g.max + Math.min(h, 1));
    const H = top - y0; // полная высота коробки, включая подземную часть
    const { mats, roofMat } = this._facadeMaterials(w, d, H, windows, tint);

    const group = new THREE.Group();
    group.position.set(x, y0, z);
    group.rotation.y = yaw;

    const body = new THREE.Mesh(new THREE.BoxGeometry(w, H, d), mats);
    body.position.y = H / 2;
    group.add(body);

    if (h >= 4) {
      const slab = new THREE.Mesh(new THREE.BoxGeometry(w + 0.5, 0.35, d + 0.5), roofMat);
      slab.position.y = H + 0.17;
      group.add(slab);
      const vent = new THREE.Mesh(new THREE.BoxGeometry(w * 0.22, 1.3, d * 0.22), roofMat);
      vent.position.set(w * 0.2, H + 0.35 + 0.65, -d * 0.15);
      group.add(vent);
    }

    group.traverse((o) => {
      if (o.isMesh) {
        o.castShadow = true;
        o.receiveShadow = true;
      }
    });
    this.scene.add(group);

    // данные коллизии (локальные оси: ось X = (cos, −sin), ось Z = (sin, cos), как у rotation.y);
    // y0 и h — АБСОЛЮТНЫЕ высоты низа и верха
    this.obstacles.push({
      kind: 'box', x, z, hw: w / 2, hd: d / 2, cos: Math.cos(yaw), sin: Math.sin(yaw), y0, h: top + 0.35,
      surface: 'concrete',
    });
  }

  _buildBuildings() {
    const tints = [0xffffff, 0xe9dcc6, 0xd5dde2, 0xeadfd0];
    BUILDINGS.forEach((b, i) => {
      if (inExclusionZone(b)) return; // индекс i не сдвигается: оттенки остальных зданий прежние
      this._addBox(b, { windows: b.h >= 4, tint: tints[i % tints.length] });
    });
  }

  /**
   * Стены по краю карты. Это BoxGeometry, нарезанная вдоль стены по 2 м: каждая вершина верха стоит на
   * getGroundHeight + высота стены, низ уходит под землю — стена повторяет рельеф без ступенек и щелей.
   * Для коллизий — один длинный прямоугольник на сторону; wallHeight говорит raycast / камере, что верх этой
   * стены не плоский, а «земля + wallHeight».
   */
  _buildBoundary() {
    const len = MAP_HALF * 2 + 4;
    const t = 2;
    const edge = MAP_HALF + t / 2;
    const WALL_H = 3;
    const WALL_DEEP = 0.8; // м под землю
    const walls = [
      { x: 0, z: -edge, w: len, d: t },
      { x: 0, z: edge, w: len, d: t },
      { x: -edge, z: 0, w: t, d: len },
      { x: edge, z: 0, w: t, d: len },
    ];
    for (const { x, z, w, d } of walls) {
      const alongX = w > d;
      const segs = Math.round((alongX ? w : d) / 2);
      const { mats } = this._facadeMaterials(w, d, WALL_H, false, 0xbdb9ad);
      const geo = new THREE.BoxGeometry(w, 1, d, alongX ? segs : 1, 1, alongX ? 1 : segs);
      const p = geo.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const gh = getGroundHeight(x + p.getX(i), z + p.getZ(i));
        p.setY(i, p.getY(i) > 0 ? gh + WALL_H : gh - WALL_DEEP);
      }
      geo.computeVertexNormals();
      geo.computeBoundingSphere();
      const mesh = new THREE.Mesh(geo, mats);
      mesh.position.set(x, 0, z);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.scene.add(mesh);

      this.obstacles.push({
        kind: 'box', x, z, hw: w / 2, hd: d / 2, cos: 1, sin: 0, y0: -1e5, h: 1e5, wallHeight: WALL_H + 0.35,
        surface: 'concrete',
      });
    }
  }

  _buildRocks() {
    const rockMats = [0x8b867a, 0x7a766c, 0x948e80].map(
      (c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.95, flatShading: true })
    );
    const rnd = mulberry32(21);
    ROCKS.forEach((rock, i) => {
      // Поворот берём из генератора ДО пропуска: пропущенный камень тоже «тратит» своё число, поэтому у остальных
      // камней форма (seed от i) и поворот остаются ровно такими же, как были.
      const spin = rnd() * Math.PI * 2;
      if (inExclusionZone(rock)) return;
      // Неровный камень: икосаэдр с детерминированным смещением вершин.
      // Совпадающие вершины должны сместиться одинаково — поэтому шум считаем от округлённых координат.
      const geo = new THREE.IcosahedronGeometry(1, 1);
      const pos = geo.attributes.position;
      const seed = i * 13.37;
      for (let k = 0; k < pos.count; k++) {
        const x = pos.getX(k);
        const y = pos.getY(k);
        const z = pos.getZ(k);
        const n = Math.sin(Math.round(x * 500) * 12.9898 + Math.round(y * 500) * 78.233 + Math.round(z * 500) * 37.719 + seed) * 43758.5453;
        const f = 0.8 + 0.4 * (n - Math.floor(n));
        pos.setXYZ(k, x * f, y * f, z * f);
      }
      geo.computeVertexNormals();

      const heightScale = 0.8;
      // Посадка на рельеф: камень «стоит» на самой низкой точке земли под ним (8 точек по окружности + центр),
      // поэтому на склоне нижняя сторона касается земли, а верхняя врезана в склон — камень не висит в воздухе.
      let base = getGroundHeight(rock.x, rock.z);
      for (let a = 0; a < 8; a++) {
        const ang = (a * Math.PI) / 4;
        base = Math.min(base, getGroundHeight(rock.x + Math.cos(ang) * rock.r * 0.8, rock.z + Math.sin(ang) * rock.r * 0.8));
      }
      const m = new THREE.Mesh(geo, rockMats[i % rockMats.length]);
      m.scale.set(rock.r, rock.r * heightScale, rock.r);
      m.position.set(rock.x, base + rock.r * heightScale * 0.35, rock.z);
      m.rotation.y = spin;
      m.castShadow = true;
      m.receiveShadow = true;
      this.scene.add(m);

      this.obstacles.push({
        kind: 'circle', x: rock.x, z: rock.z, r: rock.r * 0.88, y0: base - 0.5, h: base + rock.r * heightScale * 1.1,
        surface: 'rock',
      });
    });
  }

  /** Тысячи маленьких «кустиков травы» — без них на плоской карте не видно скорости. */
  _buildTufts() {
    const count = 3200;
    const geo = new THREE.ConeGeometry(0.13, 0.32, 5);
    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, flatShading: true });
    const inst = new THREE.InstancedMesh(geo, mat, count);
    const rnd = mulberry32(33);
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    let n = 0;
    let guard = 0;
    while (n < count && guard++ < count * 4) {
      const x = (rnd() * 2 - 1) * (MAP_HALF - 2);
      const z = (rnd() * 2 - 1) * (MAP_HALF - 2);
      const gy = getGroundHeight(x, z);
      if (this.isObstacleAt(x, gy + 0.3, z, 1.2)) continue; // только препятствия: «земля» тут не причина пропускать
      const s = 0.6 + rnd() * 0.9;
      const sy = s * (0.8 + rnd() * 0.6);
      dummy.position.set(x, gy + 0.16 * sy, z);
      dummy.rotation.set(0, rnd() * Math.PI, 0);
      dummy.scale.set(s, sy, s);
      dummy.updateMatrix();
      inst.setMatrixAt(n, dummy.matrix);
      color.setHSL(0.17 + rnd() * 0.12, 0.35 + rnd() * 0.2, 0.2 + rnd() * 0.14);
      inst.setColorAt(n, color);
      n++;
    }
    inst.count = n;
    inst.receiveShadow = true;
    this.scene.add(inst);
  }
}
