// tankModel.js — ВИЗУАЛЬНАЯ часть танка, отделённая от логики (tank.js).
//
// ⚠ ВРЕМЕННАЯ ЗАГЛУШКА. Реальной GLB-модели в проекте НЕТ. Танк собран из простых форм, но ПАРАМЕТРИЧЕСКИ:
// все размеры считаются формулами от семи базовых констант ниже. Хотите танк другого размера — меняйте
// константы, а не координаты отдельных деталей.
//
// ── ИЕРАРХИЯ (scene graph) ──────────────────────────────────────────────────────────────────────────
//   rootTankGroup           положение (x, y — высота рельефа, z), курс и наклон по рельефу (tank.js, порядок 'YXZ'); низ гусениц в его Y = 0
//   ├── tracksAndWheelsGroup  ШАССИ: гусеницы, колёса, крылья и бортовые экраны. НЕ наклоняется: всегда стоит на земле
//   │   ├── TrackLeft / TrackRight   (сплошная лента, 5 опорных катков, ведущее и направляющее колёса, 3 ролика)
//   │   └── Fender / SideSkirt       (крылья и экраны жёстко связаны с гусеницами, поэтому при крене корпуса не врезаются в них)
//   └── hullGroup             корпус; качается на подвеске при разгоне/торможении вокруг точки на земле (Y = 0) — внутри шасси
//       └── turretGroup       вращение башни вокруг Y
//           ├── Sight         оптика наводчика (точка, в которую переезжает камера снайперского прицела)
//           └── gunGroup      подъём ствола вокруг X (цапфы)
//               ├── Barrel      ствол: откат назад по Z (мантлет остаётся на месте)
//               └── Muzzle      точка дула: из неё вылетает снаряд; от отката НЕ двигается
//
// Контракт с логикой (tank.js) — «риг»; любая модель, и заглушка, и GLB, обязана вернуть такой объект:
//   rig = {
//     root:   rootTankGroup   // сюда логика пишет position (x, y, z) по рельефу и rotation (тангаж, курс, крен; порядок 'YXZ')
//     body:   hullGroup       // сюда логика пишет наклон подвески: rotation.x / rotation.z
//     turret: turretGroup     // rotation.y — относительно корпуса
//     gun:    gunGroup        // rotation.x — подъём ствола
//     muzzle: Muzzle          // ось −Z узла = направление выстрела
//     sight?: Sight           // необязательно: оптика наводчика (дочерний узел башни); камера прицела едет в неё
//     updateTracks?(leftSpeed, rightSpeed, dt)   // анимация ленты и колёс
//     setRecoil?(meters)                         // откат ствола, 0 = на месте
//     isPlaceholder: boolean
//   }
//
// Соглашения: вперёд = −Z, вверх = +Y, вправо = +X (как в Godot). Единицы — метры.
// Соответствие Godot: rootTankGroup = CharacterBody3D, остальные группы = Node3D, Muzzle = Marker3D.
//
// Как подключить GLB потом — см. createRigFromGLB внизу файла: менять tank.js / camera.js / main.js
// (кроме одной строки создания рига) не придётся.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mulberry32 } from './mathUtils.js';

// ═════════════════════════════ 1. БАЗОВЫЕ РАЗМЕРЫ ═════════════════════════════
const HULL_W = 2.4; // ширина корпуса-«ванны» между гусеницами (борт — на x = ±HULL_W/2)
const HULL_L = 4.2; // длина корпуса
const HULL_H = 1.0; // высота корпуса от днища до верхней палубы (ванна + верхняя наклонная часть)
const TRACK_W = 0.6; // ширина гусеницы
const TRACK_H = 0.8; // высота обвода гусеницы вокруг большого колеса = 2·WHEEL_R + 2·толщина ленты
const TRACK_L = 4.4; // длина гусеницы (габарит по обводу)
const WHEEL_R = 0.35; // радиус ведущего и направляющего колёс

/** Цвет брони по умолчанию: матовый тёмно-оливковый. Конфиг танка (visual.hullColor) может его переопределить. */
export const ARMOR_COLOR = 0x424b35;

// ═════════════════════════════ 2. ПРОИЗВОДНЫЕ РАЗМЕРЫ (формулы) ═════════════════════════════

// ── гусеница и колёса ──
const PLATE_T = (TRACK_H - 2 * WHEEL_R) / 2; // толщина ленты = 0.05
const BELT_GAP = 0.003; // зазор между колесом и лентой — чтобы поверхности не сливались (z-fighting)
const GROUND_EPS = 0.006; // низ ленты на 6 мм над землёй
const ROAD_R = WHEEL_R * 0.7; // радиус опорного катка (меньше, чем у ведущего/направляющего)
const ROAD_COUNT = 5; // опорных катков на борт
const ROAD_PITCH = ROAD_R * 2 + 0.05; // шаг катков: между бандажами зазор 5 см
const END_RAISE = 0.16; // ведущее и направляющее колёса приподняты над линией катков (классический обвод)
const TRACK_X = HULL_W / 2 + TRACK_W / 2; // центр гусеницы по X; внутренний край = борт корпуса
const END_U = TRACK_L / 2 - WHEEL_R - PLATE_T; // вынос осей ведущего/направляющего колёс от центра (по оси танка)
const ROAD_Y = GROUND_EPS + PLATE_T + BELT_GAP + ROAD_R; // высота осей опорных катков
const END_Y = ROAD_Y + END_RAISE; // высота осей ведущего и направляющего колёс
const TOP_INNER_Y = END_Y + WHEEL_R + BELT_GAP; // внутренняя поверхность верхней ветки ленты
const TRACK_TOP = TOP_INNER_Y + PLATE_T; // самая верхняя точка гусеницы
const ROLLER_R = 0.115; // поддерживающие ролики верхней ветки
const ROLLER_U = [-0.81, 0, 0.81]; // их положение вдоль танка (u: «вперёд» положительно)
const ROLLER_Y = TOP_INNER_Y - ROLLER_R - BELT_GAP; // ролик подпирает верхнюю ветку снизу
const AXLE_R = 0.045; // радиус осей колёс (они уходят в борт корпуса)

// ── корпус ──
const BELLY = 0.42; // высота днища над землёй (клиренс)
const DECK = BELLY + HULL_H; // верхняя палуба
const TUB_TOP = BELLY + HULL_H / 2; // «ванна» — нижняя половина корпуса; выше — верхняя наклонная часть
const FENDER_GAP = 0.015; // зазор между верхом гусеницы и крылом: крыло лежит вплотную над гусеницей
const FENDER_T = 0.06; // толщина крыла
const FENDER_UNDERLAP = 0.06; // на сколько внутренний край крыла заходит под борт корпуса: корпус качается, а крыло стоит,
// и при крене до 3° борт сдвигается у крыла на ≈ 4 см — запас 6 см не даёт щели между ними
const FENDER_BOTTOM = TRACK_TOP + FENDER_GAP;
const FENDER_Y = FENDER_BOTTOM + FENDER_T / 2; // высота середины крыла
const RING_R = HULL_W * 0.35; // радиус опорного кольца башни
const RING_H = 0.05;
const RING_TOP = DECK + RING_H; // башня вращается ВЫШЕ всех деталей палубы

// ── башня и орудие ──
const TURRET_W = HULL_W * 0.65;
const TURRET_L = HULL_L * 0.5;
const TURRET_H = HULL_H * 0.6;
const TURRET_BEVEL = 0.1;
const BARREL_L = HULL_L * 0.7; // длина ствола

