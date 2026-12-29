// capturePoint.js — «Точка захвата»: 3D-объект (мачта с флагом и вешки по периметру квадрата зоны) и ядро логики захвата.
//
// Разделение для переноса в Godot 4:
//   • СОСТОЯНИЕ — обычные поля экземпляра (value, allyCount, enemyCount, contested; owner — производное).
//     В Godot это переменные скрипта на Node3D «CapturePoint».
//   • ЛОГИКА — update(dt, units): считает юнитов в зоне и двигает value. Знает только про units = [{position:{x,z}, team, alive}],
//     ни про танки, ни про Three.js. contains(x, z) — единственная проверка «внутри ли зона» (в Godot — Area3D).
//   • ВИЗУАЛ — один THREE.Group (this.group); строится в _build*(), обновляется в _applyVisual().
//
// МОДЕЛЬ СОСТОЯНИЯ — ОДНА ось: value ∈ [−1, +1]: −1 — точка полностью у врага, +1 — полностью у союзников, старт 0.
//   owner (производное): value ≥ +1 → 'ally', value ≤ −1 → 'enemy', иначе 'neutral'.
//   Скорость: delta = clamp(allyCount − enemyCount, −2, +2) · (1 / captureTime); value += delta · dt.
//   Отсюда сразу: 1v1 → delta = 0, заморозка; 2v1 → ход в пользу большинства со скоростью ×1; 2v0 → ×2.
//   contested = в зоне обе стороны и delta === 0 (для HUD).
//
// ЗОНА — квадрат 50 × 50 м с центром в точке: |x − cx| ≤ halfSize && |z − cz| ≤ halfSize. Границу обозначает ЦЕЛЬНЫЙ бордюр
//   по всему периметру (200 м): низкий (0.2 м) пояс шириной 1 м с жёлто-чёрной армейской штриховкой, центр пояса — на линии границы.
//   Бордюр — одна сетка, которая ЛЕЖИТ НА РЕЛЬЕФЕ: верх = getGroundHeight + curbHeight в каждой вершине (шаг 1 м), стенки уходят
//   под землю (на склоне нет щелей); в углах стыки по биссектрисе (без зазоров). Колец RingGeometry и столбиков нет.
//
// Флаг: высота = |value| (ход flagMinY…flagMaxY по стойке), цвет полотна — плавный lerp по value:
//   −1 → приглушённый красный, 0 → серо-оливковый, +1 → приглушённый зелёный. Движение сглаживается (shownValue).
//
// Координаты: XZ — плоскость, Y вверх. Все размеры — метры. Высота основания — СТРОГО world.getGroundHeight(cx, cz).

import * as THREE from 'three';
import { clamp, damp } from './mathUtils.js';

