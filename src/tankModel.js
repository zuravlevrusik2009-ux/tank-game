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
//   │   └── Fender                  (плоские полки-крылья над гусеницами; на крен корпуса не реагируют)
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
const RING_H = 0.05;
const RING_TOP = DECK + RING_H; // башня вращается ВЫШЕ всех деталей палубы

// ── башня и орудие ──
const TURRET_H = 0.56; // высота литого купола: погон → плоская крыша
const TURRET_SCALE_Z = 1.12; // купол вытянут вдоль оси танка (масштаб меша по Z против ширины)
const TURRET_DZ = -0.1; // ось башни на 10 см впереди центра корпуса (иначе купол накрывает решётки МТО)
const BARREL_L = HULL_L * 0.7; // длина ствола (как было)
const BARREL_START = 0.15; // ствол начинается на 15 см впереди цапф (как было)
const BRAKE_L = 0.46; // длина дульного тормоза (как было)

// ── форма корпуса ──
// План корпуса (HULL_W × HULL_L) и колея — из ПРЕЖНИХ констант: от них зависят круги столкновений
// в tankConfig. Здесь задаётся только «ваяние»: где кончается вертикальный борт, где кромка палубы,
// где начинается наклонный нос.
const SIDE_KNEE = 1.06; // высота, где вертикальный борт переходит в наклонный верхний бортовой лист
const DECK_HALF_W = HULL_W / 2 - 0.18; // полуширина палубы: верхние борта скошены внутрь на 18 см
const NOSE_F = HULL_L / 2; // 2.10 — крайняя передняя точка корпуса (низ нижнего носового листа)
const GLACIS_BOT_F = 1.85; // нижняя кромка верхнего лобового листа (стык с нижним носовым листом)
const GLACIS_BOT_Y = 1.0; // её высота
const GLACIS_TOP_F = 0.95; // верхняя кромка верхнего лобового листа = начало палубы

// ── корма ──
// Наклонный кормовой лист замыкается между предпоследним сечением (кромка палубы) и последним (низ листа).
// Все посадки на корме (выхлоп, крюки, фонари, планка) считаются от этого наклона, а не на глаз.
const TAIL_Z_IN = HULL_L / 2 - 0.17; // 1.93 — кромка палубы у кормы (z)
const TAIL_Z_OUT = HULL_L / 2 - 0.03; // 2.07 — низ наклонного кормового листа (z)
const TAIL_Y_TOP = DECK; // 1.42 — верх кормового листа
const TAIL_Y_BOT = BELLY + 0.3; // 0.72 — низ кормового листа (кромка «рубленого» торца)
const TAIL_ANG = Math.atan2(TAIL_Z_OUT - TAIL_Z_IN, TAIL_Y_TOP - TAIL_Y_BOT); // наклон листа от вертикали ≈ 11°
/** z кормового листа на высоте y (лист наклонён между z = TAIL_Z_IN и z = TAIL_Z_OUT). */
const tailZAt = (y) => TAIL_Z_IN + (TAIL_Z_OUT - TAIL_Z_IN) * (TAIL_Y_TOP - y) / (TAIL_Y_TOP - TAIL_Y_BOT);

/** Экспортируется для проверок и для будущей подгонки конфигов (trackGauge, круги столкновений). */
export const MODEL = {
  HULL_W, HULL_L, HULL_H, TRACK_W, TRACK_H, TRACK_L, WHEEL_R,
  PLATE_T, ROAD_R, ROAD_COUNT, ROAD_PITCH, TRACK_X, END_U, ROAD_Y, END_Y, TRACK_TOP, ROLLER_R, ROLLER_Y,
  BELLY, DECK, TUB_TOP, FENDER_GAP, FENDER_BOTTOM, FENDER_Y, FENDER_T, RING_TOP, TURRET_H, TRACK_GAUGE: 2 * TRACK_X,
};

/** @typedef {{root: THREE.Object3D, body: THREE.Object3D, turret: THREE.Object3D, gun: THREE.Object3D,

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

/** Прямоугольник со скруглёнными углами (старые браузеры без ctx.roundRect рисуют обычный прямоугольник). */
function rr(ctx, x, y, w, h, r) {
  if (ctx.roundRect) ctx.roundRect(x, y, w, h, r);
  else ctx.rect(x, y, w, h);
}

/**
 * Процедурные текстуры стальной ленты (Canvas): цвет (map) и рельеф (bumpMap).
 * Один период текстуры — ДВА трака вдоль ленты (≈ 0.44 м); ширина текстуры — поперёк ленты (0.6 м).
 * Ось V идёт ВДОЛЬ ленты (повтор задаёт texture.repeat = (1, TILE_COUNT), движение — сдвиг texture.offset.y),
 * ось U — поперёк. Рисунок сознательно простой, но КОНТРАСТНЫЙ: глухой тёмный шов между траками, светлая
 * верхняя грань трака, поперечный грунтозацеп и одна непрерывная направляющая полоса по центру ленты.
 */