// ── детали силуэта ──
const GLACIS_RUN = 0.95; // вынос верхнего лобового листа: от переднего торца корпуса до начала палубы
const REAR_RUN = 0.4; // скос кормы палубы
const NOSE_SETBACK = 0.18; // на сколько верх нижнего лобового листа (НЛД) отодвинут назад относительно его низа
const SKIRT_T = 0.04; // толщина бортового экрана
const SKIRT_HALF_L = 1.62; // экран закрывает область опорных катков: от −1.62 до +1.62 м вдоль танка
const SKIRT_PANELS = 4; // число навесных секций экрана
const SKIRT_GAP = 0.04; // зазор между секциями
const SKIRT_OFFSET = 0.012; // экран и внешний край крыла вынесены за гусеницу на 12 мм: при крене корпуса (до 3°) верх гусеницы не прорезает экран
const SKIRT_BOTTOM = ROAD_Y + ROAD_R / 3; // нижняя кромка: закрывает верхнюю треть опорных катков
const SPARE_COUNT = 5; // запасных звеньев гусеницы на НЛД
const BUSTLE_START = 0.3; // где начинается кормовая ниша башни (м от оси башни назад)
const BUSTLE_L = TURRET_L * 0.5; // длина кормовой ниши
const BUSTLE_H = TURRET_H - 0.08; // верх ниши на 8 см ниже крыши башни: ниша читается отдельным объёмом
const BRAKE_L = 0.46; // длина дульного тормоза

/** Экспортируется для проверок и для будущей подгонки конфигов (trackGauge, круги столкновений). */
export const MODEL = {
  HULL_W, HULL_L, HULL_H, TRACK_W, TRACK_H, TRACK_L, WHEEL_R,
  PLATE_T, ROAD_R, ROAD_COUNT, ROAD_PITCH, TRACK_X, END_U, ROAD_Y, END_Y, TRACK_TOP, ROLLER_R, ROLLER_Y,
  BELLY, DECK, TUB_TOP, FENDER_GAP, FENDER_BOTTOM, FENDER_Y, FENDER_T, RING_TOP, TURRET_H, TRACK_GAUGE: 2 * TRACK_X,
};

/** @typedef {{root: THREE.Object3D, body: THREE.Object3D, turret: THREE.Object3D, gun: THREE.Object3D,
 *   muzzle: THREE.Object3D, updateTracks?: (l: number, r: number, dt: number) => void,
 *   setRecoil?: (m: number) => void, isPlaceholder: boolean}} TankRig */

// ═════════════════════════════ 3. ГЕОМЕТРИЧЕСКИЕ ПОМОЩНИКИ ═════════════════════════════

/** Боковой профиль (x — вперёд, y — вверх) выдавливается поперёк танка на width. Центрирован по X. */
function extrudeSideProfile(points, width) {
  const shape = new THREE.Shape(points.map(([x, y]) => new THREE.Vector2(x, y)));
  const geo = new THREE.ExtrudeGeometry(shape, { depth: width, bevelEnabled: false });
  geo.rotateY(Math.PI / 2); // профиль-x → −Z (вперёд), глубина → +X
  geo.translate(-width / 2, 0, 0);
  return geo;
}

/** Контур вида сверху (x — вправо, y — вперёд) выдавливается вверх со скошенными кромками. Низ — на y = 0. */
function extrudePlan(points, height, bevel) {
  const shape = new THREE.Shape(points.map(([x, f]) => new THREE.Vector2(x, f)));
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: height, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2,
  });
  geo.rotateX(-Math.PI / 2); // контур-вперёд → −Z, глубина → вверх
  geo.translate(0, bevel, 0);
  return geo;
}

/** Цилиндр вдоль оси Z: начинается в z = 0 и идёт «вперёд» (в −Z). rTop — радиус дальнего конца. */
function cylinderAlongForward(rTop, rBottom, length, segments = 14) {
  const geo = new THREE.CylinderGeometry(rTop, rBottom, length, segments);
  geo.translate(0, length / 2, 0);
  geo.rotateX(-Math.PI / 2);
  return geo;
}

/** Цилиндр с осью вдоль X (колёса). */
function cylinderAlongX(rTop, rBottom, width, segments = 20) {
  return new THREE.CylinderGeometry(rTop, rBottom, width, segments).rotateZ(Math.PI / 2);
}

function standardMat(color, extra = {}) {
  return new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0.1, ...extra });
}

function mesh(geo, mat, x = 0, y = 0, z = 0, name = '') {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  if (name) m.name = name;
  return m;
}

function box(w, h, d, mat, x, y, z, name = '') {
  return mesh(new THREE.BoxGeometry(w, h, d), mat, x, y, z, name);
}

// ═════════════════════════════ 4. КОНТУР ГУСЕНИЦЫ ═════════════════════════════

/**
 * Замкнутый контур ленты вокруг набора колёс — выпуклая оболочка окружностей.
 * circles — в порядке обхода ПРОТИВ часовой стрелки в плоскости (u — вперёд, v — вверх);
 * r — радиус средней линии ленты вокруг колеса. Между соседними окружностями проводится внешняя касательная,
 * на каждой окружности — дуга. Возвращает { length, pointAt(s) → {u, v, tu, tv} } (tu, tv — направление хода).
 */
function buildBeltPath(circles) {
  const n = circles.length;
  const TAU = Math.PI * 2;

  const tangents = circles.map((A, i) => {
    const B = circles[(i + 1) % n];
    const du = B.u - A.u;
    const dv = B.v - A.v;
    const L = Math.hypot(du, dv);
    const eu = du / L;
    const ev = dv / L; // единичное направление A→B
    const c = (A.r - B.r) / L;
    const s = Math.sqrt(1 - c * c);
    // Нормаль «наружу» (справа по ходу) = c·d̂ + s·right(d̂), right(d̂) = (d̂v, −d̂u)
    const nu = c * eu + s * ev;
    const nv = c * ev - s * eu;
    return { nu, nv, u0: A.u + A.r * nu, v0: A.v + A.r * nv, u1: B.u + B.r * nu, v1: B.v + B.r * nv };
  });

  const segs = [];
  let length = 0;
  for (let i = 0; i < n; i++) {
    const C = circles[i];
    const tin = tangents[(i + n - 1) % n];
    const tout = tangents[i];
    const a0 = Math.atan2(tin.nv, tin.nu);
    let da = Math.atan2(tout.nv, tout.nu) - a0;
    da = ((da % TAU) + TAU) % TAU;
    if (da > TAU - 1e-6) da = 0;
    segs.push({ arc: true, cu: C.u, cv: C.v, r: C.r, a0, da, len: C.r * da, start: length });
    length += C.r * da;
    const lu = tout.u1 - tout.u0;
    const lv = tout.v1 - tout.v0;
    const ll = Math.hypot(lu, lv);
    segs.push({ arc: false, u0: tout.u0, v0: tout.v0, tu: lu / ll, tv: lv / ll, len: ll, start: length });
    length += ll;
  }

  const out = { u: 0, v: 0, tu: 0, tv: 0 };
  function pointAt(s) {
    s = ((s % length) + length) % length;
    let seg = segs[segs.length - 1];
    for (let i = 0; i < segs.length; i++) if (s < segs[i].start + segs[i].len) { seg = segs[i]; break; }
    const t = s - seg.start;
    if (seg.arc) {
      const a = seg.a0 + (seg.r > 0 ? t / seg.r : 0);
      out.u = seg.cu + seg.r * Math.cos(a);
      out.v = seg.cv + seg.r * Math.sin(a);
      out.tu = -Math.sin(a);
      out.tv = Math.cos(a);
    } else {
      out.u = seg.u0 + seg.tu * t;
      out.v = seg.v0 + seg.tv * t;
      out.tu = seg.tu;
      out.tv = seg.tv;
    }
    return out;
  }
  return { length, segs, pointAt };
}

