// effects.js — ВИЗУАЛЬНЫЕ эффекты стрельбы: вспышка у дула, дым, взрыв при попадании, следы-подпалины.
// Только отрисовка (Three.js): на физику, снаряды и езду не влияет, поэтому в Godot весь файл
// заменяется на GPUParticles3D / OmniLight3D / Decal без изменения остальной логики.
//
// Частицы — два пула на THREE.Points с общим шейдером (один draw call на пул):
//   smoke — обычное смешивание: дым, пыль, обломки;
//   fire  — аддитивное смешивание: пламя, искры, трассер.
// Цвета в шейдер передаются сразу в sRGB (как в небе из world.js) — без конвертации.

import * as THREE from 'three';
import { mulberry32 } from './mathUtils.js';

/** Настройки визуала эффектов (геймплейные параметры оружия лежат в tankConfig.js → weapon). */
export const EFFECTS_CONFIG = {
  smokeCapacity: 1500,   // максимум одновременных частиц дыма/пыли/обломков
  fireCapacity: 1500,    // максимум одновременных частиц огня/искр/трассера
  maxDecals: 48,         // сколько следов от взрывов держим на карте (старые перезаписываются)
  muzzleLightPeak: 120,  // яркость вспышки света у дула
  blastLightPeak: 320,   // яркость вспышки света при взрыве
};

const rand = (a, b) => a + (b - a) * Math.random();
const Z_AXIS = new THREE.Vector3(0, 0, 1);

// ───────────────────────────── система частиц ─────────────────────────────

const VERTEX = /* glsl */ `
  attribute float aSize;
  attribute float aAlpha;
  attribute vec3 aColor;
  attribute float aMinPx;
  uniform float uScale;
  varying float vAlpha;
  varying vec3 vColor;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    float px = aSize * uScale / max(-mv.z, 0.1);
    gl_PointSize = aSize > 0.0 ? clamp(max(px, aMinPx), 0.0, 700.0) : 0.0;
    vAlpha = aAlpha;
    vColor = aColor;
    gl_Position = projectionMatrix * mv;
  }`;

const FRAGMENT = /* glsl */ `
  varying float vAlpha;
  varying vec3 vColor;
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    float a = smoothstep(1.0, 0.1, d);
    gl_FragColor = vec4(vColor, vAlpha * a);
  }`;

const DEFAULTS = {
  life: 1, size0: 1, size1: 1, alpha: 1, fadePow: 1,
  c0: [1, 1, 1], c1: null, drag: 0, grav: 0, minPx: 0,
};

const DECAL_SEGS = 8; // ячеек в стороне сетки следа от взрыва (след 2.4–3.6 м → ячейка ≈ 0.4 м)