function makeBeltTextures() {
  const W = 256; // поперёк ленты
  const LINK = 96; // высота одного трака в пикселях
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

  hx.fillStyle = '#7a7a7a'; // средний уровень рельефа — плита
  hx.fillRect(0, 0, W, H);

  for (let j = 0; j < 2; j++) {
    const y0 = j * LINK;
    const light = j === 0;

    // плита трака: тёмная сталь, у соседних траков тон отличается — видно, что траки разные
    const g = cx.createLinearGradient(0, y0, 0, y0 + LINK);
    g.addColorStop(0, light ? '#43463d' : '#353831');
    g.addColorStop(1, light ? '#2a2c26' : '#1f211c');
    cx.fillStyle = g;
    cx.fillRect(0, y0, W, LINK);

    // шов между траками: узкая чёрная щель + яркая фаска верхней грани трака (главный контраст рисунка)
    cx.fillStyle = '#050604';
    cx.fillRect(0, y0, W, 8);
    cx.fillStyle = light ? 'rgba(205,210,192,0.75)' : 'rgba(176,181,164,0.6)';
    cx.fillRect(0, y0 + 8, W, 3);
    cx.fillStyle = 'rgba(0,0,0,0.42)'; // тень под фаской
    cx.fillRect(0, y0 + 11, W, 4);
    hx.fillStyle = '#000000';
    hx.fillRect(0, y0, W, 8);
    hx.fillStyle = '#ffffff'; // фаска — гребень
    hx.fillRect(0, y0 + 8, W, 3);

    // поперечный грунтозацеп во всю ширину: светлая верхняя кромка, тень снизу
    const by = y0 + 40;
    const bh = 26;
    const bar = cx.createLinearGradient(0, by, 0, by + bh);
    bar.addColorStop(0, light ? '#b9bdac' : '#a2a696');
    bar.addColorStop(0.3, light ? '#8d9184' : '#7b7f72');
    bar.addColorStop(1, '#262822');
    cx.fillStyle = bar;
    cx.beginPath();
    rr(cx, 10, by, W - 20, bh, 5);
    cx.fill();
    const hb = hx.createLinearGradient(0, by, 0, by + bh);
    hb.addColorStop(0, '#ffffff');
    hb.addColorStop(0.55, '#f0f0f0');
    hb.addColorStop(1, '#9a9a9a');
    hx.fillStyle = hb;
    hx.beginPath();
    rr(hx, 10, by, W - 20, bh, 5);
    hx.fill();
  }

  // НАПРАВЛЯЮЩАЯ ПОЛОСА по центру ленты: непрерывный гребень через оба трака, с тёмными кромками и бликом.
  {
    const bw = 34;
    const x0 = W / 2 - bw / 2;
    const gb = cx.createLinearGradient(x0, 0, x0 + bw, 0);
    gb.addColorStop(0, '#191b16');
    gb.addColorStop(0.18, '#5c6154');
    gb.addColorStop(0.45, '#83887a');
    gb.addColorStop(0.62, '#5c6154');
    gb.addColorStop(1, '#191b16');
    cx.fillStyle = gb;
    cx.fillRect(x0, 0, bw, H);
    const gh = hx.createLinearGradient(x0, 0, x0 + bw, 0);
    gh.addColorStop(0, '#101010');
    gh.addColorStop(0.3, '#ffffff');
    gh.addColorStop(0.7, '#ffffff');
    gh.addColorStop(1, '#101010');
    hx.fillStyle = gh;
    hx.fillRect(x0, 0, bw, H);
  }

  // зернистость металла (чтобы сталь не выглядела пластиком) — теперь только по цвету, рельеф чистый
  for (let i = 0; i < 3600; i++) {
    const x = rnd() * W;
    const y = rnd() * H;
    const dark = rnd() < 0.55;
    cx.fillStyle = dark ? `rgba(0,0,0,${0.08 + rnd() * 0.14})` : `rgba(255,255,255,${0.04 + rnd() * 0.09})`;
    cx.fillRect(x, y, 1 + rnd() * 2.5, 1 + rnd() * 1.5);
  }
  cx.lineWidth = 1;
  for (let i = 0; i < 40; i++) {
    const y = rnd() * H;
    const x = rnd() * W;
    cx.strokeStyle = `rgba(215,219,203,${0.05 + rnd() * 0.08})`;
    cx.beginPath();
    cx.moveTo(x, y);
    cx.lineTo(x + 16 + rnd() * 60, y + (rnd() - 0.5) * 2);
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

/** Тело вращения вокруг горизонтальной оси X: profile — пары [радиус, смещение вдоль оси]. */
function latheAlongX(profile, segments = 28) {
  const geo = new THREE.LatheGeometry(profile.map(([r, a]) => new THREE.Vector2(Math.max(0, r), a)), segments);
  geo.rotateZ(-Math.PI / 2); // +Y → +X
  ensureOutward(geo); // закрытый профиль → все нормали наружу, как бы ни был обойдён контур
  return geo;
}

/**
 * Колесо-«тарелка»: интерес даёт геометрия и свет, а не наклейки.
 *   1) обод — кольцо на полтона светлее диска (закрытое сечение, без дыр);
 *   2) диск — плоская тарелка, утопленная в обод на 5.5 см (вдавленный диск), в тон корпуса;
 *   3) ступица — средний тон семейства, выступает из тарелки;
 *   4) углубления — тёмные вдавленные диски в приподнятом кольце (кольцо ловит свет, диск проваливается в тень).
 * У катков углублений 5, у ведущего колеса — 6 на ступице, у направляющего и роликов — нет.
 * outward = ±1: какая сторона колеса смотрит наружу от танка.
 */
function createWheel({ r, w, outward, kind = 'road', hubR = 0.09, dimples = 0 }, mats) {
  const g = new THREE.Group();
  const o = outward;
  const faceX = o * (w / 2); // внешняя плоскость обода
  const dishX = o * (w / 2 - 0.055); // тарелка утоплена в обод
  const seg = kind === 'roller' ? 20 : 28;

  // 1. обод (закрытое кольцо: снаружи фаска, изнутри — стенка тарелки)
  const rimIn = kind === 'roller' ? 0.62 : 0.64;
  g.add(mesh(latheAlongX([
    [r * rimIn, -w / 2], [r * 0.97, -w / 2 + 0.012], [r, -w / 2 + 0.03],
    [r, w / 2 - 0.03], [r * 0.97, w / 2 - 0.012], [r * rimIn, w / 2],
  ], seg), mats.rim, 0, 0, 0, 'WheelRim'));

  // 2. тарелка: плоский диск, утопленный в обод
  const dishR = r * 0.66; // тарелка заходит под обод — щели между ними нет
  g.add(mesh(latheAlongX([
    [0, dishX], [dishR, dishX], [dishR, dishX - o * 0.05], [0, dishX - o * 0.05],
  ], seg), mats.disc, 0, 0, 0, 'WheelDisc'));

  // 3. ступица
  g.add(mesh(latheAlongX([
    [0, dishX + o * 0.05], [hubR, dishX + o * 0.05], [hubR, dishX - o * 0.05], [0, dishX - o * 0.05],
  ], 18), mats.hub, 0, 0, 0, 'WheelHub'));

  // 4. углубления: приподнятое кольцо + тёмный диск внутри (по кругу на лицевой стороне)
  if (dimples > 0) {
    const ringR = dishR * (kind === 'sprocket' ? 0.72 : 0.64);
    const holeR = kind === 'sprocket' ? 0.048 : 0.045;
    const rings = [];
    const holes = [];
    for (let i = 0; i < dimples; i++) {
      const a = (i / dimples) * Math.PI * 2 + Math.PI / 2;
      const y = Math.cos(a) * ringR;
      const z = Math.sin(a) * ringR;
      rings.push(new THREE.RingGeometry(holeR * 0.82, holeR * 1.35, 14)
        .rotateY(o > 0 ? Math.PI / 2 : -Math.PI / 2)
        .translate(dishX + o * 0.014, y, z));
      holes.push(new THREE.CylinderGeometry(holeR * 0.86, holeR * 0.86, 0.012, 14)
        .rotateZ(Math.PI / 2)
        .translate(dishX + o * 0.004, y, z));
    }
    g.add(mesh(mergeGeometries(rings), mats.rim, 0, 0, 0, 'WheelBores'));
    g.add(mesh(mergeGeometries(holes), mats.recess, 0, 0, 0, 'WheelHoles'));
  }
  return g;
}

// ═════════════════════════════ 7. ГУСЕНИЦА ═════════════════════════════

/**
 * Одна гусеница: сплошная лента (один меш), 5 опорных катков, направляющее колесо СПЕРЕДИ, ведущее СЗАДИ
 * (оба приподняты) и 3 верхних ролика. Силуэт гладкий — без зубьев, осей и мелких деталей.
 * Пространство между катками открыто: виден борт корпуса.
 */
function createTrack(side, mats, beltTextures) {
  const group = new THREE.Group();
  group.name = side < 0 ? 'TrackLeft' : 'TrackRight';
  group.position.set(side * TRACK_X, 0, 0);

  // Лента: свой материал и свои копии текстур (у левой и правой гусеницы независимый сдвиг).
  const tex = beltTextures.map.clone();
  const bump = beltTextures.bump.clone();
  for (const t of [tex, bump]) {
    t.needsUpdate = true;
    t.repeat.set(1, TILE_COUNT);
  }
  const beltMat = new THREE.MeshStandardMaterial({ map: tex, bumpMap: bump, bumpScale: 3.2, roughness: 0.72, metalness: 0.25 });
  group.add(mesh(buildBeltGeometry(), beltMat, 0, 0, 0, 'TrackBelt'));

  const wheels = []; // всё, что вращается вместе с лентой
  const add = (node, u, v, r) => {
    node.position.set(0, v, -u);
    group.add(node);
    wheels.push({ node, r });
  };

  for (const u of ROAD_U) {
    add(createWheel({ r: ROAD_R, w: 0.3, outward: side, kind: 'road', hubR: 0.085, dimples: 5 }, mats), u, ROAD_Y, ROAD_R);
  }
  // направляющее — спереди (+u, то есть −Z), без углублений; ведущее — сзади, с шестью углублениями на ступице
  add(createWheel({ r: WHEEL_R, w: 0.3, outward: side, kind: 'idler', hubR: 0.115 }, mats), +END_U, END_Y, WHEEL_R);
  add(createWheel({ r: WHEEL_R, w: 0.3, outward: side, kind: 'sprocket', hubR: 0.13, dimples: 6 }, mats), -END_U, END_Y, WHEEL_R);
  for (const u of ROLLER_U) {
    add(createWheel({ r: ROLLER_R, w: 0.22, outward: side, kind: 'roller', hubR: 0.055 }, mats), u, ROLLER_Y, ROLLER_R);
  }

  return {
    group,
    /** speed — линейная скорость гусеницы в единицах модели (м/с), + = вперёд. */
    update(speed, dt) {
      // Рисунок едет вдоль ленты (ось V): 1.0 = один период (TILE_LEN). Колёса крутятся на скорость/радиус.
      const off = (((tex.offset.y + (speed * dt) / TILE_LEN) % 1) + 1) % 1;
      tex.offset.y = off;
      bump.offset.y = off;
      for (const w of wheels) w.node.rotation.x -= (speed * dt) / w.r;
    },
  };
}

// ═════════════════════════════ 7½. ОРУДИЕ ═════════════════════════════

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


// ═════════════════════════════ 8. СБОРКА ТАНКА ═════════════════════════════

/** Тело вращения вокруг вертикальной оси Y: profile — пары [радиус, высота от основания]. */
function latheY(profile, segments = 32) {
  const geo = new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(Math.max(0, r), y)), segments);
  ensureOutward(geo);
  return geo;
}