// Радиус средней линии ленты вокруг колеса радиуса r: колесо + зазор + половина толщины ленты.
const beltR = (r) => r + BELT_GAP + PLATE_T / 2;
const ROAD_U = Array.from({ length: ROAD_COUNT }, (_, k) => (k - (ROAD_COUNT - 1) / 2) * ROAD_PITCH);

// Порядок обхода против часовой стрелки (u вперёд, v вверх): направляющее (спереди, вверху) → ведущее
// (сзади, вверху) → крайний задний каток → крайний передний каток. Верх идёт назад, низ — вперёд.
const BELT = buildBeltPath([
  { u: +END_U, v: END_Y, r: beltR(WHEEL_R) },
  { u: -END_U, v: END_Y, r: beltR(WHEEL_R) },
  { u: ROAD_U[0], v: ROAD_Y, r: beltR(ROAD_R) },
  { u: ROAD_U[ROAD_COUNT - 1], v: ROAD_Y, r: beltR(ROAD_R) },
]);

// Рисунок на ленте повторяется целое число раз; один период = 2 трака (светлый и тёмный), ≈ 0.44 м.
const TILE_COUNT = Math.max(2, Math.round(BELT.length / 0.44));
const TILE_LEN = BELT.length / TILE_COUNT;
const BELT_STEP = 0.05; // шаг разбиения ленты по длине дуги, м

// ═════════════════════════════ 5. СПЛОШНАЯ ЛЕНТА ═════════════════════════════

/**
 * Сплошная гусеничная лента: ОДИН замкнутый меш (внешняя и внутренняя поверхности + два торца), без отдельных
 * траков. Движение показывает текстура: рисунок траков (светлый/тёмный, швы между ними) едет по ленте
 * со скоростью гусеницы (см. createTrack.update — сдвиг texture.offset).
 */
