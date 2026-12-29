// world.js — плоская карта: земля, небо, свет, препятствия (здания и камни) и их коллизии.
//
// Разделение для будущего переноса в Godot:
//   • ДАННЫЕ карты (BUILDINGS, ROCKS) — простые массивы чисел → станут сценой с StaticBody3D.
//   • ЛОГИКА коллизий (collideCircle, isPointBlocked, raycastBlocked) — только числа, без Three.js.
//     В Godot её заменит физический движок, а tank.js будет вызывать move_and_slide().
//   • ВИЗУАЛ (методы _build*) — только Three.js, в Godot это просто MeshInstance3D.
//
// Координаты: плоскость XZ, высота Y, земля на y = 0. Размер карты: 200 × 200 м.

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

const FOG_COLOR = 0xc9d9e4;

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

  /** Находится ли точка в 3D внутри препятствия (с запасом margin). Нужно камере. */
  isPointBlocked(x, y, z, margin = 0) {
    for (const o of this.obstacles) {
      if (y > o.h + margin) continue;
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
    for (let t = step; t <= maxDist; t += step) {
      if (this.isPointBlocked(ox + dx * t, oy + dy * t, oz + dz * t, margin)) return Math.max(0, t - step);
    }
    return maxDist;
  }

  /**
   * Точный луч: начало (ox, oy, oz), ЕДИНИЧНОЕ направление (dx, dy, dz), длина maxDist.
   * Ищет ближайшее пересечение с землёй (y = 0), зданиями (повёрнутые прямоугольники высотой h)
   * и камнями (вертикальные цилиндры). Возвращает {t, x, y, z, nx, ny, nz, surface} или null.
   * surface: 'ground' | 'concrete' | 'rock'; нормаль направлена НАРУЖУ поверхности.
   * Если начало луча уже внутри препятствия — попадание в t = 0.
   * ignore — необязательный владелец препятствий, которого луч пропускает (у препятствий мира владельца нет;
   * когда в мире появятся танки-цели, у их коллайдеров будет owner, и стрелок передаст сюда себя).
   * Чистые числа без Three.js: используется снарядами и расчётом точки падения для прицела.
   * В Godot это заменит PhysicsRayQueryParameters3D / RayCast3D.
   */
  raycast(ox, oy, oz, dx, dy, dz, maxDist, ignore = null) {
    if (oy <= 0) return { t: 0, x: ox, y: 0, z: oz, nx: 0, ny: 1, nz: 0, surface: 'ground' };

    let bestT = maxDist;
    let nx = 0, ny = 0, nz = 0;
    let surface = null;

    // Земля
    if (dy < -1e-9) {
      const t = -oy / dy;
      if (t <= bestT) { bestT = t; ny = 1; surface = 'ground'; }
    }

    for (const o of this.obstacles) {
      if (ignore && o.owner === ignore) continue; // свои препятствия (например, танк стрелка) в луч не попадают
      if (o.kind === 'circle') {
        const px = ox - o.x;
        const pz = oz - o.z;
        const r2 = o.r * o.r;
        const c = px * px + pz * pz - r2;
        if (c < 0 && oy <= o.h) return { t: 0, x: ox, y: oy, z: oz, nx: -dx, ny: -dy, nz: -dz, surface: o.surface };
        // боковая поверхность цилиндра
        const a = dx * dx + dz * dz;
        if (a > 1e-12) {
          const b = px * dx + pz * dz;
          const disc = b * b - a * c;
          if (disc >= 0) {
            const t = (-b - Math.sqrt(disc)) / a;
            if (t >= 0 && t < bestT) {
              const y = oy + dy * t;
              if (y >= 0 && y <= o.h) {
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
        _LO[0] = -o.hw; _LO[1] = 0; _LO[2] = -o.hd;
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
    this.sun.target.position.set(focusX, 0, focusZ);
    this.sun.position.set(focusX + 55, 95, focusZ + 35);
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
    const tex = makeGroundTexture();
    tex.repeat.set(75, 75); // тайл = 16 м
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(1200, 1200).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ map: tex, roughness: 1, metalness: 0 })
    );
    ground.receiveShadow = true;
    this.scene.add(ground);

    // Две грунтовые дороги — ориентиры на местности.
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
      const m = new THREE.Mesh(new THREE.PlaneGeometry(width, length).rotateX(-Math.PI / 2), roadMat);
      m.position.set(x, 0.02, z);
      m.rotation.y = yaw;
      m.receiveShadow = true;
      this.scene.add(m);
    };
    road(10, 200, 0, 0, 0); // север–юг, на ней стартует танк
    road(9, 200, 0, -48, Math.PI / 2); // запад–восток
  }

  _addBox({ x, z, w, d, h, yaw }, { windows, tint = 0xffffff }) {
    // Материалы граней BoxGeometry: [+x, −x, +y, −y, +z, −z]
    const sideMat = (len) => {
      const t = this._facadeTex[windows ? 'windows' : 'plain'].clone();
      t.needsUpdate = true;
      t.repeat.set(Math.max(1, Math.round(len / 4)), Math.max(1, Math.round(h / 3.5)));
      return new THREE.MeshStandardMaterial({ map: t, color: tint, roughness: 0.95 });
    };
    const matX = sideMat(d);
    const matZ = sideMat(w);
    const roofMat = new THREE.MeshStandardMaterial({ color: 0x5a5853, roughness: 1 });

    const group = new THREE.Group();
    group.position.set(x, 0, z);
    group.rotation.y = yaw;

    const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), [matX, matX, roofMat, roofMat, matZ, matZ]);
    body.position.y = h / 2;
    group.add(body);

    if (h >= 4) {
      const slab = new THREE.Mesh(new THREE.BoxGeometry(w + 0.5, 0.35, d + 0.5), roofMat);
      slab.position.y = h + 0.17;
      group.add(slab);
      const vent = new THREE.Mesh(new THREE.BoxGeometry(w * 0.22, 1.3, d * 0.22), roofMat);
      vent.position.set(w * 0.2, h + 0.35 + 0.65, -d * 0.15);
      group.add(vent);
    }

    group.traverse((o) => {
      if (o.isMesh) {
        o.castShadow = true;
        o.receiveShadow = true;
      }
    });
    this.scene.add(group);

    // данные коллизии (локальные оси: ось X = (cos, −sin), ось Z = (sin, cos), как у rotation.y)
    this.obstacles.push({
      kind: 'box', x, z, hw: w / 2, hd: d / 2, cos: Math.cos(yaw), sin: Math.sin(yaw), h: h + 0.35,
      surface: 'concrete',
    });
  }

  _buildBuildings() {
    const tints = [0xffffff, 0xe9dcc6, 0xd5dde2, 0xeadfd0];
    BUILDINGS.forEach((b, i) => {
      this._addBox(b, { windows: b.h >= 4, tint: tints[i % tints.length] });
    });
  }

  _buildBoundary() {
    const len = MAP_HALF * 2 + 4;
    const t = 2;
    const edge = MAP_HALF + t / 2;
    const walls = [
      { x: 0, z: -edge, w: len, d: t },
      { x: 0, z: edge, w: len, d: t },
      { x: -edge, z: 0, w: t, d: len },
      { x: edge, z: 0, w: t, d: len },
    ];
    for (const wall of walls) this._addBox({ ...wall, h: 3, yaw: 0 }, { windows: false, tint: 0xbdb9ad });
  }

  _buildRocks() {
    const rockMats = [0x8b867a, 0x7a766c, 0x948e80].map(
      (c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.95, flatShading: true })
    );
    const rnd = mulberry32(21);
    ROCKS.forEach((rock, i) => {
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
      const m = new THREE.Mesh(geo, rockMats[i % rockMats.length]);
      m.scale.set(rock.r, rock.r * heightScale, rock.r);
      m.position.set(rock.x, rock.r * heightScale * 0.35, rock.z);
      m.rotation.y = rnd() * Math.PI * 2;
      m.castShadow = true;
      m.receiveShadow = true;
      this.scene.add(m);

      this.obstacles.push({
        kind: 'circle', x: rock.x, z: rock.z, r: rock.r * 0.88, h: rock.r * heightScale * 1.1, surface: 'rock',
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
      if (this.isPointBlocked(x, 0.3, z, 1.2)) continue;
      const s = 0.6 + rnd() * 0.9;
      const sy = s * (0.8 + rnd() * 0.6);
      dummy.position.set(x, 0.16 * sy, z);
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