/**
 * Если треугольники намотаны «внутрь» (нормали смотрят в объём), разворачивает ВСЕ — по знаку объёма
 * замкнутой поверхности. Так лофт можно собирать, не выверяя порядок вершин вручную.
 */
function ensureOutward(geo) {
  const idx = geo.index ? geo.index.array : null;
  const p = geo.attributes.position.array;
  const triCount = idx ? idx.length / 3 : p.length / 9;
  const vert = (t, k) => {
    const vi = idx ? idx[t * 3 + k] : t * 3 + k;
    return vi * 3;
  };
  let vol = 0;
  for (let t = 0; t < triCount; t++) {
    const a = vert(t, 0), b = vert(t, 1), c = vert(t, 2);
    const ax = p[a], ay = p[a + 1], az = p[a + 2];
    const bx = p[b], by = p[b + 1], bz = p[b + 2];
    const cx = p[c], cy = p[c + 1], cz = p[c + 2];
    vol += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  if (vol >= 0) return;
  if (idx) {
    // индексированная геометрия (латэ): разворачиваем обход треугольников, вершины не трогаем
    for (let t = 0; t < triCount; t++) {
      const j = t * 3;
      const tmp = idx[j + 1];
      idx[j + 1] = idx[j + 2];
      idx[j + 2] = tmp;
    }
    geo.index.needsUpdate = true;
  } else {
    for (let i = 0; i < p.length; i += 9) {
      for (let k = 0; k < 3; k++) {
        const tmp = p[i + 3 + k];
        p[i + 3 + k] = p[i + 6 + k];
        p[i + 6 + k] = tmp;
      }
    }
    geo.attributes.position.needsUpdate = true;
  }
}

/**
 * UV «по метрике» для геометрии без развёртки (лофт): каждому треугольнику — проекция на плоскость,
 * перпендикулярную его главной оси. Процедурная текстура брони ложится ровно, без растяжения.
 */
function addMetricUV(geo, scale = 0.75) {
  const p = geo.attributes.position;
  const uv = new Float32Array(p.count * 2);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const ab = new THREE.Vector3(), ac = new THREE.Vector3(), n = new THREE.Vector3();
  for (let i = 0; i < p.count; i += 3) {
    a.fromBufferAttribute(p, i); b.fromBufferAttribute(p, i + 1); c.fromBufferAttribute(p, i + 2);
    ab.subVectors(b, a); ac.subVectors(c, a); n.crossVectors(ab, ac);
    const ax = Math.abs(n.x), ay = Math.abs(n.y), az = Math.abs(n.z);
    const tri = [a, b, c];
    for (let k = 0; k < 3; k++) {
      const v = tri[k];
      let u, w;
      if (ay >= ax && ay >= az) { u = v.x; w = v.z; } // палуба и днище — вид сверху
      else if (ax >= az) { u = v.z; w = v.y; } // борта — вид сбоку
      else { u = v.x; w = v.y; } // лоб и корма — вид спереди
      uv[(i + k) * 2] = u * scale;
      uv[(i + k) * 2 + 1] = w * scale;
    }
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
}

/**
 * Лофт корпуса по поперечным сечениям. rings — [{f, Wlow, yBot, yMid, Wtop, yTop}] от носа к корме:
 *   (Wlow, yBot) — низ вертикального борта, (Wlow, yMid) — его верх,
 *   (Wtop, yTop) — кромка палубы (наклонный верхний бортовой лист между ними), верх — палуба.
 * Сечение — 6 точек: правый борт вверх → палуба → левый борт вниз → днище.
 * Так получаются вертикальные борта внизу, скошенные верхние листы, наклонный нос и наклонная корма
 * ОДНИМ куском. План (ширина HULL_W, длина HULL_L) задаётся крайними сечениями.
 */
function loftRings(rings) {
  const pos = [];
  const ringPts = (R) => [
    [R.Wlow, R.yBot], [R.Wlow, R.yMid], [R.Wtop, R.yTop],
    [-R.Wtop, R.yTop], [-R.Wlow, R.yMid], [-R.Wlow, R.yBot],
  ];
  for (let i = 0; i < rings.length - 1; i++) {
    const A = rings[i], B = rings[i + 1];
    const pa = ringPts(A), pb = ringPts(B);
    for (let k = 0; k < pa.length; k++) {
      const k2 = (k + 1) % pa.length;
      const a0 = [pa[k][0], pa[k][1], -A.f];
      const a1 = [pa[k2][0], pa[k2][1], -A.f];
      const b0 = [pb[k][0], pb[k][1], -B.f];
      const b1 = [pb[k2][0], pb[k2][1], -B.f];
      pos.push(...a0, ...b0, ...b1, ...a0, ...b1, ...a1);
    }
  }
  // торцы — веером от центра сечения (оба крайних сечения почти вырождены, это тонкие кромки)
  // Торцы — веером от центра сечения. У переднего и кормового сечения обход РАЗНЫЙ: одинаковый обход дал бы
  // на одном из торцов нормаль внутрь (так и была открыта корма в задаче 20).
  for (let e = 0; e < 2; e++) {
    const R = e === 0 ? rings[0] : rings[rings.length - 1];
    const pts = ringPts(R);
    const cx = pts.reduce((s, q) => s + q[0], 0) / pts.length;
    const cy = pts.reduce((s, q) => s + q[1], 0) / pts.length;
    for (let k = 0; k < pts.length; k++) {
      const k2 = (k + 1) % pts.length;
      if (e === 0) pos.push(cx, cy, -R.f, pts[k][0], pts[k][1], -R.f, pts[k2][0], pts[k2][1], -R.f);
      else pos.push(cx, cy, -R.f, pts[k2][0], pts[k2][1], -R.f, pts[k][0], pts[k][1], -R.f);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  ensureOutward(geo);
  geo.computeVertexNormals();
  addMetricUV(geo, 0.75);
  return geo;
}

// ───────────────────────── текстурные карты брони ─────────────────────────

/**
 * Броня: мелкое зерно + редкие царапины-потёртости. Приём тот же, что у текстур ленты (canvas + mulberry32):
 * карта цвета почти белая и УМНОЖАЕТСЯ на цвет материала из конфига — палитра остаётся прежней, меняется
 * только поверхность. Вторая карта — та же крупа в сером для рельефа (мелкие блики на гранях).
 */
function makeArmorTextures() {
  const S = 256;
  const mk = () => {
    const c = document.createElement('canvas');
    c.width = c.height = S;
    return c;
  };
  const colC = mk(), bumpC = mk();
  const cx = colC.getContext('2d'), bx = bumpC.getContext('2d');
  const rnd = mulberry32(1979);
  cx.fillStyle = '#e9e9e9';
  cx.fillRect(0, 0, S, S);
  bx.fillStyle = '#808080';
  bx.fillRect(0, 0, S, S);

  // зерно: мелкая крупа по всей поверхности (двумя проходами — крупная и совсем мелкая)
  const img = cx.getImageData(0, 0, S, S);
  const bimg = bx.getImageData(0, 0, S, S);
  for (let i = 0; i < S * S; i++) {
    const n = (rnd() - 0.5) * 26 + (rnd() - 0.5) * 12;
    img.data[i * 4] += n;
    img.data[i * 4 + 1] += n;
    img.data[i * 4 + 2] += n * 0.85;
    const bb = 128 + (rnd() - 0.5) * 84;
    bimg.data[i * 4] = bimg.data[i * 4 + 1] = bimg.data[i * 4 + 2] = bb;
  }
  cx.putImageData(img, 0, 0);
  bx.putImageData(bimg, 0, 0);

  // редкие царапины: светлая волосяная линия + тёмный след под ней (потёртость до металла)
  for (let i = 0; i < 16; i++) {
    const x = rnd() * S, y = rnd() * S;
    const len = 10 + rnd() * 46, ang = rnd() * Math.PI * 2;
    const dx = Math.cos(ang) * len, dy = Math.sin(ang) * len;
    cx.strokeStyle = `rgba(245,244,232,${0.08 + rnd() * 0.16})`;
    cx.lineWidth = 0.6 + rnd() * 1.1;
    cx.beginPath();
    cx.moveTo(x, y);
    cx.lineTo(x + dx, y + dy);
    cx.stroke();
    cx.strokeStyle = `rgba(70,72,64,${0.06 + rnd() * 0.12})`;
    cx.lineWidth = 0.6 + rnd() * 0.8;
    cx.beginPath();
    cx.moveTo(x + 1.4, y + 1.4);
    cx.lineTo(x + dx + 1.4, y + dy + 1.4);
    cx.stroke();
  }
  // редкие тёмные пятна запылённости
  for (let i = 0; i < 10; i++) {
    const x = rnd() * S, y = rnd() * S, r = 8 + rnd() * 26;
    const g = cx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `rgba(120,122,108,${0.05 + rnd() * 0.08})`);
    g.addColorStop(1, 'rgba(120,122,108,0)');
    cx.fillStyle = g;
    cx.beginPath();
    cx.arc(x, y, r, 0, Math.PI * 2);
    cx.fill();
  }
  const mkTex = (canvas) => {
    const t = new THREE.CanvasTexture(canvas);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 4;
    return t;
  };
  return { map: mkTex(colC), bump: mkTex(bumpC) };
}

/**
 * Маска орудия: простое тело вращения вдоль оси ствола, продолжает лоб купола и уходит в него.
 * Никаких накладных пластин и мелких деталей — только объём, из которого выходит ствол.
 */
function createMantlet(mats) {
  const profile = [
    [0.0, -0.30], [0.10, -0.30], [0.19, -0.22], [0.222, -0.12], [0.228, -0.02],
    [0.212, 0.06], [0.175, 0.13], [0.128, 0.17], [0.115, 0.19], [0.0, 0.19],
  ];
  const geo = latheAlongForward(profile, 24);
  ensureOutward(geo);
  return mesh(geo, mats.turret, 0, 0, 0, 'Mantlet');
}

/**
 * Кожух прицела наводчика: минимальная коробка с линзой впереди. Линза и узел Sight стоят на прежних местах
 * (Sight — в 0.024 м за линзой), поэтому снайперская камера едет туда же, что и раньше.
 */
function createSightHead(mats) {
  const g = new THREE.Group();
  g.name = 'SightHeadGroup';
  g.add(mesh(new THREE.BoxGeometry(0.18, 0.18, 0.28), mats.hullDark, 0, 0.06, -0.08, 'SightHood'));
  g.add(mesh(cylinderAlongZ(0.058, 0.058, 0.024, 16), mats.glass, 0, 0.08, -0.216, 'SightLens'));
  return g;
}

// ───────────────────────── сам танк ─────────────────────────

/**
 * МИНИМАЛИЗМ: только крупные читаемые объёмы — корпус с наклонными листами, гладкий купол башни, башенка,
 * два люка, гладкий ствол с манлетом и прежним дульным тормозом, ходовая с «тарельчатыми» катками,
 * две плоские полки-крылья, две выхлопные трубы и две тёмные панели воздухозаборов. Ничего навесного.
 * План корпуса и колея — прежние: от них зависят круги столкновений в tankConfig.
 * @param {{scale?: number, hullColor?: number, turretColor?: number}} visual — берётся из конфига танка
 * @returns {TankRig}
 */
export function createPlaceholderTankModel(visual = {}) {
  const v = { scale: 1, hullColor: ARMOR_COLOR, turretColor: ARMOR_COLOR, ...visual };

  // ── иерархия (имена узлов — контракт с tank.js) ──
  const rootTankGroup = new THREE.Group();
  rootTankGroup.name = 'rootTankGroup';

  const tracksAndWheelsGroup = new THREE.Group(); // гусеницы всегда на земле
  tracksAndWheelsGroup.name = 'tracksAndWheelsGroup';
  tracksAndWheelsGroup.scale.setScalar(v.scale);

  const hullGroup = new THREE.Group(); // наклоняется; начало координат — на земле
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

  // Броня: одно оливковое семейство — корпус, башня и их тёмный вариант. Никаких светлых акцентов.
  const armorTex = makeArmorTextures();
  const hullMap = armorTex.map.clone(), hullBump = armorTex.bump.clone();
  for (const t of [hullMap, hullBump]) { t.needsUpdate = true; t.repeat.set(0.9, 0.9); }
  const turretMap = armorTex.map.clone(), turretBump = armorTex.bump.clone();
  for (const t of [turretMap, turretBump]) { t.needsUpdate = true; t.repeat.set(1.6, 1); }
  const armorOpts = (map, bumpMap) => ({ map, bumpMap, bumpScale: 0.45, roughness: 0.8, metalness: 0.15 });

  const hullColor = new THREE.Color(v.hullColor);
  const mats = {
    hull: standardMat(v.hullColor, armorOpts(hullMap, hullBump)),
    hullDark: standardMat(hullColor.clone().multiplyScalar(0.79), armorOpts(hullMap, hullBump)), // тёмный тон того же семейства
    turret: standardMat(v.turretColor, armorOpts(turretMap, turretBump)),
    gun: standardMat(0x3a3f33, { metalness: 0.3, roughness: 0.6, flatShading: true }),
    metal: standardMat(0x2a2d26, { metalness: 0.3, roughness: 0.65, flatShading: true }), // выхлоп
    grill: standardMat(0x23281c, { metalness: 0.35, roughness: 0.8 }), // плоские панели воздухозаборов
    glass: standardMat(0x07090a, { roughness: 0.2, metalness: 0.6 }), // линза прицела и дульное отверстие
    // колёса: три приглушённых тона одного семейства + тёмные углубления
    rim: standardMat(0x4d5541, { flatShading: true, metalness: 0.2, roughness: 0.62 }), // обод — на полтона светлее диска
    disc: standardMat(0x424b35, { flatShading: true, metalness: 0.2, roughness: 0.7 }), // тарелка — в тон корпусу
    hub: standardMat(0x47503a, { flatShading: true, metalness: 0.2, roughness: 0.66 }), // ступица — средний тон
    recess: standardMat(0x2e3428, { flatShading: true, metalness: 0.15, roughness: 0.85 }), // углубления — темнее диска
  };

  // ─────────── гусеницы и колёса (не наклоняются) ───────────
  const beltTextures = makeBeltTextures();
  const trackL = createTrack(-1, mats, beltTextures);
  const trackR = createTrack(1, mats, beltTextures);
  tracksAndWheelsGroup.add(trackL.group, trackR.group);

  // ─────────── корпус ───────────
  // Сечения от носа к корме: вертикальный борт до SIDE_KNEE, выше — скошенный верхний лист до кромки палубы.
  // Кормовое сечение доходит ДО ДНИЩА (yBot = BELLY): кормовой лист замкнут до низа, поперечной полосы и щели нет,
  // а днище непрерывно от носа до кормы на одной высоте.
  const hullRings = [
    { f: NOSE_F, Wlow: HULL_W / 2, yBot: BELLY, yMid: BELLY + 0.02, Wtop: HULL_W / 2 - 0.04, yTop: BELLY + 0.04 },
    { f: GLACIS_BOT_F, Wlow: HULL_W / 2, yBot: BELLY, yMid: GLACIS_BOT_Y, Wtop: 1.04, yTop: GLACIS_BOT_Y },
    { f: GLACIS_TOP_F, Wlow: HULL_W / 2, yBot: BELLY, yMid: SIDE_KNEE, Wtop: DECK_HALF_W, yTop: DECK },
    { f: -1.55, Wlow: HULL_W / 2, yBot: BELLY, yMid: SIDE_KNEE, Wtop: DECK_HALF_W, yTop: DECK },
    { f: -TAIL_Z_IN, Wlow: HULL_W / 2 - 0.01, yBot: BELLY, yMid: SIDE_KNEE, Wtop: DECK_HALF_W, yTop: DECK },
    { f: -TAIL_Z_OUT, Wlow: HULL_W / 2 - 0.05, yBot: BELLY, yMid: BELLY + 0.04, Wtop: DECK_HALF_W - 0.01, yTop: TAIL_Y_BOT },
  ];
  hullGroup.add(mesh(loftRings(hullRings), mats.hull, 0, 0, 0, 'HullBody'));

  // Люк механика-водителя: простая плоская пластина на верхнем лобовом листе.
  {
    const t = 0.45; // положение по листу: 0 — низ, 1 — верх
    const f = GLACIS_BOT_F + (GLACIS_TOP_F - GLACIS_BOT_F) * t;
    const y = GLACIS_BOT_Y + (DECK - GLACIS_BOT_Y) * t;
    const ang = Math.atan2(DECK - GLACIS_BOT_Y, GLACIS_BOT_F - GLACIS_TOP_F); // наклон листа ≈ 25°
    const plate = box(0.56, 0.03, 0.46, mats.hullDark, -0.58, y + 0.012, -f, 'DriverHatch');
    plate.rotation.x = -ang;
    hullGroup.add(plate);
  }

  // Корма: две простые выхлопные трубы, выходят из плиты по её нормали (без фланцев и планок).
  {
    const pipes = [];
    for (const sx of [-1, 1]) {
      const y = 1.02, z = tailZAt(y);
      const geo = cylinderAlongZ(0.07, 0.07, 0.30, 14);
      geo.applyMatrix4(new THREE.Matrix4().makeRotationX(-TAIL_ANG)); // ось → нормаль листа
      geo.translate(sx * 0.6, y, z + 0.06);
      pipes.push(geo);
    }
    hullGroup.add(mesh(mergeGeometries(pipes), mats.metal, 0, 0, 0, 'Exhaust'));
  }

  // Палуба МТО: две плоские тёмные панели воздухозаборов вровень с палубой.
  for (const sx of [-1, 1]) {
    hullGroup.add(box(0.62, 0.02, 0.72, mats.grill, sx * 0.45, DECK - 0.008, 1.42, 'DeckIntake'));
  }

  // Опорное кольцо башни: совпадает по радиусу с юбкой купола — щели под башней нет.
  hullGroup.add(
    mesh(new THREE.CylinderGeometry(0.955, 0.9, RING_H + 0.01, 40), mats.hull, 0, DECK + RING_H / 2, TURRET_DZ, 'TurretRing')
  );

  // Полки-крылья: простые плоские, вровень с торцами гусениц (без отбортовки и брызговиков).
  {
    const fenderIn = HULL_W / 2 - FENDER_UNDERLAP;
    const fenderOut = TRACK_X + TRACK_W / 2;
    const fenderMidX = (fenderIn + fenderOut) / 2;
    for (const sx of [-1, 1]) {
      tracksAndWheelsGroup.add(
        box(fenderOut - fenderIn, FENDER_T, TRACK_L, mats.hull, sx * fenderMidX, FENDER_Y, 0, 'Fender')
      );
    }
  }

  // ─────────── башня ───────────
  turretGroup.position.set(0, RING_TOP, TURRET_DZ);
  const ROOF = TURRET_H;
  const TURRET_PROFILE = [
    [0.0, 0.0], [0.94, 0.0], [1.02, 0.03], [1.08, 0.1], [1.09, 0.2],
    [1.06, 0.29], [0.99, 0.37], [0.88, 0.44], [0.75, 0.5], [0.6, TURRET_H], [0.0, TURRET_H],
  ];
  {
    // Гладкий литой купол: тело вращения + сужение к носу (силуэт сверху — «капля», а не эллипс).
    const geo = latheY(TURRET_PROFILE, 56);
    const pos = geo.attributes.position;
    const rMax = 1.09;
    for (let i = 0; i < pos.count; i++) {
      const z = pos.getZ(i);
      if (z < 0) {
        const t = Math.min(1, -z / rMax);
        pos.setX(i, pos.getX(i) * (1 - 0.24 * Math.pow(t, 1.4)));
      }
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
    const dome = mesh(geo, mats.turret, 0, 0, 0, 'TurretBody');
    dome.scale.z = TURRET_SCALE_Z;
    turretGroup.add(dome);
    // юбка погона: кольцо под куполом, чтобы низ башни не висел в воздухе
    turretGroup.add(mesh(new THREE.CylinderGeometry(0.94, 0.93, 0.05, 40), mats.turret, 0, 0.015, 0, 'TurretSkirt'));
  }

  // Командирская башенка: простой купол с плоской крышкой (без пулемёта, щелей и ручек).
  {
    const cup = new THREE.Group();
    cup.name = 'Cupola';
    cup.add(mesh(latheY([[0.31, -0.05], [0.3, 0.0], [0.31, 0.03], [0.3, 0.07], [0.27, 0.105], [0.24, 0.13], [0.16, 0.145], [0.0, 0.15]], 28),
      mats.turret, 0, 0, 0, 'CupolaDome'));
    cup.add(mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.02, 26), mats.turret, 0, 0.158, 0, 'CupolaLid'));
    cup.position.set(-0.34, ROOF, 0.24);
    turretGroup.add(cup);
  }

  // Плоский люк наводчика на крыше (справа).
  turretGroup.add(mesh(new THREE.CylinderGeometry(0.26, 0.26, 0.07, 26), mats.turret, 0.34, ROOF + 0.005, 0.32, 'LoaderHatch'));

  // Прицел наводчика: минимальный кожух + линза. Узел Sight — на прежнем месте (0.024 м за линзой).
  {
    const head = createSightHead(mats);
    head.position.set(-0.44, ROOF, -0.34);
    turretGroup.add(head);
    const sight = new THREE.Object3D();
    sight.name = 'Sight';
    sight.position.set(-0.44, ROOF + 0.08, -0.34 - 0.24);
    turretGroup.add(sight);
  }

  // ─────────── орудие ───────────
  const pivotY = 0.26;
  const domeR = 1.086; // радиус профиля купола на высоте цапф
  gunGroup.position.set(0, pivotY, -domeR * TURRET_SCALE_Z + 0.05);
  gunGroup.add(createMantlet(mats)); // маска — не откатывается

  // Ствол: гладкая труба ОДНИМ сужением от казённика к дулу, прежний дульный тормоз. Без чехлов и эжектора.
  barrelGroup.add(mesh(cylinderAlongForward(0.075, 0.11, BARREL_L, 20), mats.gun, 0, 0, -BARREL_START, 'BarrelTube'));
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
    sight: turretGroup.getObjectByName('Sight'),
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