function buildBeltGeometry() {
  const hw = TRACK_W / 2;
  const ht = PLATE_T / 2;
  const N = Math.ceil(BELT.length / BELT_STEP);

  // Точки средней линии: положение (u, v), нормаль наружу (nu, nv) и координата вдоль ленты для текстуры.
  const S = [];
  for (let i = 0; i <= N; i++) {
    const p = BELT.pointAt((i / N) * BELT.length);
    S.push({ u: p.u, v: p.v, nu: p.tv, nv: -p.tu, t: i / N }); // t: 0…1 вдоль всей ленты (повтор задаёт texture.repeat)
  }

  const pos = [];
  const nor = [];
  const uvs = [];
  const idx = [];
  const vtx = (x, y, z, nx, ny, nz, tu, tv) => {
    pos.push(x, y, z);
    nor.push(nx, ny, nz);
    uvs.push(tv, tu); // UV: U — поперёк ленты, V — ВДОЛЬ ленты (так движение гусеницы = сдвиг texture.offset.y)
    return pos.length / 3 - 1;
  };

  /**
   * Лента из четырёхугольников между соседними образцами. pair(i) → две вершины на образце i (L и R).
   * Порядок обхода треугольников выбирается по желаемой нормали, поэтому грани всегда смотрят наружу.
   */
  function strip(pair) {
    const L = [];
    const R = [];
    for (let i = 0; i <= N; i++) {
      const [a, b] = pair(S[i]);
      L.push(vtx(...a));
      R.push(vtx(...b));
    }
    // Определяем направление обхода по первому четырёхугольнику
    const P = (k) => [pos[k * 3], pos[k * 3 + 1], pos[k * 3 + 2]];
    const a0 = P(L[0]), a1 = P(L[1]), b1 = P(R[1]);
    const e1 = [a1[0] - a0[0], a1[1] - a0[1], a1[2] - a0[2]];
    const e2 = [b1[0] - a0[0], b1[1] - a0[1], b1[2] - a0[2]];
    const c = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const flip = c[0] * nor[L[0] * 3] + c[1] * nor[L[0] * 3 + 1] + c[2] * nor[L[0] * 3 + 2] < 0;
    for (let i = 0; i < N; i++) {
      if (!flip) idx.push(L[i], L[i + 1], R[i + 1], L[i], R[i + 1], R[i]);
      else idx.push(L[i], R[i + 1], L[i + 1], L[i], R[i], R[i + 1]);
    }
  }

  // Внешняя поверхность (нормаль наружу) и внутренняя (нормаль внутрь); в вызовах ниже: s.t — вдоль ленты, 0/1 — поперёк
  strip((s) => [
    [-hw, s.v + s.nv * ht, -(s.u + s.nu * ht), 0, s.nv, -s.nu, s.t, 0],
    [+hw, s.v + s.nv * ht, -(s.u + s.nu * ht), 0, s.nv, -s.nu, s.t, 1],
  ]);
  strip((s) => [
    [-hw, s.v - s.nv * ht, -(s.u - s.nu * ht), 0, -s.nv, s.nu, s.t, 0],
    [+hw, s.v - s.nv * ht, -(s.u - s.nu * ht), 0, -s.nv, s.nu, s.t, 1],
  ]);
  // Торцы (боковые стенки ленты): от внешней поверхности к внутренней, на каждом краю
  for (const sx of [-1, 1]) {
    strip((s) => [
      [sx * hw, s.v + s.nv * ht, -(s.u + s.nu * ht), sx, 0, 0, s.t, sx < 0 ? 0 : 1],
      [sx * hw, s.v - s.nv * ht, -(s.u - s.nu * ht), sx, 0, 0, s.t, sx < 0 ? 0 : 1],
    ]);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(idx);
  return geo;
}

/**
 * Процедурные текстуры стальной ленты (Canvas): цвет (map) и рельеф (bumpMap).
 * Один период текстуры — ДВА трака вдоль ленты (≈ 0.44 м); ширина текстуры — поперёк ленты (0.6 м).
 * Ось V текстуры идёт ВДОЛЬ ленты: на всю ленту её повторяет texture.repeat = (1, TILE_COUNT), а движение гусеницы —
 * это сдвиг texture.offset.y (см. createTrack.update).
 * Трак: тёмная шлифованная стальная плита, глубокий шов между траками, яркий поперечный грунтозацеп во всю ширину
 * (светлая кромка сверху, тень снизу) и пальцы-заклёпки по краям. Соседние траки чуть разного тона.
 * Карта рельефа: шов — впадина, грунтозацеп и пальцы — выступы (даёт блики и тени на гранях).
 */
/** Прямоугольник со скруглёнными углами (старые браузеры без ctx.roundRect рисуют обычный прямоугольник). */
function rr(ctx, x, y, w, h, r) {
  if (ctx.roundRect) ctx.roundRect(x, y, w, h, r);
  else ctx.rect(x, y, w, h);
}

function makeBeltTextures() {
  const W = 256; // поперёк ленты
  const LINK = 96; // высота одного трака в пикселях текстуры
  const H = LINK * 2; // период: два трака
  const mk = () => {
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    return c;
  };
  const colorCanvas = mk();
  const heightCanvas = mk();
  const cx = colorCanvas.getContext('2d');
  const hx = heightCanvas.getContext('2d');
  const rnd = mulberry32(2024);

  hx.fillStyle = '#767676'; // средний уровень рельефа — плита
  hx.fillRect(0, 0, W, H);

  for (let j = 0; j < 2; j++) {
    const y0 = j * LINK;
    const light = j === 0;

    // плита трака: тёмная сталь с лёгким градиентом вдоль трака
    const g = cx.createLinearGradient(0, y0, 0, y0 + LINK);
    g.addColorStop(0, light ? '#3c3e37' : '#32342e');
    g.addColorStop(1, light ? '#2b2d28' : '#232521');
    cx.fillStyle = g;
    cx.fillRect(0, y0, W, LINK);

    // шов между траками (глубокая тёмная щель) и светлая фаска плиты под ним
    cx.fillStyle = '#0b0c0a';
    cx.fillRect(0, y0, W, 9);
    cx.fillStyle = 'rgba(150,154,140,0.35)';
    cx.fillRect(0, y0 + 9, W, 2);
    hx.fillStyle = '#000000';
    hx.fillRect(0, y0, W, 9);

    // поперечный грунтозацеп: яркая полоса во всю ширину с закруглёнными торцами
    const by = y0 + 36;
    const bh = 30;
    const bar = cx.createLinearGradient(0, by, 0, by + bh);
    bar.addColorStop(0, light ? '#b3b7a8' : '#9a9e90'); // светлая кромка сверху
    bar.addColorStop(0.28, light ? '#8f9386' : '#7a7e72');
    bar.addColorStop(0.8, light ? '#62665b' : '#52564d');
    bar.addColorStop(1, '#2f312c'); // тень снизу
    cx.fillStyle = bar;
    cx.beginPath();
    rr(cx, 7, by, W - 14, bh, 6);
    cx.fill();
    cx.fillStyle = 'rgba(0,0,0,0.35)'; // торцы полосы темнее — объём
    cx.fillRect(7, by + 2, 5, bh - 4);
    cx.fillRect(W - 12, by + 2, 5, bh - 4);
    const hb = hx.createLinearGradient(0, by, 0, by + bh);
    hb.addColorStop(0, '#d8d8d8');
    hb.addColorStop(0.3, '#ffffff');
    hb.addColorStop(0.75, '#ffffff');
    hb.addColorStop(1, '#a0a0a0');
    hx.fillStyle = hb;
    hx.beginPath();
    rr(hx, 7, by, W - 14, bh, 6);
    hx.fill();

    // пальцы-заклёпки у краёв ленты на уровне шва
    for (const px of [24, W - 24]) {
      const py = y0 + 22;
      const pg = cx.createRadialGradient(px - 2, py - 2, 1, px, py, 9);
      pg.addColorStop(0, '#c9ccbe');
      pg.addColorStop(0.55, '#84887b');
      pg.addColorStop(1, '#2a2c27');
      cx.fillStyle = pg;
      cx.beginPath();
      cx.arc(px, py, 9, 0, Math.PI * 2);
      cx.fill();
      const ph = hx.createRadialGradient(px, py, 1, px, py, 9);
      ph.addColorStop(0, '#ffffff');
      ph.addColorStop(1, '#8a8a8a');
      hx.fillStyle = ph;
      hx.beginPath();
      hx.arc(px, py, 9, 0, Math.PI * 2);
      hx.fill();
    }
  }

  // зернистость металла и царапины вдоль ленты (чтобы сталь не выглядела пластиком)
  for (let i = 0; i < 4200; i++) {
    const x = rnd() * W;
    const y = rnd() * H;
    const dark = rnd() < 0.55;
    cx.fillStyle = dark ? `rgba(0,0,0,${0.06 + rnd() * 0.12})` : `rgba(255,255,255,${0.03 + rnd() * 0.07})`;
    cx.fillRect(x, y, 1 + rnd() * 2.5, 1 + rnd() * 1.5);
    hx.fillStyle = dark ? `rgba(0,0,0,${0.05 + rnd() * 0.1})` : `rgba(255,255,255,${0.04 + rnd() * 0.08})`;
    hx.fillRect(x, y, 1 + rnd() * 2, 1);
  }
  cx.lineWidth = 1;
  for (let i = 0; i < 46; i++) {
    const y = rnd() * H;
    const x = rnd() * W;
    cx.strokeStyle = `rgba(210,214,200,${0.04 + rnd() * 0.07})`;
    cx.beginPath();
    cx.moveTo(x, y);
    cx.lineTo(x + 18 + rnd() * 70, y + (rnd() - 0.5) * 2);
    cx.stroke();
  }

  const map = new THREE.CanvasTexture(colorCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  const bump = new THREE.CanvasTexture(heightCanvas);
  for (const t of [map, bump]) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping; // повтор по длине ленты (V) и, формально, поперёк (U)
    t.anisotropy = 8;
  }
  return { map, bump };
}

// ═════════════════════════════ 6. КОЛЁСА ═════════════════════════════

/**
 * Двухсоставное колесо: (1) тёмный резиновый бандаж и (2) светлая ступица — стальной диск с выступающим
 * бобышкой и шестигранным колпаком. Шестигранник — единственная деталь, по которой видно вращение (без точек и спиц).
 * outward = ±1: в какую сторону от танка смотрит внешняя сторона (+1 правый борт, −1 левый).
 */
function createWheel({ r, w, outward, hubR }, mats) {
  const g = new THREE.Group();
  g.add(mesh(cylinderAlongX(r, r, w, 28), mats.tyre, 0, 0, 0, 'Tyre'));

  const discW = w + 0.04; // диск шире бандажа: по 2 см выступает с каждой стороны
  const discR = r * 0.74;
  const o = outward;
  const hub = [
    cylinderAlongX(discR, discR, discW, 24), // диск
    cylinderAlongX(hubR, hubR, 0.09, 16).translate(o * (discW / 2 + 0.01), 0, 0), // бобышка (основание внутри диска)
    cylinderAlongX(hubR * 0.5, hubR * 0.5, 0.04, 6).translate(o * (discW / 2 + 0.065), 0, 0), // шестигранный колпак
  ];
  g.add(mesh(mergeGeometries(hub), mats.hub, 0, 0, 0, 'Hub'));
  return g;
}

// ═════════════════════════════ 7. ГУСЕНИЦА ═════════════════════════════

/**
 * Одна гусеница: сплошная лента, 5 опорных катков, направляющее колесо СПЕРЕДИ, ведущее СЗАДИ (оба приподняты),
 * 3 верхних ролика и оси колёс (одним мешем). Пространство между катками открыто: виден борт корпуса.
 * Скорость приходит от логики: при развороте на месте левая и правая идут в разные стороны.
 */
function createTrack(side, mats, beltTextures) {
  const group = new THREE.Group();
  group.name = side < 0 ? 'TrackLeft' : 'TrackRight';
  group.position.set(side * TRACK_X, 0, 0);

  // Лента: свой материал и свои копии текстур (у левой и правой гусеницы независимый сдвиг). Рисунок повторяется
  // TILE_COUNT раз вдоль ленты (repeat по V); цвет и рельеф двигаются синхронно.
  const tex = beltTextures.map.clone();
  const bump = beltTextures.bump.clone();
  for (const t of [tex, bump]) {
    t.needsUpdate = true;
    t.repeat.set(1, TILE_COUNT);
  }
  const beltMat = new THREE.MeshStandardMaterial({ map: tex, bumpMap: bump, bumpScale: 2.4, roughness: 0.72, metalness: 0.25 });
  group.add(mesh(buildBeltGeometry(), beltMat, 0, 0, 0, 'TrackBelt'));

  const wheels = []; // всё, что вращается вместе с лентой
  const axles = [];
  const AXLE_L = TRACK_W / 2 + 0.06; // ось: от центра колеса до борта корпуса и на 6 см внутрь борта
  const add = (node, u, v, r) => {
    node.position.set(0, v, -u);
    group.add(node);
    wheels.push({ node, r });
    axles.push(cylinderAlongX(AXLE_R, AXLE_R, AXLE_L, 10).translate(-side * AXLE_L / 2, v, -u)); // не вращается
  };

  for (const u of ROAD_U) {
    add(createWheel({ r: ROAD_R, w: 0.3, outward: side, hubR: 0.075 }, mats), u, ROAD_Y, ROAD_R);
  }
  // направляющее — спереди (+u, то есть −Z), ведущее — сзади (−u, то есть +Z)
  add(createWheel({ r: WHEEL_R, w: 0.3, outward: side, hubR: 0.11 }, mats), +END_U, END_Y, WHEEL_R);
  add(createWheel({ r: WHEEL_R, w: 0.3, outward: side, hubR: 0.11 }, mats), -END_U, END_Y, WHEEL_R);
  for (const u of ROLLER_U) add(createWheel({ r: ROLLER_R, w: 0.22, outward: side, hubR: 0.05 }, mats), u, ROLLER_Y, ROLLER_R);
  group.add(mesh(mergeGeometries(axles), mats.steel, 0, 0, 0, 'Axles'));

  return {
    group,
    /** speed — линейная скорость гусеницы в единицах модели (м/с), + = вперёд. */
    update(speed, dt) {
      // Рисунок едет вдоль ленты (ось V): сдвиг offset.y пропорционален скорости ЭТОЙ гусеницы; 1.0 = один период (TILE_LEN).
      // Скорость > 0 — вперёд: верхняя ветка едет вперёд, нижняя назад. При развороте на месте скорости левой и правой
      // гусеницы равны по модулю и противоположны по знаку — текстуры крутятся в разные стороны.
      const off = (((tex.offset.y + (speed * dt) / TILE_LEN) % 1) + 1) % 1;
      tex.offset.y = off;
      bump.offset.y = off;
      for (const w of wheels) w.node.rotation.x -= (speed * dt) / w.r;
    },
  };
}

// ═════════════════════════════ 7½. ДЕТАЛИ ОРУДИЯ, БАШЕНКИ, ФАРЫ ═════════════════════════════

/** Тело вращения вдоль оси Z (вперёд = −Z): profile — пары [радиус, расстояние вдоль оси от z = 0 вперёд]. */
function latheAlongForward(profile, segments = 18) {
  const geo = new THREE.LatheGeometry(profile.map(([r, a]) => new THREE.Vector2(r, a)), segments);
  geo.rotateX(-Math.PI / 2); // +Y → −Z
  return geo;
}

/** Цилиндр с осью вдоль Z, центрированный в начале координат (фары, линзы). */
function cylinderAlongZ(rTop, rBottom, depth, segments = 20) {
  return new THREE.CylinderGeometry(rTop, rBottom, depth, segments).rotateX(Math.PI / 2);
}

/** Поворачивает объект так, чтобы его локальная ось +Z смотрела вдоль нормали n = (0, ny, nz) (в плоскости YZ). */
function alignToNormal(obj, ny, nz) {
  obj.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, ny, nz).normalize());
}