/** Все параметры режима и объекта — здесь, чтобы не искать «магические» числа по коду. */
export const CAPTURE_POINT_CONFIG = {
  x: 0,
  z: 0,

  // ── логика ──
  halfSize: 25, // м — полуразмер квадрата зоны (50 × 50 м)
  captureTime: 8, // с — полный ход 0 → ±1 при перевесе в 1 юнита
  maxAdvantage: 2, // перевес считается не больше чем на 2 юнита (clamp(ally − enemy, −2, +2))

  // ── отображение ──
  flagSharpness: 6, // 1/с — сглаживание движения и цвета флага (экспоненциальное; отставание ≈ 0.17 с)

  // мачта
  embed: 0.5, // м — на сколько основание заглублено в грунт (чтобы не висело на уклоне)
  baseSize: [1.6, 1.0, 1.6], // м — бетонный блок (ширина, высота, глубина)
  poleRadius: 0.12,
  poleTop: 13.9, // м над грунтом — верх стойки
  pulleyRadius: 0.34, // м — диск шкива; на 55 м это ~7 px, поэтому силуэт «мачта со шкивом» читается
  bracketLength: 0.65, // м — вынос кронштейна от стойки: между стойкой и диском виден просвет
  pulleyY: 13.93, // м над грунтом — центр шкива: низ диска (13.59) выше верхнего края флага (13.5); верх ≈ 14.27 м

  // флаг
  flagSize: [2.2, 1.4], // м
  flagMinY: 1.8, // м — локальная Y центра флага при |value| = 0
  flagMaxY: 12.8, // м — при |value| = 1 (верхний край флага = 13.5 м, ниже шкива)

  // бордюр по периметру зоны (цельный контур, лежит на рельефе)
  curbWidth: 1.0, // м — ширина пояса (его ось — на линии границы зоны: ±0.5 м)
  curbHeight: 0.2, // м — верх лежит на 20 см над грунтом
  curbSink: 0.15, // м — стенки уходят под грунт на столько (чтобы на склоне не было щели)
  curbStep: 1, // м — шаг сетки вдоль стороны (по нему верх повторяет рельеф); 2·halfSize/curbStep — целое число
  hatchPeriod: 1.25, // м — период штриховки вдоль бордюра (периметр 200 м = 160 периодов, поэтому на замыкании шва нет)

  colors: {
    concrete: 0x2a2c2b, // тёмный графит
    metal: 0x3a3d38, // тёмный металл
    flagEnemy: 0x8a4038, // приглушённый красный   (value = −1)
    flagNeutral: 0x6b6f5e, // серо-оливковый       (value = 0)
    flagAlly: 0x5a7a4a, // приглушённый зелёный    (value = +1)
    hatchYellow: 0xc9a227, // приглушённый армейский жёлтый (янтарь)
    hatchBlack: 0x15170f, // чёрный графит
  },
};

/**
 * Текстура армейской штриховки: диагональные полосы 45° (жёлтая / чёрная, ширина полосы по горизонтали — половина периода).
 * Квадрат 64 × 64 px бесшовно повторяется по обеим осям (полоса определяется остатком (x + y) mod 64 — период совпадает с размером).
 * Текстура покрывает hatchPeriod × hatchPeriod метров: UV считаются в метрах / hatchPeriod, поэтому штриховка не растягивается.
 */