class ParticleSystem {
  constructor(scene, capacity, additive, renderOrder) {
    const n = capacity;
    this.n = n;
    this.next = 0;
    this.alive = 0;
    this.groundFn = null; // (x, z) → высота земли; задаётся через Effects.setGround

    // атрибуты для GPU
    this.pos = new Float32Array(n * 3);
    this.sizeA = new Float32Array(n);
    this.alphaA = new Float32Array(n);
    this.colorA = new Float32Array(n * 3);
    this.minPxA = new Float32Array(n);
    // состояние симуляции (CPU)
    this.vel = new Float32Array(n * 3);
    this.age = new Float32Array(n).fill(1);
    this.life = new Float32Array(n); // life = 0 → частица мертва
    this.s0 = new Float32Array(n);
    this.s1 = new Float32Array(n);
    this.a0 = new Float32Array(n);
    this.fadePow = new Float32Array(n);
    this.drag = new Float32Array(n);
    this.grav = new Float32Array(n);
    this.c0 = new Float32Array(n * 3);
    this.c1 = new Float32Array(n * 3);

    const geo = new THREE.BufferGeometry();
    const attr = (arr, size, name) => {
      const a = new THREE.BufferAttribute(arr, size);
      a.setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute(name, a);
      return a;
    };
    this.attrs = [
      attr(this.pos, 3, 'position'),
      attr(this.sizeA, 1, 'aSize'),
      attr(this.alphaA, 1, 'aAlpha'),
      attr(this.colorA, 3, 'aColor'),
      attr(this.minPxA, 1, 'aMinPx'),
    ];

    this.material = new THREE.ShaderMaterial({
      uniforms: { uScale: { value: 800 } },
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      transparent: true,
      depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    this.points = new THREE.Points(geo, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = renderOrder;
    scene.add(this.points);
  }

  emit(x, y, z, vx, vy, vz, opts) {
    const o = { ...DEFAULTS, ...opts };
    const i = this.next;
    this.next = (i + 1) % this.n;
    const i3 = i * 3;
    const c1 = o.c1 || o.c0;
    this.pos[i3] = x; this.pos[i3 + 1] = y; this.pos[i3 + 2] = z;
    this.vel[i3] = vx; this.vel[i3 + 1] = vy; this.vel[i3 + 2] = vz;
    this.age[i] = 0;
    this.life[i] = o.life;
    this.s0[i] = o.size0; this.s1[i] = o.size1;
    this.a0[i] = o.alpha;
    this.fadePow[i] = o.fadePow;
    this.drag[i] = o.drag;
    this.grav[i] = o.grav;
    this.minPxA[i] = o.minPx;
    this.c0[i3] = o.c0[0]; this.c0[i3 + 1] = o.c0[1]; this.c0[i3 + 2] = o.c0[2];
    this.c1[i3] = c1[0]; this.c1[i3 + 1] = c1[1]; this.c1[i3 + 2] = c1[2];
    this.sizeA[i] = o.size0;
    this.alphaA[i] = 0;
    this.colorA[i3] = o.c0[0]; this.colorA[i3 + 1] = o.c0[1]; this.colorA[i3 + 2] = o.c0[2];
    this.alive = Math.max(this.alive, 1);
  }

  update(dt) {
    if (this.alive === 0) return;
    let alive = 0;
    for (let i = 0; i < this.n; i++) {
      const life = this.life[i];
      if (this.age[i] >= life) continue; // мертва
      const age = this.age[i] + dt;
      this.age[i] = age;
      if (age >= life) {
        this.sizeA[i] = 0;
        this.alphaA[i] = 0;
        this.life[i] = 0;
        continue;
      }
      alive++;
      const t = age / life;
      const i3 = i * 3;
      const k = Math.exp(-this.drag[i] * dt);
      const vx = this.vel[i3] * k;
      const vy = this.vel[i3 + 1] * k - this.grav[i] * dt;
      const vz = this.vel[i3 + 2] * k;
      this.vel[i3] = vx; this.vel[i3 + 1] = vy; this.vel[i3 + 2] = vz;
      this.pos[i3] += vx * dt; this.pos[i3 + 1] += vy * dt; this.pos[i3 + 2] += vz * dt;
      // Падающие частицы (комья земли, искры: grav > 0) не уходят под рельеф: ложатся на землю и чуть подскакивают.
      // Дым и огонь (grav ≤ 0) не проверяем — они поднимаются вверх и живут недолго, это экономит вызовы.
      if (this.groundFn && this.grav[i] > 0) {
        const gy = this.groundFn(this.pos[i3], this.pos[i3 + 2]) + 0.05;
        if (this.pos[i3 + 1] < gy) {
          this.pos[i3 + 1] = gy;
          if (vy < 0) this.vel[i3 + 1] = -vy * 0.25;
          this.vel[i3] *= 0.6;
          this.vel[i3 + 2] *= 0.6;
        }
      }

      this.sizeA[i] = this.s0[i] + (this.s1[i] - this.s0[i]) * t;
      this.alphaA[i] = this.a0[i] * Math.pow(1 - t, this.fadePow[i]) * Math.min(1, t / 0.06);
      for (let c = 0; c < 3; c++) {
        this.colorA[i3 + c] = this.c0[i3 + c] + (this.c1[i3 + c] - this.c0[i3 + c]) * t;
      }
    }
    this.alive = alive;
    for (const a of this.attrs) a.needsUpdate = true;
  }
}

// ───────────────────────────── текстура следа от взрыва ─────────────────────────────

function makeScorchTexture() {
  const s = 256;
  const c = document.createElement('canvas');
  c.width = c.height = s;
  const ctx = c.getContext('2d');
  const rnd = mulberry32(77);
  const g = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  g.addColorStop(0, 'rgba(10,8,5,0.95)');
  g.addColorStop(0.4, 'rgba(16,12,8,0.82)');
  g.addColorStop(0.72, 'rgba(28,21,13,0.34)');
  g.addColorStop(1, 'rgba(28,21,13,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, s, s);
  // неровные края и лучи копоти от центра
  for (let i = 0; i < 70; i++) {
    const a = rnd() * Math.PI * 2;
    const r = s * (0.18 + rnd() * 0.3);
    ctx.fillStyle = `rgba(14,10,6,${0.12 + rnd() * 0.3})`;
    ctx.beginPath();
    ctx.arc(s / 2 + Math.cos(a) * r, s / 2 + Math.sin(a) * r, 4 + rnd() * 14, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.lineCap = 'round';
  for (let i = 0; i < 26; i++) {
    const a = rnd() * Math.PI * 2;
    const r0 = s * 0.12;
    const r1 = s * (0.3 + rnd() * 0.18);
    ctx.strokeStyle = `rgba(12,9,6,${0.15 + rnd() * 0.25})`;
    ctx.lineWidth = 2 + rnd() * 5;
    ctx.beginPath();
    ctx.moveTo(s / 2 + Math.cos(a) * r0, s / 2 + Math.sin(a) * r0);
    ctx.lineTo(s / 2 + Math.cos(a) * r1, s / 2 + Math.sin(a) * r1);
    ctx.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// Цвета обломков и пыли по материалу поверхности (sRGB)
const DEBRIS_COLOR = { ground: [0.34, 0.26, 0.17], concrete: [0.62, 0.6, 0.56], rock: [0.56, 0.54, 0.5] };
const DUST_COLOR = { ground: [0.52, 0.45, 0.34], concrete: [0.66, 0.64, 0.6], rock: [0.6, 0.58, 0.55] };

// ───────────────────────────── эффекты ─────────────────────────────

export class Effects {
  /** @param {THREE.Scene} scene */
  constructor(scene) {
    const cfg = EFFECTS_CONFIG;
    this.scene = scene;
    this.smoke = new ParticleSystem(scene, cfg.smokeCapacity, false, 10);
    this.fire = new ParticleSystem(scene, cfg.fireCapacity, true, 11);

    // Лампы создаём сразу (с нулевой яркостью), чтобы число источников света не менялось в игре.
    this.muzzleLight = new THREE.PointLight(0xffa24d, 0, 70, 2);
    this.blastLight = new THREE.PointLight(0xff8c3c, 0, 90, 2);
    scene.add(this.muzzleLight, this.blastLight);
    this._muzzleAge = 1; this._muzzleDur = 0.12;
    this._blastAge = 1; this._blastDur = 0.22; this._blastPeak = 0;

    // следы-подпалины
    this.decalTex = makeScorchTexture();
    // Эталонная сетка 1 × 1 (DECAL_SEGS × DECAL_SEGS ячеек): у каждого следа своя копия, потому что на земле
    // вершины следа ставятся на рельеф (getGroundHeight), а на стенах след остаётся плоским.
    this.decalGeo = new THREE.PlaneGeometry(1, 1, DECAL_SEGS, DECAL_SEGS);
    this.groundFn = null;
    this.decalMat = new THREE.MeshBasicMaterial({
      map: this.decalTex,
      transparent: true,
      side: THREE.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    });
    this.decals = [];
    this.decalCursor = 0;

    // кольца ударной волны
    this.ringGeo = new THREE.RingGeometry(0.86, 1, 48);
    this.rings = [];

    this._size = new THREE.Vector2();
    this._n = new THREE.Vector3();
    this._v = new THREE.Vector3();
    this._q = new THREE.Quaternion();
    this._q2 = new THREE.Quaternion();
  }

  // ───────────── выстрел ─────────────

  /** Вспышка, пламя и дым у дула. pos — точка дула, dir — единичное направление ствола. */
  muzzleFlash(pos, dir, weapon) {
    const k = weapon.muzzleFlashSize ?? 1;
    const v = this._v;

    // яркая вспышка
    this.fire.emit(pos.x + dir.x * 0.6, pos.y + dir.y * 0.6, pos.z + dir.z * 0.6, 0, 0, 0, {
      life: 0.1, size0: 3.0 * k, size1: 4.6 * k, fadePow: 1.3,
      c0: [1, 0.95, 0.72], c1: [1, 0.62, 0.22], minPx: 8,
    });
    // язык пламени вперёд
    for (let i = 0; i < 10; i++) {
      v.set(dir.x + rand(-0.16, 0.16), dir.y + rand(-0.16, 0.16), dir.z + rand(-0.16, 0.16)).normalize();
      const sp = rand(30, 85);
      const o = rand(0, 0.7);
      this.fire.emit(pos.x + dir.x * o, pos.y + dir.y * o, pos.z + dir.z * o, v.x * sp, v.y * sp, v.z * sp, {
        life: rand(0.07, 0.15), size0: rand(0.7, 1.15) * k, size1: 0.3 * k, drag: 6, fadePow: 1,
        c0: [1, 0.86, 0.45], c1: [1, 0.4, 0.1], minPx: 3,
      });
    }
    // искры
    for (let i = 0; i < 8; i++) {
      v.set(dir.x + rand(-0.5, 0.5), dir.y + rand(-0.4, 0.5), dir.z + rand(-0.5, 0.5)).normalize();
      const sp = rand(10, 30);
      this.fire.emit(pos.x, pos.y, pos.z, v.x * sp, v.y * sp, v.z * sp, {
        life: rand(0.25, 0.55), size0: 0.14, size1: 0.04, grav: 9, drag: 0.5,
        c0: [1, 0.85, 0.5], c1: [1, 0.4, 0.1], minPx: 2,
      });
    }
    // дым
    for (let i = 0; i < 12; i++) {
      const o = rand(0.2, 1.9);
      const sp = rand(4, 13);
      this.smoke.emit(
        pos.x + dir.x * o, pos.y + dir.y * o, pos.z + dir.z * o,
        dir.x * sp + rand(-1.2, 1.2), dir.y * sp + rand(0.3, 1.5), dir.z * sp + rand(-1.2, 1.2),
        {
          life: rand(1.6, 2.9), size0: rand(0.9, 1.4) * k, size1: rand(3.2, 5.2) * k,
          alpha: rand(0.3, 0.48), fadePow: 1.4, drag: 2.0, grav: -0.5,
          c0: [0.84, 0.82, 0.78], c1: [0.56, 0.56, 0.56],
        }
      );
    }
    this.muzzleLight.position.set(pos.x + dir.x * 1.5, pos.y + dir.y * 1.5 + 0.3, pos.z + dir.z * 1.5);
    this._muzzleAge = 0;
  }

  // ───────────── снаряд в полёте ─────────────

  /** Один «огонёк» следа за снарядом (вызывается на каждом шаге симуляции). */
  trail(x, y, z) {
    this.fire.emit(x, y, z, 0, 0, 0, {
      life: 0.3, size0: 0.45, size1: 0.1, fadePow: 1,
      c0: [1, 0.86, 0.42], c1: [1, 0.42, 0.1], minPx: 2,
    });
  }

  /** Яркая точка на самом снаряде — видна и издалека (минимум несколько пикселей на экране). */
  tracerGlow(x, y, z) {
    this.fire.emit(x, y, z, 0, 0, 0, {
      life: 0.04, size0: 1.8, size1: 1.4, fadePow: 0.5,
      c0: [1, 0.96, 0.75], minPx: 12,
    });
  }

  // ───────────── попадание ─────────────

  /** hit — результат world.raycast: {x, y, z, nx, ny, nz, surface}. */
  explosion(hit, weapon) {
    const k = weapon.explosionSize ?? 1;
    const n = this._n.set(hit.nx, hit.ny, hit.nz);
    const v = this._v;
    const surf = hit.surface;
    const ox = hit.x + n.x * 0.25;
    const oy = hit.y + n.y * 0.25;
    const oz = hit.z + n.z * 0.25;

    // вспышка
    this.fire.emit(ox + n.x * 0.5, oy + n.y * 0.5, oz + n.z * 0.5, 0, 0, 0, {
      life: 0.16, size0: 5 * k, size1: 10 * k, fadePow: 1.6,
      c0: [1, 0.96, 0.78], c1: [1, 0.6, 0.22], minPx: 10,
    });
    // огненный шар
    for (let i = 0; i < 16; i++) {
      this._hemi(n, v, 0.7);
      const sp = rand(3, 13);
      this.fire.emit(ox, oy, oz, v.x * sp, v.y * sp, v.z * sp, {
        life: rand(0.3, 0.65), size0: rand(1.0, 1.8) * k, size1: rand(2.6, 4.2) * k,
        fadePow: 1.3, drag: 3, grav: -1,
        c0: [1, 0.86, 0.42], c1: [0.85, 0.26, 0.06], minPx: 3,
      });
    }
    // искры
    for (let i = 0; i < 26; i++) {
      this._hemi(n, v, 0.4);
      const sp = rand(14, 36);
      this.fire.emit(ox, oy, oz, v.x * sp, v.y * sp, v.z * sp, {
        life: rand(0.4, 1.0), size0: 0.2 * Math.sqrt(k), size1: 0.05, grav: 14, drag: 0.3,
        c0: [1, 0.86, 0.5], c1: [1, 0.4, 0.1], minPx: 2,
      });
    }
    // обломки и комья земли
    const dc = DEBRIS_COLOR[surf] || DEBRIS_COLOR.ground;
    for (let i = 0; i < 20; i++) {
      this._hemi(n, v, 0.6);
      const sp = rand(7, 22);
      const sz = rand(0.4, 0.85) * Math.sqrt(k);
      const shade = rand(0.75, 1.15);
      this.smoke.emit(ox, oy, oz, v.x * sp, v.y * sp, v.z * sp, {
        life: rand(0.8, 1.7), size0: sz, size1: sz * 0.7, alpha: 1, fadePow: 0.35, grav: 16, drag: 0.2,
        c0: [dc[0] * shade, dc[1] * shade, dc[2] * shade],
      });
    }
    // пыль и дым столбом
    const uc = DUST_COLOR[surf] || DUST_COLOR.ground;
    for (let i = 0; i < 14; i++) {
      const up = rand(1.5, 4.5);
      this.smoke.emit(
        ox + rand(-0.6, 0.6), oy + rand(0, 0.5), oz + rand(-0.6, 0.6),
        n.x * up + rand(-3, 3), n.y * up + rand(0, 1.5), n.z * up + rand(-3, 3),
        {
          life: rand(2.0, 3.6), size0: rand(1.8, 3.0) * k, size1: rand(5.5, 9) * k,
          alpha: rand(0.45, 0.65), fadePow: 1.2, drag: 1.3, grav: -0.7,
          c0: uc, c1: [0.58, 0.58, 0.58],
        }
      );
    }
    // тёмный дым ядра взрыва — хорошо виден и на дороге, и на фоне неба
    for (let i = 0; i < 8; i++) {
      this._hemi(n, v, 0.9);
      const sp = rand(2, 7);
      this.smoke.emit(ox, oy, oz, v.x * sp, v.y * sp, v.z * sp, {
        life: rand(2.2, 3.8), size0: rand(1.4, 2.4) * k, size1: rand(4.2, 7.5) * k,
        alpha: rand(0.55, 0.75), fadePow: 1.1, drag: 1.6, grav: -1.2,
        c0: [0.16, 0.15, 0.14], c1: [0.42, 0.42, 0.42],
      });
    }

    // вспышка света
    this.blastLight.position.set(ox + n.x * 2, oy + n.y * 2, oz + n.z * 2);
    this._blastPeak = EFFECTS_CONFIG.blastLightPeak * k;
    this._blastAge = 0;

    // кольцо ударной волны — только на ровных поверхностях
    if (hit.ny > 0.9) this._addRing(hit, k);
    // след на земле и на стенах зданий (на неровных камнях след не рисуем)
    if (surf !== 'rock') this._addDecal(hit, k);
  }

  // ───────────── служебное ─────────────

  /** Случайное направление в полусфере вокруг нормали n, смещённое к n на bias. */
  _hemi(n, out, bias) {
    out.set(rand(-1, 1), rand(-1, 1), rand(-1, 1));
    if (out.lengthSq() < 1e-4) out.set(0, 1, 0);
    out.normalize();
    if (out.dot(n) < 0) out.negate();
    return out.addScaledVector(n, bias).normalize();
  }

  /** Задать функцию высоты земли (x, z) → y: по ней ложатся следы и отскакивают комья земли. */
  setGround(fn) {
    this.groundFn = fn;
    this.smoke.groundFn = fn;
    this.fire.groundFn = fn;
  }

  _addDecal(hit, k) {
    let mesh;
    if (this.decals.length < EFFECTS_CONFIG.maxDecals) {
      mesh = new THREE.Mesh(this.decalGeo.clone(), this.decalMat);
      mesh.renderOrder = 2;
      this.scene.add(mesh);
      this.decals.push(mesh);
    } else {
      mesh = this.decals[this.decalCursor];
      this.decalCursor = (this.decalCursor + 1) % this.decals.length;
    }
    const size = rand(2.4, 3.6) * k;
    const pos = mesh.geometry.attributes.position;
    const base = this.decalGeo.attributes.position; // эталон: единичный квадрат в плоскости XY

    if (hit.surface === 'ground' && this.groundFn) {
      // След на земле: каждая вершина сетки стоит на реальной высоте рельефа (+ небольшой подъём против мерцания).
      // Геометрия задана сразу в мировых координатах, поэтому преобразования меша — единичные.
      // Отображение (u, v) → (x, z) = (u, −v) сохраняет направление обхода граней (лицом вверх).
      const a = rand(0, Math.PI * 2);
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      for (let i = 0; i < pos.count; i++) {
        const lx = base.getX(i) * size;
        const lz = -base.getY(i) * size;
        const wx = hit.x + lx * ca + lz * sa;
        const wz = hit.z - lx * sa + lz * ca;
        pos.setXYZ(i, wx, this.groundFn(wx, wz) + 0.05, wz);
      }
      mesh.position.set(0, 0, 0);
      mesh.quaternion.identity();
      mesh.scale.set(1, 1, 1);
    } else {
      // След на стене/крыше: плоский квадрат по нормали попадания (как раньше).
      for (let i = 0; i < pos.count; i++) pos.setXYZ(i, base.getX(i), base.getY(i), 0);
      mesh.scale.set(size, size, 1);
      mesh.position.set(hit.x + hit.nx * 0.03, hit.y + hit.ny * 0.03, hit.z + hit.nz * 0.03);
      this._q.setFromUnitVectors(Z_AXIS, this._n.set(hit.nx, hit.ny, hit.nz));
      this._q2.setFromAxisAngle(Z_AXIS, rand(0, Math.PI * 2));
      mesh.quaternion.copy(this._q).multiply(this._q2);
    }
    pos.needsUpdate = true;
    mesh.geometry.computeBoundingSphere(); // иначе отсечение по пирамиде видимости считало бы по старым вершинам
  }

  _addRing(hit, k) {
    const mat = new THREE.MeshBasicMaterial({
      color: 0xffe2b0, transparent: true, opacity: 0.55, depthWrite: false,
      blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false,
    });
    const mesh = new THREE.Mesh(this.ringGeo, mat);
    mesh.position.set(hit.x, hit.y + 0.08, hit.z);
    mesh.quaternion.setFromUnitVectors(Z_AXIS, this._n.set(hit.nx, hit.ny, hit.nz));
    mesh.scale.setScalar(0.5);
    this.scene.add(mesh);
    this.rings.push({ mesh, mat, age: 0, dur: 0.42, size: 7 * k });
  }

  /** Вызывается каждый кадр. camera нужна, чтобы размер частиц считался в пикселях правильно. */
  update(dt, camera, renderer) {
    renderer.getDrawingBufferSize(this._size);
    const uScale = this._size.y / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5)));
    this.smoke.material.uniforms.uScale.value = uScale;
    this.fire.material.uniforms.uScale.value = uScale;
    this.smoke.update(dt);
    this.fire.update(dt);

    this._muzzleAge += dt;
    const m = Math.max(0, 1 - this._muzzleAge / this._muzzleDur);
    this.muzzleLight.intensity = EFFECTS_CONFIG.muzzleLightPeak * m * m;
    this._blastAge += dt;
    const b = Math.max(0, 1 - this._blastAge / this._blastDur);
    this.blastLight.intensity = this._blastPeak * b * b;

    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i];
      r.age += dt;
      const t = r.age / r.dur;
      if (t >= 1) {
        this.scene.remove(r.mesh);
        r.mat.dispose();
        this.rings.splice(i, 1);
        continue;
      }
      const e = 1 - (1 - t) * (1 - t);
      r.mesh.scale.setScalar(0.5 + r.size * e);
      r.mat.opacity = 0.55 * Math.pow(1 - t, 1.5);
    }
  }
}