/**
 * Двухкамерный щелевой дульный тормоз. Локальный z = 0 — задний торец, ствол идёт в −Z на BRAKE_L.
 * Три перегородки (эллипсы, шире по X — спереди выглядят широкой «Т-образной» полкой) на общем сердечнике; между ними
 * две камеры. Сверху и снизу камеры закрыты крышками, поэтому газ уходит только в стороны — это две боковые прорези.
 */
function createMuzzleBrake(mats) {
  const g = new THREE.Group();
  g.name = 'MuzzleBrake';
  const T = 0.085; // толщина перегородки
  const GAP = (BRAKE_L - 3 * T) / 2; // ширина боковой прорези
  const parts = [cylinderAlongForward(0.072, 0.072, BRAKE_L, 14)]; // сердечник
  for (let i = 0; i < 3; i++) {
    parts.push(
      new THREE.CylinderGeometry(1, 1, T, 22).scale(0.19, 1, 0.125).rotateX(Math.PI / 2).translate(0, 0, -(i * (T + GAP) + T / 2))
    );
  }
  for (const sy of [-1, 1]) parts.push(new THREE.BoxGeometry(0.16, 0.02, BRAKE_L).translate(0, sy * 0.118, -BRAKE_L / 2));
  g.add(mesh(mergeGeometries(parts), mats.gun, 0, 0, 0, 'BrakeBody'));
  g.add(mesh(cylinderAlongZ(0.048, 0.048, 0.012, 14), mats.glass, 0, 0, -(BRAKE_L + 0.002), 'BrakeBore')); // дульное отверстие
  return g;
}

/**
 * Командирская башенка: основание, кольцо с 8 смотровыми щелями (триплексами) и нависающая крышка с люком.
 * Козырёк крышки затеняет щели. Локальный y = 0 — крыша башни.
 */
function createCupola(mats) {
  const g = new THREE.Group();
  g.name = 'CupolaGroup';
  g.add(
    mesh(
      mergeGeometries([
        new THREE.CylinderGeometry(0.235, 0.245, 0.04, 20).translate(0, 0.02, 0), // основание
        new THREE.CylinderGeometry(0.21, 0.21, 0.075, 16).translate(0, 0.0775, 0), // кольцо (y 0.04…0.115)
        new THREE.CylinderGeometry(0.2, 0.235, 0.04, 20).translate(0, 0.135, 0), // крышка-козырёк (y 0.115…0.155)
        new THREE.CylinderGeometry(0.13, 0.13, 0.012, 16).translate(0, 0.161, 0), // люк
      ]),
      mats.hullDark,
      0, 0, 0, 'Cupola'
    )
  );
  // 8 триплексов — через грань кольца (у 16-гранника это грани 0, 2, 4…); щель на 8 мм выступает из стенки, на 4 мм утоплена
  const rho = 0.21 * Math.cos(Math.PI / 16) + 0.004;
  const slits = [];
  for (let k = 0; k < 8; k++) {
    const th = (2 * k + 0.5) * ((2 * Math.PI) / 16);
    slits.push(new THREE.BoxGeometry(0.065, 0.028, 0.016).translate(0, 0, rho).rotateY(th).translate(0, 0.0775, 0));
  }
  g.add(mesh(mergeGeometries(slits), mats.glass, 0, 0, 0, 'CupolaSlits'));
  return g;
}

/**
 * Круглая бронированная фара в защитной рамке. Локальная ось +Z смотрит наружу от брони, z = 0 — плоскость крепления
 * (плита основания чуть заглублена в броню при установке).
 */
function createHeadlight(mats) {
  const g = new THREE.Group();
  g.name = 'Headlight';
  const S = 0.32; // сторона рамки
  const W = 0.025; // толщина стенки рамки
  const H = 0.09; // высота рамки над плитой
  g.add(
    mesh(
      mergeGeometries([
        new THREE.BoxGeometry(S, S, 0.03).translate(0, 0, 0.015), // плита основания
        new THREE.BoxGeometry(S, W, H).translate(0, S / 2 - W / 2, 0.03 + H / 2), // рамка: верх
        new THREE.BoxGeometry(S, W, H).translate(0, -(S / 2 - W / 2), 0.03 + H / 2), // низ
        new THREE.BoxGeometry(W, S - 2 * W, H).translate(S / 2 - W / 2, 0, 0.03 + H / 2), // бока
        new THREE.BoxGeometry(W, S - 2 * W, H).translate(-(S / 2 - W / 2), 0, 0.03 + H / 2),
      ]),
      mats.hullDark,
      0, 0, 0, 'HeadlightFrame'
    )
  );
  g.add(mesh(cylinderAlongZ(0.105, 0.105, 0.1, 20), mats.metal, 0, 0, 0.08, 'HeadlightHousing')); // корпус фары (z 0.03…0.13)
  g.add(mesh(cylinderAlongZ(0.08, 0.08, 0.02, 20), mats.lens, 0, 0, 0.13, 'HeadlightLens')); // линза (z 0.12…0.14)
  return g;
}

// ═════════════════════════════ 8. СБОРКА ТАНКА ═════════════════════════════