function makeHatchTexture(yellow, black) {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null; // 2d-контекст недоступен (лимит канвасов в браузере) — вызывающий возьмёт однотонный материал
  ctx.fillStyle = `#${new THREE.Color(black).getHexString()}`;
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = `#${new THREE.Color(yellow).getHexString()}`;
  for (const k of [-size, 0, size]) { // полоса c ∈ [k, k + size/2): точки (x, y) с x + y = c
    ctx.beginPath();
    ctx.moveTo(k, 0);
    ctx.lineTo(k + size / 2, 0);
    ctx.lineTo(k + size / 2 - size, size);
    ctx.lineTo(k - size, size);
    ctx.closePath();
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

export class CapturePoint {
  /**
   * @param {THREE.Scene} scene
   * @param {import('./world.js').World} world — нужен только getGroundHeight(x, z)
   */
  constructor(scene, world) {
    const c = CAPTURE_POINT_CONFIG;
    this.scene = scene;
    this.world = world;
    this.config = c;

    // ── состояние ──
    this.value = 0; // −1 (враг) … +1 (союзники)
    this.allyCount = 0; // живых союзников в зоне (на последнем update)
    this.enemyCount = 0;
    this.delta = 0; // текущая скорость value, 1/с (со знаком)
    this.contested = false; // в зоне обе стороны, и перевеса нет
    this.halfSize = c.halfSize;

    // ── отображение (производное от value; логике не нужно) ──
    this.shownValue = 0; // сглаженный value: по нему двигается и красится флаг
    this.flagHeight = 0; // |shownValue|, 0..1

    this.x = c.x;
    this.z = c.z;
    // Высота основания — СТРОГО из рельефа в центре точки.
    this.baseY = world.getGroundHeight(this.x, this.z);

    // ── визуал: один Group; его начало — основание мачты на грунте ──
    this.group = new THREE.Group();
    this.group.name = 'CapturePoint';
    this.group.position.set(this.x, this.baseY, this.z);

    this._mats = {
      concrete: new THREE.MeshStandardMaterial({ color: c.colors.concrete, roughness: 0.9, metalness: 0 }),
      metal: new THREE.MeshStandardMaterial({ color: c.colors.metal, roughness: 0.5, metalness: 0.6 }),
      flag: new THREE.MeshStandardMaterial({ color: c.colors.flagNeutral, roughness: 0.95, metalness: 0, side: THREE.DoubleSide }),
      curb: new THREE.MeshStandardMaterial({
        map: makeHatchTexture(c.colors.hatchYellow, c.colors.hatchBlack) || null, roughness: 0.85, metalness: 0, side: THREE.DoubleSide,
      }),
    };
    this._colEnemy = new THREE.Color(c.colors.flagEnemy);
    this._colNeutral = new THREE.Color(c.colors.flagNeutral);
    this._colAlly = new THREE.Color(c.colors.flagAlly);

    this._buildMast();
    this._buildCurb();

    this.group.traverse((o) => {
      if (o.isMesh) {
        o.castShadow = true;
        o.receiveShadow = true;
      }
    });
    if (this.curb) this.curb.castShadow = false; // низкий бордюр тень не отбрасывает (а принимает: на нём видны тени танков и мачты)
    scene.add(this.group);

    this._applyVisual(); // флаг сразу внизу и серо-оливковый (value = 0)
  }

  // ───────────────────────────── состояние и логика ─────────────────────────────

  /** Владелец — производное от value: ≥ +1 → 'ally', ≤ −1 → 'enemy', иначе 'neutral'. */
  get owner() {
    if (this.value >= 1) return 'ally';
    if (this.value <= -1) return 'enemy';
    return 'neutral';
  }

  /** Внутри ли зоны (квадрат): |x − cx| ≤ halfSize && |z − cz| ≤ halfSize. */
  contains(x, z) {
    return Math.abs(x - this.x) <= this.halfSize && Math.abs(z - this.z) <= this.halfSize;
  }

  /** Задать value (зажимается в [−1, +1]). snap = true — флаг и цвет перескакивают сразу, без плавного хода. */
  setValue(v, snap = false) {
    this.value = Number.isFinite(v) ? clamp(v, -1, 1) : 0;
    if (snap) {
      this.shownValue = this.value;
      this._applyVisual();
    }
  }

  /**
   * Считает живых юнитов каждой стороны в зоне. Ничего не меняет, кроме allyCount / enemyCount.
   * @param {{position:{x:number,z:number}, team:string, alive:boolean}[]} units
   */
  countUnits(units) {
    let ally = 0;
    let enemy = 0;
    for (const u of units) {
      if (!u.alive || !this.contains(u.position.x, u.position.z)) continue;
      if (u.team === 'ally') ally++;
      else if (u.team === 'enemy') enemy++;
    }
    this.allyCount = ally;
    this.enemyCount = enemy;
  }

  /**
   * Раз в кадр. Логика: считает юнитов в зоне и двигает value; затем плавно подтягивает флаг.
   * @param {number} dt — секунды
   * @param {{position:{x:number,z:number}, team:'ally'|'enemy', alive:boolean}[]} [units]
   * @param {boolean} [frozen] — матч окончен: логика заморожена (value не меняется), но флаг доезжает до своего места
   */
  update(dt, units = [], frozen = false) {
    if (!(dt > 0)) return;
    const c = this.config;
    if (!frozen) {
      this.countUnits(units);
      const advantage = clamp(this.allyCount - this.enemyCount, -c.maxAdvantage, c.maxAdvantage);
      this.delta = advantage / c.captureTime;
      this.contested = this.allyCount > 0 && this.enemyCount > 0 && this.delta === 0;
      this.value = clamp(this.value + this.delta * dt, -1, 1);
    } else {
      this.delta = 0;
    }
    // отображение: экспоненциальное сглаживание к value (отставание ≈ 1 / flagSharpness)
    this.shownValue = damp(this.shownValue, this.value, c.flagSharpness, dt);
    if (Math.abs(this.value - this.shownValue) < 1e-4) this.shownValue = this.value;
    this._applyVisual();
  }

  /** Записывает shownValue в высоту и цвет флага: высота = |value|, цвет — lerp красный ↔ серо-оливковый ↔ зелёный. */
  _applyVisual() {
    const c = this.config;
    const sv = clamp(this.shownValue, -1, 1);
    this.flagHeight = Math.abs(sv);
    this.flagGroup.position.y = c.flagMinY + (c.flagMaxY - c.flagMinY) * this.flagHeight;
    this._mats.flag.color.copy(this._colNeutral).lerp(sv >= 0 ? this._colAlly : this._colEnemy, this.flagHeight);
  }

  // ───────────────────────────── визуал: мачта ─────────────────────────────

  _buildMast() {
    const c = this.config;
    const m = this._mats;
    const mast = new THREE.Group();
    mast.name = 'Mast';
    this.group.add(mast);

    // Бетонный блок: центр на уровне грунта, поэтому нижняя половина (embed = 0.5 м из 1 м) под землёй, а на уклоне
    // нижняя кромка всё равно ниже самой низкой точки земли под блоком — щели с подветренной стороны не будет.
    const [bw, bh, bd] = c.baseSize;
    const base = new THREE.Mesh(new THREE.BoxGeometry(bw, bh, bd), m.concrete);
    base.name = 'Base';
    base.position.y = bh / 2 - c.embed;
    mast.add(base);
    const baseTop = bh - c.embed; // верх блока над грунтом (0.5 м)

    // Стойка: от верха блока до poleTop
    const poleH = c.poleTop - baseTop;
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(c.poleRadius, c.poleRadius, poleH, 12), m.metal);
    pole.name = 'Pole';
    pole.position.y = baseTop + poleH / 2;
    mast.add(pole);

    // Ограничители хода флага: нижний сразу под нижним положением флага, верхний — над верхним
    const stopGeo = new THREE.BoxGeometry(0.24, 0.12, 0.24);
    const flagH = c.flagSize[1];
    const stopLow = new THREE.Mesh(stopGeo, m.metal);
    stopLow.name = 'StopLow';
    stopLow.position.y = c.flagMinY - flagH / 2 - 0.12;
    const stopHigh = new THREE.Mesh(stopGeo, m.metal);
    stopHigh.name = 'StopHigh';
    stopHigh.position.y = c.flagMaxY + flagH / 2 + 0.1;
    mast.add(stopLow, stopHigh);

    // Вершина: оголовок, кронштейн в сторону флага и шкив (диск, ось горизонтальная — вдоль Z)
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(c.poleRadius * 1.5, c.poleRadius * 1.5, 0.14, 12), m.metal);
    cap.name = 'PoleCap';
    cap.position.y = c.poleTop;
    const armLen = c.bracketLength;
    const arm = new THREE.Mesh(new THREE.BoxGeometry(armLen, 0.08, 0.08), m.metal);
    arm.name = 'PulleyBracket';
    arm.position.set(armLen / 2, c.pulleyY, 0);
    const pulley = new THREE.Mesh(new THREE.CylinderGeometry(c.pulleyRadius, c.pulleyRadius, 0.1, 20).rotateX(Math.PI / 2), m.metal);
    pulley.name = 'Pulley';
    pulley.position.set(armLen, c.pulleyY, 0);
    mast.add(cap, arm, pulley);

    // Флаг: левый край у стойки. Группа флага — то, что едет по Y; сам прямоугольник сдвинут так, чтобы начало
    // группы лежало на оси стойки в центре высоты полотна.
    this.flagGroup = new THREE.Group();
    this.flagGroup.name = 'FlagGroup';
    const [fw, fh] = c.flagSize;
    const flag = new THREE.Mesh(new THREE.PlaneGeometry(fw, fh), m.flag);
    flag.name = 'Flag';
    flag.position.x = c.poleRadius + 0.02 + fw / 2; // левый край — вплотную к стойке (зазор 2 см)
    this.flagGroup.add(flag);
    mast.add(this.flagGroup);
    this.flag = flag;
  }

  // ───────────────────────────── визуал: бордюр по периметру зоны ─────────────────────────────

  /**
   * Цельный бордюр по периметру квадрата: одна сетка на 4 стороны. Сечение пояса в каждой точке периметра — 4 вершины:
   * наружный и внутренний верх (грунт + curbHeight) и их основания под землёй (грунт − curbSink); отсюда три грани: верх и две
   * боковые. Кольца вершин — это центровая линия квадрата, масштабированная от центра к внешнему (h + w/2) и внутреннему (h − w/2)
   * полуразмеру: у квадрата так получаются и прямые стороны, и стыки по биссектрисе в углах (стык соседних сторон — одно и то же
   * сечение, зазоров нет). Вершины граней не общие — нормали острые. UV: u — длина вдоль периметра в периодах штриховки, v — поперёк
   * (метры / период), у боковых граней v продолжается за кромку, поэтому штриховка огибает бордюр.
   */
  _buildCurb() {
    const c = this.config;
    const h = c.halfSize;
    const w = c.curbWidth;
    const hOut = h + w / 2;
    const hIn = h - w / 2;
    const N = Math.round((2 * h) / c.curbStep); // секций на сторону
    const P = c.hatchPeriod;
    const faceH = c.curbHeight + c.curbSink; // высота боковой грани
    const ground = (ox, oz) => this.world.getGroundHeight(this.x + ox, this.z + oz) - this.baseY; // группа стоит на baseY
    const corners = [[-h, -h], [h, -h], [h, h], [-h, h]];
    const pos = [];
    const uv = [];
    const idx = [];
    const vert = (x, z, y, u, v) => { pos.push(x, y, z); uv.push(u, v); };

    for (let side = 0; side < 4; side++) {
      const [ax, az] = corners[side];
      const [bx, bz] = corners[(side + 1) % 4];
      const base = pos.length / 3;
      for (let i = 0; i <= N; i++) {
        const t = i / N;
        const cx = ax + (bx - ax) * t; // точка на центровой линии
        const cz = az + (bz - az) * t;
        const u = ((side * N + i) * c.curbStep) / P; // длина вдоль периметра, в периодах
        const ox = (cx * hOut) / h, oz = (cz * hOut) / h; // наружное кольцо
        const ix = (cx * hIn) / h, iz = (cz * hIn) / h; // внутреннее кольцо
        const go = ground(ox, oz), gi = ground(ix, iz);
        const vIn = w / P; // v внутренней кромки (наружная = 0)
        // 6 вершин сечения: [0] верх-снаружи, [1] верх-внутри, [2] боковая-снаружи-верх, [3] боковая-снаружи-низ, [4] боковая-внутри-верх, [5] боковая-внутри-низ
        vert(ox, oz, go + c.curbHeight, u, 0);
        vert(ix, iz, gi + c.curbHeight, u, vIn);
        vert(ox, oz, go + c.curbHeight, u, 0);
        vert(ox, oz, go - c.curbSink, u, -faceH / P);
        vert(ix, iz, gi + c.curbHeight, u, vIn);
        vert(ix, iz, gi - c.curbSink, u, vIn + faceH / P);
      }
      for (let i = 0; i < N; i++) {
        const k0 = base + i * 6;
        const k1 = k0 + 6;
        // верх: (верх-снаружи, верх-внутри) двух соседних сечений
        idx.push(k0, k0 + 1, k1, k0 + 1, k1 + 1, k1);
        // наружная и внутренняя боковые грани
        idx.push(k0 + 2, k0 + 3, k1 + 2, k0 + 3, k1 + 3, k1 + 2);
        idx.push(k0 + 4, k1 + 4, k0 + 5, k1 + 4, k1 + 5, k0 + 5);
      }
    }
    // Защита от «мусорного» рельефа: если хоть одна высота не число (getGroundHeight вызывается с NaN-координатами),
    // сетку не создаём — иначе в буфер попадут NaN-вершины, а Three на каждый кадр печатает предупреждение.
    for (let i = 0; i < pos.length; i++) {
      if (Number.isFinite(pos[i])) continue;
      console.warn('[CapturePoint] бордюр: getGroundHeight вернул не число — разметка зоны пропущена');
      this.curb = null;
      return;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    this.curb = new THREE.Mesh(geo, this._mats.curb);
    this.curb.name = 'ZoneCurb';
    this.group.add(this.curb);
  }
}