/**
 * Собирает временную модель танка.
 * @param {{scale?: number, hullColor?: number, turretColor?: number}} visual — берётся из конфига танка
 * @returns {TankRig}
 */
export function createPlaceholderTankModel(visual = {}) {
  const v = { scale: 1, hullColor: ARMOR_COLOR, turretColor: ARMOR_COLOR, ...visual };

  // ── иерархия ──
  const rootTankGroup = new THREE.Group();
  rootTankGroup.name = 'rootTankGroup';

  const tracksAndWheelsGroup = new THREE.Group(); // гусеницы всегда на земле
  tracksAndWheelsGroup.name = 'tracksAndWheelsGroup';
  tracksAndWheelsGroup.scale.setScalar(v.scale);

  const hullGroup = new THREE.Group(); // наклоняется; начало координат — на земле, поэтому наклон идёт «от низа»
  hullGroup.name = 'hullGroup';
  hullGroup.scale.setScalar(v.scale);

  const turretGroup = new THREE.Group();
  turretGroup.name = 'turretGroup';
  const gunGroup = new THREE.Group();
  gunGroup.name = 'gunGroup';
  const barrelGroup = new THREE.Group(); // отдача: ствол уезжает назад по +Z
  barrelGroup.name = 'Barrel';
  const muzzle = new THREE.Object3D(); // точка дула — не в barrelGroup, чтобы прицел не «ездил» при откате
  muzzle.name = 'Muzzle';

  rootTankGroup.add(tracksAndWheelsGroup, hullGroup);
  hullGroup.add(turretGroup);
  turretGroup.add(gunGroup);
  gunGroup.add(barrelGroup, muzzle);

  // Броня: матовая (roughness 1, metalness 0), flatShading — гранёный low-poly вид. Все материалы корпуса и башни.
  const armor = { flatShading: true, roughness: 1, metalness: 0 };
  const hullColor = new THREE.Color(v.hullColor);
  const mats = {
    hull: standardMat(v.hullColor, armor),
    hullDark: standardMat(hullColor.clone().multiplyScalar(0.78), armor), // «ванна» и кронштейны темнее верха
    turret: standardMat(v.turretColor, armor),
    metal: standardMat(0x2a2d26, { metalness: 0.3, roughness: 0.6, flatShading: true }),
    gun: standardMat(0x3a3f33, { metalness: 0.35, roughness: 0.55, flatShading: true }),
    // гусеницы и колёса
    tyre: standardMat(0x121311, { roughness: 0.98 }), // резиновые бандажи — самые тёмные детали
    steel: standardMat(0x5b5f55, { metalness: 0.55, roughness: 0.45 }),
    hub: standardMat(0x7b7f6b, { flatShading: true, metalness: 0.35, roughness: 0.5 }), // светлые ступицы — контраст с бандажом
    // детали силуэта
    spare: standardMat(0x2d2f29, { metalness: 0.65, roughness: 0.5, flatShading: true }), // запасные траки: тёмный металл
    lens: standardMat(0xe6e0b5, { roughness: 0.25, metalness: 0.2, emissive: 0x3d3a22, flatShading: true }), // стекло фары
    glass: standardMat(0x07090a, { roughness: 0.2, metalness: 0.6 }), // смотровые щели, прицел, дульное отверстие
  };

  // ─────────── гусеницы и колёса (не наклоняются) ───────────
  const beltTextures = makeBeltTextures();
  const trackL = createTrack(-1, mats, beltTextures);
  const trackR = createTrack(1, mats, beltTextures);
  tracksAndWheelsGroup.add(trackL.group, trackR.group);

  // ─────────── корпус ───────────
  const F = HULL_L / 2;

  // Нижний лобовой лист (НЛД) наклонён назад: низ выдвинут вперёд («подбородок» с фаской днища), верх отодвинут
  // назад на NOSE_SETBACK. На нём висят запасные траки. Над ним — верхний лобовой лист (глacis).
  // «Ванна» — сплошной брус от борта до борта (x = ±HULL_W/2): закрывает всё пространство между гусеницами.
  const LFP_BOTTOM = BELLY + 0.1;
  const tubPts = [
    [-F + 0.35, BELLY], [F - 0.3, BELLY], [F, LFP_BOTTOM], [F - NOSE_SETBACK, TUB_TOP], [-F, TUB_TOP], [-F, BELLY + 0.22],
  ];
  hullGroup.add(mesh(extrudeSideProfile(tubPts, HULL_W), mats.hullDark, 0, 0, 0, 'Tub'));

  // Верхняя наклонная часть: наклонный лобовой лист, плоская палуба, скошенная корма.
  const upperPts = [
    [-F, TUB_TOP], [F - NOSE_SETBACK, TUB_TOP], [F - NOSE_SETBACK, TUB_TOP + 0.06], [F - GLACIS_RUN, DECK],
    [-F + REAR_RUN, DECK], [-F, DECK - 0.2],
  ];
  hullGroup.add(mesh(extrudeSideProfile(upperPts, HULL_W), mats.hull, 0, 0, 0, 'UpperHull'));

  // Крылья: по одной цельной плите на борт, на всю длину гусеницы. Они стоят на ШАССИ (tracksAndWheelsGroup), а не на
  // корпусе: корпус качается на подвеске внутри, а крылья и гусеницы неподвижны относительно друг друга, поэтому крыло
  // не может врезаться в гусеницу при крене (зазор FENDER_GAP всегда один и тот же). Внутренний край заходит под борт
  // корпуса на FENDER_UNDERLAP — при качке корпус скользит по крылу и щели не возникает. Внешний край — по гусенице.
  const fenderIn = HULL_W / 2 - FENDER_UNDERLAP;
  const fenderOut = TRACK_X + TRACK_W / 2;
  const fenderTop = FENDER_Y + FENDER_T / 2;
  const fenderEdge = fenderOut + SKIRT_OFFSET; // внешний край крыла = внутренняя грань экрана
  for (const sx of [-1, 1]) {
    tracksAndWheelsGroup.add(
      box(fenderEdge - fenderIn, FENDER_T, TRACK_L, mats.hull, sx * (fenderIn + fenderEdge) / 2, FENDER_Y, 0, 'Fender')
    );
    // Кронштейны осей поддерживающих роликов: плиты на борту корпуса (качаются вместе с ним), ось ролика входит в плиту.
    for (const u of ROLLER_U) {
      hullGroup.add(box(0.1, 0.2, 0.22, mats.hullDark, sx * (HULL_W / 2 + 0.045), ROLLER_Y, -u, 'RollerBracket'));
    }
  }

  // ── 2. Бортовые экраны (Schürzen) ──
  // Навесные плиты висят на внешнем краю крыла: закрывают верхнюю ветвь гусеницы и верхнюю треть опорных катков
  // (нижняя кромка — SKIRT_BOTTOM). Висят на крыле, то есть тоже на шасси: экран и гусеница неподвижны друг относительно
  // друга. Внутренняя грань на SKIRT_OFFSET (12 мм) снаружи гусеницы, втулки колёс (до x = 1.755) экран не задевают.
  // Четыре секции с зазорами; у передней срезан угол.
  const panelLen = (2 * SKIRT_HALF_L - (SKIRT_PANELS - 1) * SKIRT_GAP) / SKIRT_PANELS;
  for (const sx of [-1, 1]) {
    for (let i = 0; i < SKIRT_PANELS; i++) {
      const xf = SKIRT_HALF_L - i * (panelLen + SKIRT_GAP); // передний край секции (профиль: вперёд = +x)
      const xr = xf - panelLen;
      const pts =
        i === 0
          ? [[xr, fenderTop], [xf, fenderTop], [xf, SKIRT_BOTTOM + 0.16], [xf - 0.16, SKIRT_BOTTOM], [xr, SKIRT_BOTTOM]]
          : [[xr, fenderTop], [xf, fenderTop], [xf, SKIRT_BOTTOM], [xr, SKIRT_BOTTOM]];
      tracksAndWheelsGroup.add(mesh(extrudeSideProfile(pts, SKIRT_T), mats.hull, sx * (fenderEdge + SKIRT_T / 2), 0, 0, 'SideSkirt'));
    }
  }

  // Люки механика-водителя и стрелка: плоские плиты на палубе перед башней; верх (DECK + 0.04) ниже низа башни.
  for (const sx of [-1, 1]) hullGroup.add(box(0.36, 0.04, 0.22, mats.hullDark, sx * 0.55, DECK + 0.02, -1.0, 'Hatch'));

  // Опорное кольцо башни: башня стоит на нём, а не врезается в палубу.
  hullGroup.add(mesh(new THREE.CylinderGeometry(RING_R, RING_R + 0.05, RING_H + 0.01, 32), mats.hullDark, 0, DECK + RING_H / 2 - 0.005, 0, 'TurretRing'));

  // Выхлопные трубы выходят из вертикальной части задней плиты (она на z = +F, y ≈ 0.92…1.22).
  const exhaust = new THREE.CylinderGeometry(0.07, 0.07, 0.45, 10).rotateX(Math.PI / 2);
  for (const sx of [-1, 1]) hullGroup.add(mesh(exhaust, mats.metal, sx * 0.7, 1.05, F + 0.1, 'Exhaust'));

  // ── 4. Запасные траки на нижнем лобовом листе ──
  // Ряд из SPARE_COUNT звеньев лежит на наклонной плите НЛД. Звено: плита, два поперечных грунтозацепа и центральный
  // гребень; тёмный металл. Плита заглублена в броню на 6 мм, чтобы поверхности не лежали в одной плоскости.
  {
    const bx = F; // нижняя кромка листа (координата «вперёд»), y = LFP_BOTTOM
    const tx = F - NOSE_SETBACK; // верхняя кромка листа, y = TUB_TOP
    const len = Math.hypot(bx - tx, TUB_TOP - LFP_BOTTOM);
    const dF = (tx - bx) / len; // направление вдоль листа вверх: (вперёд, вверх)
    const dY = (TUB_TOP - LFP_BOTTOM) / len;
    const nF = dY; // нормаль наружу (вперёд-вверх)
    const nY = -dF;
    const SPARE_T = 0.045;
    const SPARE_H = Math.min(0.34, len - 0.1);
    const LW = (HULL_W - 0.3 - (SPARE_COUNT - 1) * 0.05) / SPARE_COUNT;
    const links = [];
    for (let i = 0; i < SPARE_COUNT; i++) {
      const x = (i - (SPARE_COUNT - 1) / 2) * (LW + 0.05);
      links.push(
        new THREE.BoxGeometry(LW, SPARE_H, SPARE_T).translate(x, 0, 0),
        new THREE.BoxGeometry(LW - 0.04, 0.045, 0.035).translate(x, 0.095, SPARE_T / 2 + 0.012),
        new THREE.BoxGeometry(LW - 0.04, 0.045, 0.035).translate(x, -0.095, SPARE_T / 2 + 0.012),
        new THREE.BoxGeometry(0.06, 0.13, 0.03).translate(x, 0, SPARE_T / 2 + 0.01)
      );
    }
    const spare = mesh(mergeGeometries(links), mats.spare, 0, 0, 0, 'SpareTracks');
    const off = SPARE_T / 2 - 0.006; // центр плиты звена над поверхностью листа
    const midF = (bx + tx) / 2 + nF * off;
    const midY = (LFP_BOTTOM + TUB_TOP) / 2 + nY * off;
    spare.position.set(0, midY, -midF);
    alignToNormal(spare, nY, -nF); // в координатах модели «вперёд» = −Z
    hullGroup.add(spare);
  }

  // ── 5а. Фара: одна круглая бронированная фара в рамке на верхнем лобовом листе, слева (−X) ──
  {
    const gfF = F - NOSE_SETBACK; // нижняя кромка листа: (вперёд, вверх) = (gfF, TUB_TOP + 0.06)
    const gfY = TUB_TOP + 0.06;
    const gtF = F - GLACIS_RUN; // верхняя кромка: (gtF, DECK)
    const len = Math.hypot(gfF - gtF, DECK - gfY);
    const dF = (gtF - gfF) / len; // вдоль листа вверх-назад
    const dY = (DECK - gfY) / len;
    const nF = dY; // нормаль наружу (вперёд-вверх)
    const nY = -dF;
    const t = 0.42; // положение по высоте листа: 0 — нижняя кромка, 1 — верхняя
    const lamp = createHeadlight(mats);
    const pF = gfF + (gtF - gfF) * t - nF * 0.006; // основание на 6 мм заглублено в броню
    const pY = gfY + (DECK - gfY) * t - nY * 0.006;
    lamp.position.set(-0.72, pY, -pF);
    alignToNormal(lamp, nY, -nF);
    hullGroup.add(lamp);
  }

  // ─────────── башня ───────────
  turretGroup.position.set(0, RING_TOP, 0);

  // Контур основной части башни (вид сверху; f — вперёд, z = −f). Литые щёки сужаются к маске орудия.
  const tw = TURRET_W / 2 - TURRET_BEVEL; // полуширина внутреннего контура (внешний = +TURRET_BEVEL фаски)
  const fFront = TURRET_L * 0.395; // передняя кромка контура
  const fCheek = TURRET_L * 0.238;
  const fShoulder = -(BUSTLE_START + 0.05); // задняя кромка основной части: на 5 см заходит под нишу
  const mainPlan = [
    [-0.425 * tw, fFront], [-0.79 * tw, fCheek], [-tw, -0.05], [-0.97 * tw, fShoulder],
    [0.97 * tw, fShoulder], [tw, -0.05], [0.79 * tw, fCheek], [0.425 * tw, fFront],
  ];
  turretGroup.add(mesh(extrudePlan(mainPlan, TURRET_H - 2 * TURRET_BEVEL, TURRET_BEVEL), mats.turret, 0, 0, 0, 'TurretBody'));

  // ── 1. Кормовая ниша (bustle): забашенный ящик ЗИП / боеукладка. Выступает назад за кольцо погона, сужается к корме,
  //    а по высоте ниже крыши башни на 8 см — читается отдельным объёмом. Низ на 4 см выше низа башни (нет совпадающих граней).
  const bw0 = TURRET_W * 0.385; // полуширина у стыка с башней
  const bw1 = TURRET_W * 0.335; // в середине
  const bw2 = TURRET_W * 0.23; // у кормовой стенки
  const bEnd = BUSTLE_START + BUSTLE_L;
  const bMid = BUSTLE_START + BUSTLE_L * 0.48;
  const bustlePlan = [
    [-bw0, -BUSTLE_START], [-bw1, -bMid], [-bw2, -bEnd], [bw2, -bEnd], [bw1, -bMid], [bw0, -BUSTLE_START],
  ];
  const BUSTLE_BEVEL = 0.06;
  turretGroup.add(
    mesh(
      extrudePlan(bustlePlan, BUSTLE_H - 0.04 - 2 * BUSTLE_BEVEL, BUSTLE_BEVEL).translate(0, 0.04, 0),
      mats.turret, 0, 0, 0, 'TurretBustle'
    )
  );

  // На плоской крыше башни (её верх: y = TURRET_H): командирская башенка с триплексами, люк заряжающего.
  const ROOF = TURRET_H;
  const cupola = createCupola(mats);
  cupola.position.set(0.33, ROOF, 0);
  turretGroup.add(cupola);
  turretGroup.add(box(0.4, 0.05, 0.34, mats.hullDark, -0.35, ROOF + 0.025, 0.12, 'LoaderHatch'));
  // Антенна стоит на крыше ниши.
  turretGroup.add(box(0.12, 0.1, 0.12, mats.metal, -0.3, BUSTLE_H + 0.05, 0.75, 'AntennaBase'));
  turretGroup.add(mesh(new THREE.CylinderGeometry(0.01, 0.016, 1.6, 6), mats.metal, -0.3, BUSTLE_H + 0.84, 0.75, 'Antenna'));

  // ── Оптика наводчика: прицел на крыше башни слева от маски орудия, перед люками ──
  // Объектив — в точке Sight: туда переезжает камера снайперского прицела. Ось взгляда камеры задаётся мышью.
  const SIGHT_X = -0.36;
  const SIGHT_Z = -0.45;
  turretGroup.add(box(0.2, 0.12, 0.24, mats.hullDark, SIGHT_X, ROOF + 0.06, SIGHT_Z, 'SightHead')); // z −0.57…−0.33
  turretGroup.add(box(0.22, 0.03, 0.14, mats.hullDark, SIGHT_X, ROOF + 0.135, SIGHT_Z - 0.05, 'SightHood')); // козырёк
  turretGroup.add(mesh(cylinderAlongZ(0.045, 0.045, 0.02, 14), mats.glass, SIGHT_X, ROOF + 0.065, SIGHT_Z - 0.12 - 0.004, 'SightLens'));
  const sight = new THREE.Object3D();
  sight.name = 'Sight';
  sight.position.set(SIGHT_X, ROOF + 0.065, SIGHT_Z - 0.14);
  turretGroup.add(sight);

  // ─────────── орудие ───────────
  gunGroup.position.set(0, TURRET_H * 0.5, -(fFront + TURRET_BEVEL - 0.1)); // цапфы
  gunGroup.add(mesh(cylinderAlongX(0.2, 0.2, 0.7, 16), mats.turret, 0, 0, 0, 'Mantlet')); // маска — не откатывается

  // Ствол (с конусностью: 0.1 у казны → 0.065 у дула) с утолщением-эжектором в середине и двухкамерным дульным тормозом.
  // Всё это в barrelGroup: при выстреле откатывается назад. Дуло (Muzzle) — не в barrelGroup, поэтому прицел не «ездит».
  const BARREL_START = 0.15;
  barrelGroup.add(mesh(cylinderAlongForward(0.065, 0.1, BARREL_L, 14), mats.gun, 0, 0, -BARREL_START, 'BarrelTube'));

  // ── 3а. Эжектор: утолщение посередине ствола (продувка от пороховых газов) — конус–цилиндр–конус с буртиками.
  //    Торцы профиля (r = 0.07) уходят внутрь ствола, поэтому щелей между эжектором и стволом нет.
  const ejector = [[0.07, 0], [0.108, 0.03], [0.108, 0.07], [0.126, 0.09], [0.126, 0.41], [0.108, 0.43], [0.108, 0.47], [0.07, 0.5]];
  barrelGroup.add(mesh(latheAlongForward(ejector, 18), mats.gun, 0, 0, -(BARREL_START + BARREL_L * 0.5 - 0.25), 'Ejector'));

  // ── 3б. Двухкамерный щелевой дульный тормоз: последние BRAKE_L − 0.06 м ствола внутри него.
  const brake = createMuzzleBrake(mats);
  brake.position.set(0, 0, -(BARREL_START + BARREL_L - (BRAKE_L - 0.06)));
  barrelGroup.add(brake);
  muzzle.position.set(0, 0, -(BARREL_START + BARREL_L + 0.1));

  // Тени для всех частей
  rootTankGroup.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = true;
      o.receiveShadow = true;
    }
  });

  return {
    root: rootTankGroup,
    body: hullGroup,
    turret: turretGroup,
    gun: gunGroup,
    muzzle,
    sight,
    isPlaceholder: true,
    updateTracks(leftSpeed, rightSpeed, dt) {
      trackL.update(leftSpeed / v.scale, dt);
      trackR.update(rightSpeed / v.scale, dt);
    },
    /** Откат ствола назад на meters метров (в мировых единицах; внутри модели — с учётом масштаба). */
    setRecoil(meters) {
      barrelGroup.position.z = meters / v.scale;
    },
  };
}

// ═════════════════════════════ 9. ПОДКЛЮЧЕНИЕ GLB (на будущее) ═════════════════════════════

/**
 * Превращает загруженную GLB-сцену в рига, совместимого с tank.js.
 * ⚠ НЕ ПРОВЕРЕНО: реальной модели пока нет, функция написана «по контракту» и ни разу не запускалась.
 *
 * Требования к модели (договорённость с художником):
 *   • вперёд = −Z, вверх = +Y, 1 единица = 1 метр, начало координат — на земле по центру танка
 *     (низ гусениц на y = 0: именно вокруг этой точки наклоняется корпус);
 *   • узлы называются «Turret», «Gun», «Muzzle» (или передайте свои имена в `names`);
 *   • Turret — origin точно на оси вращения башни, Gun — origin на цапфах ствола и он вложен в Turret;
 *   • Muzzle — пустышка на срезе ствола, вложена в Gun, её ось −Z смотрит по направлению выстрела;
 *   • Barrel (необязательно) — сам ствол без маски-мантлета, вложен в Gun; для отката двигается по +Z;
 *   • Sight (необязательно) — пустышка в точке оптики наводчика на башне; в неё переезжает камера снайперского прицела;
 *   • гусеницы — узлы «TrackLeft» и «TrackRight» (имена в `names.tracks`): они переносятся из наклоняемой
 *     группы на root и остаются на земле. Если таких узлов нет, наклоняться будет вся модель целиком.
 *
 * Пример использования в main.js (вместо createPlaceholderTankModel):
 *   import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
 *   const gltf = await new GLTFLoader().loadAsync('models/tank.glb');
 *   const rig = createRigFromGLB(gltf.scene);
 */
export function createRigFromGLB(gltfScene, names = {}) {
  const n = {
    turret: 'Turret', gun: 'Gun', muzzle: 'Muzzle', barrel: 'Barrel', sight: 'Sight', tracks: ['TrackLeft', 'TrackRight'], ...names,
  };
  const need = (name) => {
    const o = gltfScene.getObjectByName(name);
    if (!o) throw new Error(`GLB-модель: не найден узел "${name}"`);
    return o;
  };
  const root = new THREE.Group();
  root.name = 'rootTankGroup';
  const body = new THREE.Group();
  body.name = 'hullGroup';
  root.add(body);
  body.add(gltfScene);
  // Гусеницы выносим из наклоняемой группы на root; attach() сохраняет их положение в мире.
  for (const trackName of n.tracks) {
    const track = gltfScene.getObjectByName(trackName);
    if (track) root.attach(track);
  }
  root.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = true;
      o.receiveShadow = true;
    }
  });
  const barrelNode = gltfScene.getObjectByName(n.barrel) || null; // необязательный узел
  const barrelHome = barrelNode ? barrelNode.position.z : 0;
  return {
    root,
    body,
    turret: need(n.turret),
    gun: need(n.gun),
    muzzle: need(n.muzzle),
    sight: gltfScene.getObjectByName(n.sight) || undefined, // необязательно: без него камера прицела едет к дулу
    isPlaceholder: false,
    updateTracks: undefined, // анимацию гусениц для GLB добавим отдельно (скролл текстуры/кости)
    setRecoil: barrelNode ? (meters) => { barrelNode.position.z = barrelHome + meters; } : undefined,
  };
}
