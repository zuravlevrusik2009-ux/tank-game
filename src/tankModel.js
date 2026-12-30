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
const SKIRT_OFFSET = 0.012; // внешний край крыла вынесен за гусеницу на 12 мм: при крене корпуса её верх не режет полку

// ── корма ──
// Наклонный кормовой лист замыкается между предпоследним сечением (кромка палубы) и последним (низ листа).
// Все посадки на корме (выхлоп, крюки, фонари, планка) считаются от этого наклона, а не на глаз.
const TAIL_Z_IN = HULL_L / 2 - 0.17; // 1.93 — кромка палубы у кормы (z)
const TAIL_Z_OUT = HULL_L / 2 - 0.03; // 2.07 — низ наклонного кормового листа (z)
const TAIL_Y_TOP = DECK; // 1.42 — верх кормового листа
const TAIL_Y_BOT = BELLY + 0.3; // 0.72 — низ кормового листа (кромка «рубленого» торца)
const TAIL_ANG = Math.atan2(TAIL_Z_OUT - TAIL_Z_IN, TAIL_Y_TOP - TAIL_Y_BOT); // наклон листа от вертикали ≈ 11°
const TAIL_NY = Math.sin(TAIL_ANG); // нормаль листа (наружу-вверх)
const TAIL_NZ = Math.cos(TAIL_ANG);
/** z кормового листа на высоте y (лист наклонён между z = TAIL_Z_IN и z = TAIL_Z_OUT). */
const tailZAt = (y) => TAIL_Z_IN + (TAIL_Z_OUT - TAIL_Z_IN) * (TAIL_Y_TOP - y) / (TAIL_Y_TOP - TAIL_Y_BOT);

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

/** Отрезок-цилиндр между двумя точками (трос по борту). Геометрия в мировых координатах модели. */
function tubeBetween(a, b, r, segments = 8) {
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = dir.length();
  const geo = new THREE.CylinderGeometry(r, r, len, segments);
  geo.translate(0, len / 2, 0);
  geo.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize()));
  geo.translate(a.x, a.y, a.z);
  return geo;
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
function createWheel({ r, w, outward, hubR, kind = 'road' }, mats) {
  const g = new THREE.Group();
  const o = outward;
  if (kind === 'sprocket') {
    // ведущее колесо: тёмный гладкий венец (без зубьев) вместо резинового бандажа — визуально отличается от катков
    g.add(mesh(mergeGeometries([
      cylinderAlongX(r, r, w, 28),
      cylinderAlongX(r + 0.014, r + 0.014, w * 0.44, 28), // буртик венца
    ]), mats.sprocket, 0, 0, 0, 'Tyre'));
  } else {
    g.add(mesh(cylinderAlongX(r, r, w, 28), mats.tyre, 0, 0, 0, 'Tyre'));
  }

  const discW = w + 0.04; // диск шире бандажа: по 2 см выступает с каждой стороны
  const discR = r * 0.74;
  // диск — тёмный, в цвет корпуса: раньше светлые диски читались игрушечными «монетами»
  g.add(mesh(cylinderAlongX(discR, discR, discW, 24), mats.hubDisc, 0, 0, 0, 'Hub'));
  // светлым остаётся только ступица: бобышка + шестигранный колпак (и болты у ведущего колеса)
  const cap = [
    cylinderAlongX(hubR, hubR, 0.09, 16).translate(o * (discW / 2 + 0.01), 0, 0),
    cylinderAlongX(hubR * 0.5, hubR * 0.5, 0.04, 6).translate(o * (discW / 2 + 0.065), 0, 0),
  ];
  if (kind === 'sprocket') {
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      cap.push(cylinderAlongX(0.016, 0.016, 0.028, 6)
        .translate(o * (discW / 2 + 0.02), Math.cos(a) * hubR * 1.5, Math.sin(a) * hubR * 1.5));
    }
  }
  g.add(mesh(mergeGeometries(cap), mats.hub, 0, 0, 0, 'HubCap'));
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
  // ведущее (заднее) — со своим тёмным венцом и ступицей с болтами
  add(createWheel({ r: WHEEL_R, w: 0.3, outward: side, hubR: 0.125, kind: 'sprocket' }, mats), -END_U, END_Y, WHEEL_R);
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
 * Командирская башенка: основание-кольцо, низкий литой купол, кольцо люка с ручкой и смотровые щели
 * по кольцу. Локальный y = 0 — крыша башни.
 */
function createCupola(mats) {
  const g = new THREE.Group();
  g.name = 'CupolaGroup';
  const dome = latheY([[0.3, 0.0], [0.31, 0.03], [0.3, 0.07], [0.27, 0.105], [0.24, 0.13], [0.16, 0.145], [0.0, 0.15]], 28);
  g.add(mesh(dome, mats.turret, 0, 0, 0, 'CupolaDome'));
  g.add(mesh(new THREE.CylinderGeometry(0.205, 0.215, 0.035, 24), mats.hullDark, 0, 0.165, 0, 'CupolaRing')); // кольцо люка
  g.add(mesh(new THREE.CylinderGeometry(0.17, 0.17, 0.02, 20), mats.hullDark, 0, 0.192, 0, 'CupolaLid'));
  g.add(mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.17, 8).rotateZ(Math.PI / 2), mats.metal, 0, 0.215, 0, 'CupolaHandle'));
  // смотровые щели по кольцу (6 штук)
  const slits = [];
  const rho = 0.3 * Math.cos(Math.PI / 12) + 0.004;
  for (let k = 0; k < 6; k++) {
    slits.push(new THREE.BoxGeometry(0.075, 0.032, 0.018).translate(0, 0, rho).rotateY((k * Math.PI) / 3).translate(0, 0.06, 0));
  }
  g.add(mesh(mergeGeometries(slits), mats.glass, 0, 0, 0, 'CupolaSlits'));
  return g;
}

/**
 * Круглая бронированная фара в защитной рамке с решёткой перед линзой. Локальная ось +Z смотрит наружу
 * от брони, z = 0 — плоскость крепления. Стоит на левом переднем крыле.
 */
function createHeadlight(mats) {
  const g = new THREE.Group();
  g.name = 'Headlight';
  const S = 0.3; // сторона рамки
  const W = 0.025; // толщина стенки рамки
  const H = 0.085; // высота рамки над плитой
  g.add(
    mesh(
      mergeGeometries([
        new THREE.BoxGeometry(S, S, 0.03).translate(0, 0, 0.015), // плита основания
        new THREE.BoxGeometry(S, W, H).translate(0, S / 2 - W / 2, 0.03 + H / 2),
        new THREE.BoxGeometry(S, W, H).translate(0, -(S / 2 - W / 2), 0.03 + H / 2),
        new THREE.BoxGeometry(W, S - 2 * W, H).translate(S / 2 - W / 2, 0, 0.03 + H / 2),
        new THREE.BoxGeometry(W, S - 2 * W, H).translate(-(S / 2 - W / 2), 0, 0.03 + H / 2),
      ]),
      mats.hullDark,
      0, 0, 0, 'HeadlightFrame'
    )
  );
  g.add(mesh(cylinderAlongZ(0.1, 0.1, 0.1, 20), mats.metal, 0, 0, 0.08, 'HeadlightHousing')); // корпус фары
  g.add(mesh(cylinderAlongZ(0.075, 0.075, 0.02, 20), mats.lens, 0, 0, 0.13, 'HeadlightLens')); // линза
  // защитная решётка: три прута перед линзой
  const bars = [];
  for (const dy of [-0.055, 0, 0.055]) bars.push(new THREE.BoxGeometry(0.017, 0.017, 0.02).translate(0, dy, 0.152));
  for (const dy of [-0.02, 0.02]) bars.push(new THREE.BoxGeometry(0.02, 0.16, 0.018).translate(0, 0, 0.158).translate(0, 0, 0));
  g.add(mesh(mergeGeometries(bars), mats.metal, 0, 0, 0, 'HeadlightGuard'));
  return g;
}

// ═════════════════════════════ 8. СБОРКА ТАНКА ═════════════════════════════

// ───────────────────────── вспомогательное: тела вращения и лофт ─────────────────────────

/** Тело вращения вокруг вертикальной оси Y: profile — пары [радиус, высота от основания]. */
function latheY(profile, segments = 32) {
  return new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(Math.max(0, r), y)), segments);
}

/**
 * Если треугольники намотаны «внутрь» (нормали смотрят в объём), разворачивает ВСЕ — по знаку объёма
 * замкнутой поверхности. Так лофт можно собирать, не выверяя порядок вершин вручную.
 */
function ensureOutward(geo) {
  const p = geo.attributes.position.array;
  let vol = 0;
  for (let i = 0; i < p.length; i += 9) {
    const ax = p[i], ay = p[i + 1], az = p[i + 2];
    const bx = p[i + 3], by = p[i + 4], bz = p[i + 5];
    const cx = p[i + 6], cy = p[i + 7], cz = p[i + 8];
    vol += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  if (vol < 0) {
    for (let i = 0; i < p.length; i += 9) {
      for (let k = 0; k < 3; k++) {
        const t = p[i + 3 + k];
        p[i + 3 + k] = p[i + 6 + k];
        p[i + 6 + k] = t;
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
  for (const R of [rings[0], rings[rings.length - 1]]) {
    const pts = ringPts(R);
    const cx = pts.reduce((s, q) => s + q[0], 0) / pts.length;
    const cy = pts.reduce((s, q) => s + q[1], 0) / pts.length;
    for (let k = 0; k < pts.length; k++) {
      const k2 = (k + 1) % pts.length;
      pos.push(cx, cy, -R.f, pts[k][0], pts[k][1], -R.f, pts[k2][0], pts[k2][1], -R.f);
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

// ───────────────────────── мелкие детали ─────────────────────────

/** Решётка МТО: тёмная утопленная плита, светлые тонкие планки поверх и рамка по краю. */
function createGrille(mats, w = 0.6, d = 0.72, n = 7) {
  const g = new THREE.Group();
  g.name = 'EngineGrille';
  g.add(mesh(new THREE.BoxGeometry(w, 0.02, d).translate(0, 0.012, 0), mats.grill, 0, 0, 0, 'GrilleBase'));
  const slats = [];
  for (let i = 0; i < n; i++) {
    const z = -d / 2 + (d * (i + 0.5)) / n;
    slats.push(new THREE.BoxGeometry(w - 0.07, 0.016, (d / n) * 0.52).translate(0, 0.03, z));
  }
  g.add(mesh(mergeGeometries(slats), mats.hullDark, 0, 0, 0, 'GrilleSlats'));
  const frame = [
    new THREE.BoxGeometry(w, 0.03, 0.035).translate(0, 0.026, -d / 2 + 0.018),
    new THREE.BoxGeometry(w, 0.03, 0.035).translate(0, 0.026, d / 2 - 0.018),
    new THREE.BoxGeometry(0.035, 0.03, d).translate(-w / 2 + 0.018, 0.026, 0),
    new THREE.BoxGeometry(0.035, 0.03, d).translate(w / 2 - 0.018, 0.026, 0),
  ];
  g.add(mesh(mergeGeometries(frame), mats.hull, 0, 0, 0, 'GrilleFrame'));
  return g;
}

/** Круглая крышка люка/заливной горловины на палубе: диск с буртиком и ручкой. */
function createRoundCap(mats, r = 0.16, h = 0.035) {
  const g = new THREE.Group();
  g.name = 'RoundCap';
  g.add(mesh(mergeGeometries([
    new THREE.CylinderGeometry(r, r, h, 22).translate(0, h / 2, 0),
    new THREE.CylinderGeometry(r * 0.55, r * 0.55, h + 0.014, 16).translate(0, h / 2 + 0.004, 0),
  ]), mats.hullDark, 0, 0, 0, 'CapBody'));
  g.add(mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.14, 8).rotateZ(Math.PI / 2), mats.metal, 0, h + 0.03, 0, 'CapHandle'));
  return g;
}

/** Короб (ЗИП или снаряжение): корпус, крышка с отбортовкой и два замка. */
function createStowageBox(mats, w = 0.3, h = 0.22, d = 0.44) {
  const g = new THREE.Group();
  g.name = 'StowageBox';
  g.add(mesh(new THREE.BoxGeometry(w, h, d), mats.hullDark, 0, h / 2, 0, 'BoxBody'));
  g.add(mesh(mergeGeometries([
    new THREE.BoxGeometry(w + 0.03, 0.035, d + 0.03).translate(0, h + 0.014, 0),
    new THREE.BoxGeometry(0.05, 0.05, 0.03).translate(-w * 0.25, h - 0.01, d / 2 + 0.006),
    new THREE.BoxGeometry(0.05, 0.05, 0.03).translate(w * 0.25, h - 0.01, d / 2 + 0.006),
  ]), mats.hull, 0, 0, 0, 'BoxLid'));
  return g;
}

/**
 * Труба дымового гранатомёта: три трубки в ряд на опорной плите, наклонены вперёд-вверх.
 * Группа ставится так, чтобы её локальная +Z смотрела ВНУТРЬ купола (то есть по нормали к броне) —
 * тогда плита лежит на куполе заподлицо. Блок труб развёрнут в группе на tubeYaw: трубы смотрят
 * вперёд-наружу под заданным углом, а плита при этом остаётся на броне, а не висит клином.
 */
function createSmokeCluster(mats, tubeYaw = 0) {
  const g = new THREE.Group();
  g.name = 'SmokeCluster';
  // опорная плита: 1 см выступает из брони, остальное уходит внутрь купола (щели по кромке нет)
  g.add(mesh(new THREE.BoxGeometry(0.34, 0.13, 0.14), mats.hullDark, 0, 0, 0.05, 'SmokeBase'));
  const tubes = [];
  for (let i = 0; i < 3; i++) {
    const x = (i - 1) * 0.13;
    tubes.push(
      new THREE.CylinderGeometry(0.048, 0.048, 0.3, 12).rotateX(Math.PI / 2).translate(x, 0, -0.13),
      new THREE.CylinderGeometry(0.058, 0.058, 0.05, 12).rotateX(Math.PI / 2).translate(x, 0, -0.27)
    );
  }
  const bank = mesh(mergeGeometries(tubes), mats.metal, 0, 0, 0, 'SmokeTubes');
  bank.rotation.y = tubeYaw;
  g.add(bank);
  g.rotation.x = -0.42; // наклон вперёд-вверх (трубы уже смотрят в −Z)
  return g;
}

/** Зенитный пулемёт: турель, коробка-приёмник, тонкий ствол. Смотрит вперёд-вверх на фиксированном угле. */
function createAAMG(mats) {
  const g = new THREE.Group();
  g.name = 'AAMG';
  g.add(mesh(new THREE.CylinderGeometry(0.085, 0.1, 0.04, 14).translate(0, 0.02, 0), mats.hullDark, 0, 0, 0, 'AATurret'));
  g.add(mesh(new THREE.CylinderGeometry(0.032, 0.032, 0.13, 10).translate(0, 0.1, 0), mats.metal, 0, 0, 0, 'AAPost'));
  const gun = new THREE.Group();
  gun.name = 'AAGun';
  gun.add(mesh(new THREE.BoxGeometry(0.075, 0.1, 0.3), mats.metal, 0, 0, 0.01, 'AAReceiver'));
  gun.add(mesh(new THREE.CylinderGeometry(0.013, 0.016, 0.62, 8).rotateX(Math.PI / 2).translate(0, 0.008, -0.46), mats.metal, 0, 0, 0, 'AABarrel'));
  gun.add(mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.16, 8).rotateX(Math.PI / 2).translate(0, 0.008, -0.4), mats.gun, 0, 0, 0, 'AAJacket'));
  gun.add(mesh(new THREE.BoxGeometry(0.05, 0.12, 0.07), mats.hullDark, 0, -0.09, 0.05, 'AAGrip'));
  gun.position.set(0, 0.16, 0);
  gun.rotation.x = 0.24; // ствол вверх на ~14°, вперёд
  g.add(gun);
  return g;
}

/** Головка прицела наводчика: корпус, козырёк и линза вперёд. В линзу ставится узел Sight. */
function createSightHead(mats) {
  const g = new THREE.Group();
  g.name = 'SightHeadGroup';
  g.add(mesh(new THREE.BoxGeometry(0.22, 0.16, 0.3), mats.hullDark, 0, 0.08, 0, 'SightHead'));
  g.add(mesh(new THREE.BoxGeometry(0.26, 0.035, 0.1), mats.hullDark, 0, 0.17, -0.09, 'SightHood'));
  g.add(mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.09, 16).rotateX(Math.PI / 2).translate(0, 0.08, -0.17), mats.metal, 0, 0, 0, 'SightBarrel'));
  g.add(mesh(cylinderAlongZ(0.058, 0.058, 0.024, 16), mats.glass, 0, 0.08, -0.216, 'SightLens'));
  g.add(mesh(new THREE.BoxGeometry(0.05, 0.1, 0.04), mats.metal, 0, 0.02, -0.12, 'SightArm'));
  return g;
}

/** Буксирный крюк: плита на броне и U-образная скоба. Локальный +Z — наружу от брони. */
function createTowHook(mats) {
  const g = new THREE.Group();
  g.name = 'TowHook';
  g.add(mesh(new THREE.BoxGeometry(0.26, 0.2, 0.06), mats.hullDark, 0, 0, 0.03, 'HookPlate'));
  g.add(mesh(mergeGeometries([
    new THREE.BoxGeometry(0.06, 0.2, 0.05).translate(-0.1, 0, 0.13),
    new THREE.BoxGeometry(0.06, 0.2, 0.05).translate(0.1, 0, 0.13),
    new THREE.BoxGeometry(0.26, 0.06, 0.05).translate(0, 0.07, 0.13),
    new THREE.BoxGeometry(0.26, 0.06, 0.05).translate(0, -0.07, 0.13),
  ]), mats.metal, 0, 0, 0, 'HookLoop'));
  return g;
}

/** Люк механика-водителя на верхнем лобовом листе: плита люка (эллипс) и два перископа. */
function createDriverHatch(mats) {
  const g = new THREE.Group();
  g.name = 'DriverHatch';
  g.add(mesh(new THREE.CylinderGeometry(0.26, 0.26, 0.05, 20).scale(1, 1, 0.82), mats.hullDark, 0, 0.02, 0, 'HatchPlate'));
  g.add(mesh(new THREE.BoxGeometry(0.1, 0.03, 0.05).translate(0, 0.05, 0.02), mats.metal, 0, 0, 0, 'HatchHandle'));
  const per = [];
  for (const dx of [-0.17, 0.17]) per.push(new THREE.BoxGeometry(0.16, 0.07, 0.09).translate(dx, 0.05, -0.24));
  g.add(mesh(mergeGeometries(per), mats.hullDark, 0, 0, 0, 'Periscopes'));
  return g;
}

/** Округлая литая маска орудия: тело вращения вдоль оси ствола, центр — на цапфах. */
function createMantlet(mats) {
  // Профиль уменьшен (макс. радиус 0.262 → 0.235), чтобы маска не читалась плоской пластиной на куполе,
  // и весь меш утоплен на 0.06 м глубже в купол — кромка сливается с бронёй башни.
  const profile = [
    [0.09, -0.34], [0.17, -0.26], [0.215, -0.16], [0.235, -0.05], [0.229, 0.05],
    [0.202, 0.13], [0.157, 0.19], [0.117, 0.23], [0.09, 0.245],
  ];
  const m = mesh(latheAlongForward(profile, 24), mats.turret, 0, 0, 0, 'Mantlet');
  m.position.z = 0.06; // глубже в купол (пивот gunGroup и ствол не двигаются)
  return m;
}

// ───────────────────────── сам танк ─────────────────────────

/**
 * Процедурная модель советского среднего танка (ранний T-54/55 по духу): приземистый корпус с наклонным
 * нижним носовым листом, отдельным верхним лобовым листом, вертикальными бортами внизу и скошенными
 * верхними бортовыми листами; литая башня-купол (тело вращения, вытянутое вдоль оси). План корпуса
 * и колея — прежние: от них зависят круги столкновений в tankConfig.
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

  // Броня: оливковая палитра из конфига + процедурное зерно и потёртости. roughness 0.8 / metalness 0.15 —
  // матовый катаный металл (лента и колёса живут на своих материалах и не тронуты).
  const armorTex = makeArmorTextures();
  const hullMap = armorTex.map.clone(), hullBump = armorTex.bump.clone();
  for (const t of [hullMap, hullBump]) { t.needsUpdate = true; t.repeat.set(0.9, 0.9); }
  const turretMap = armorTex.map.clone(), turretBump = armorTex.bump.clone();
  for (const t of [turretMap, turretBump]) { t.needsUpdate = true; t.repeat.set(1.6, 1); }
  const armorOpts = (map, bumpMap) => ({ map, bumpMap, bumpScale: 0.45, roughness: 0.8, metalness: 0.15 });

  const hullColor = new THREE.Color(v.hullColor);
  const mats = {
    hull: standardMat(v.hullColor, armorOpts(hullMap, hullBump)),
    hullDark: standardMat(hullColor.clone().multiplyScalar(0.79), armorOpts(hullMap, hullBump)), // «ванна» и кронштейны
    turret: standardMat(v.turretColor, armorOpts(turretMap, turretBump)),
    metal: standardMat(0x2a2d26, { metalness: 0.3, roughness: 0.6, flatShading: true }),
    gun: standardMat(0x3a3f33, { metalness: 0.35, roughness: 0.55, flatShading: true }),
    // гусеницы и колёса
    tyre: standardMat(0x121311, { roughness: 0.98 }), // резиновые бандажи — самые тёмные детали
    steel: standardMat(0x5b5f55, { metalness: 0.55, roughness: 0.45 }),
    hubDisc: standardMat(0x49523c, { flatShading: true, metalness: 0.3, roughness: 0.6 }), // диск катка — в семью корпуса
    hub: standardMat(0x7b7f6b, { flatShading: true, metalness: 0.35, roughness: 0.5 }), // светлая ступица/болты — малый акцент
    sprocket: standardMat(0x33372c, { flatShading: true, metalness: 0.5, roughness: 0.55 }), // гладкий венец ведущего колеса
    // детали силуэта
    spare: standardMat(0x2d2f29, { metalness: 0.65, roughness: 0.5, flatShading: true }),
    grill: standardMat(0x23281c, { metalness: 0.45, roughness: 0.75 }), // плита решёток МТО (не «чёрная наклейка»)
    lens: standardMat(0xe6e0b5, { roughness: 0.25, metalness: 0.2, emissive: 0x3d3a22, flatShading: true }),
    glass: standardMat(0x07090a, { roughness: 0.2, metalness: 0.6 }),
  };

  // ─────────── гусеницы и колёса (не наклоняются) ───────────
  const beltTextures = makeBeltTextures();
  const trackL = createTrack(-1, mats, beltTextures);
  const trackR = createTrack(1, mats, beltTextures);
  tracksAndWheelsGroup.add(trackL.group, trackR.group);

  // ─────────── корпус ───────────
  // Сечения от носа к корме. Вертикальный борт до SIDE_KNEE, выше — скошенный верхний бортовой лист
  // до кромки палубы (DECK_HALF_W). Нос и корма сходятся почти в кромку: между сечениями получаются
  // наклонный нижний носовой лист и наклонный кормовой лист.
  const hullRings = [
    { f: NOSE_F, Wlow: HULL_W / 2, yBot: BELLY, yMid: BELLY + 0.02, Wtop: HULL_W / 2 - 0.04, yTop: BELLY + 0.04 },
    { f: GLACIS_BOT_F, Wlow: HULL_W / 2, yBot: BELLY, yMid: GLACIS_BOT_Y, Wtop: 1.04, yTop: GLACIS_BOT_Y },
    { f: GLACIS_TOP_F, Wlow: HULL_W / 2, yBot: BELLY, yMid: SIDE_KNEE, Wtop: DECK_HALF_W, yTop: DECK },
    { f: -1.55, Wlow: HULL_W / 2, yBot: BELLY, yMid: SIDE_KNEE, Wtop: DECK_HALF_W, yTop: DECK },
    { f: -TAIL_Z_IN, Wlow: HULL_W / 2 - 0.01, yBot: BELLY, yMid: SIDE_KNEE, Wtop: DECK_HALF_W, yTop: DECK },
    // КОРМА: f отрицательный, потому что loftRings ставит z = -f. Раньше знак был положительным — сечение уезжало
    // на нос, кормовой лист не замыкался и задний торец был открыт (видно внутрь корпуса).
    { f: -TAIL_Z_OUT, Wlow: HULL_W / 2 - 0.05, yBot: BELLY + 0.22, yMid: BELLY + 0.26, Wtop: DECK_HALF_W - 0.01, yTop: TAIL_Y_BOT },
  ];
  hullGroup.add(mesh(loftRings(hullRings), mats.hull, 0, 0, 0, 'HullBody'));

  // Верхний лобовой лист — ОТДЕЛЬНАЯ фасонная пластина поверх скоса корпуса: на 2 см шире корпуса с каждого
  // борта, с фаской по контуру и своей толщиной, поэтому читается накладным листом, а не гранью объёма.
  {
    const len = Math.hypot(GLACIS_BOT_F - GLACIS_TOP_F, DECK - GLACIS_BOT_Y); // длина листа по скосу
    const plate = extrudePlan(
      [
        [-HULL_W / 2 - 0.02, 0], [-HULL_W / 2 - 0.02, len * 0.82], [-HULL_W / 2 + 0.12, len],
        [HULL_W / 2 - 0.12, len], [HULL_W / 2 + 0.02, len * 0.82], [HULL_W / 2 + 0.02, 0],
      ],
      0.05,
      0.02
    );
    // extrudePlan: план → вверх; поворачиваем на угол скоса так, чтобы −Z смотрел вверх-назад по листу
    const ang = Math.atan2(DECK - GLACIS_BOT_Y, GLACIS_BOT_F - GLACIS_TOP_F); // ≈ 25°
    plate.rotateX(Math.PI - ang);
    const nz = Math.sin(ang), ny = Math.cos(ang); // нормаль листа (вперёд-вверх)
    const p = mesh(plate, mats.hull, 0, GLACIS_BOT_Y + ny * 0.03, -GLACIS_BOT_F + nz * 0.03, 'GlacisPlate');
    hullGroup.add(p);
    // стык листов: тонкий валик сварного шва по кромке (в тон брони, без «деколей»)
    const seam = mesh(new THREE.CylinderGeometry(0.022, 0.022, HULL_W - 0.06, 8).rotateZ(Math.PI / 2), mats.hullDark,
      0, GLACIS_BOT_Y + 0.02, -GLACIS_BOT_F + 0.02, 'GlacisSeam');
    hullGroup.add(seam);
  }

  // Люк механика-водителя на верхнем лобовом листе (слева) + перископы.
  {
    const g = createDriverHatch(mats);
    const t = 0.42; // положение по листу: 0 — низ, 1 — верх
    const f = GLACIS_BOT_F + (GLACIS_TOP_F - GLACIS_BOT_F) * t;
    const y = GLACIS_BOT_Y + (DECK - GLACIS_BOT_Y) * t;
    const ang = Math.atan2(DECK - GLACIS_BOT_Y, GLACIS_BOT_F - GLACIS_TOP_F);
    g.position.set(-0.62, y + 0.03, -f);
    g.rotation.x = -ang;
    hullGroup.add(g);
  }

  // Кормовой лист: наклонная плита (между z = TAIL_Z_IN и z = TAIL_Z_OUT) с выхлопными патрубками,
  // буксирными крюками, задними фонарями в рамках и монтажной планкой. Посадки — по фактическому наклону
  // листа (tailZAt), патрубки выходят из плиты по её нормали, а не висят в воздухе.
  {
    const place = (geo, sx, y) => {
      const g = geo.clone();
      g.applyMatrix4(new THREE.Matrix4().makeRotationX(-TAIL_ANG)); // локальный +Z → нормаль листа
      g.translate(sx, y, 0);
      return g;
    };
    // выхлопные патрубки: труба 0.34 + фланец на листе; 2/3 длины снаружи
    const pipes = [];
    for (const sx of [-1, 1]) {
      const y = 1.05, z = tailZAt(y);
      const parts = mergeGeometries([
        cylinderAlongZ(0.066, 0.072, 0.34, 12).translate(0, 0, 0.1),
        cylinderAlongZ(0.098, 0.098, 0.04, 14).translate(0, 0, 0.012),
      ]);
      const g = parts.clone();
      g.applyMatrix4(new THREE.Matrix4().makeRotationX(-TAIL_ANG));
      g.translate(sx * 0.62, y, z);
      pipes.push(g);
    }
    hullGroup.add(mesh(mergeGeometries(pipes), mats.metal, 0, 0, 0, 'Exhaust'));
    // монтажная планка между крюками — лежит на листе, повторяя его наклон
    {
      const y = 0.95;
      const rail = box(0.9, 0.07, 0.05, mats.hullDark, 0, y, tailZAt(y) + 0.02, 'RearBracket');
      rail.rotation.x = -TAIL_ANG;
      hullGroup.add(rail);
    }
    // буксирные крюки — зеркально передним, на тот же наклон листа
    for (const sx of [-1, 1]) {
      const y = 0.86;
      const hook = createTowHook(mats);
      hook.position.set(sx * 0.5, y, tailZAt(y));
      alignToNormal(hook, TAIL_NY, TAIL_NZ);
      hullGroup.add(hook);
    }
    // задние фонари в рамках (по бортам плиты)
    for (const sx of [-1, 1]) {
      const y = 1.2, z = tailZAt(y);
      const g = new THREE.Group();
      g.name = 'RearLamp';
      g.add(mesh(cylinderAlongZ(0.05, 0.056, 0.075, 12).translate(0, 0, 0.03), mats.metal, 0, 0, 0, 'LampBody'));
      g.add(mesh(cylinderAlongZ(0.04, 0.04, 0.02, 12).translate(0, 0, 0.078), mats.glass, 0, 0, 0, 'LampGlass'));
      g.add(mesh(mergeGeometries([
        new THREE.BoxGeometry(0.018, 0.13, 0.018).translate(-0.062, 0, 0.088),
        new THREE.BoxGeometry(0.018, 0.13, 0.018).translate(0.062, 0, 0.088),
        new THREE.BoxGeometry(0.142, 0.018, 0.018).translate(0, 0.058, 0.088),
        new THREE.BoxGeometry(0.142, 0.018, 0.018).translate(0, -0.058, 0.088),
        new THREE.BoxGeometry(0.02, 0.05, 0.05).translate(-0.07, 0, 0.03),
        new THREE.BoxGeometry(0.02, 0.05, 0.05).translate(0.07, 0, 0.03),
      ]), mats.hullDark, 0, 0, 0, 'LampGuard'));
      g.position.set(sx * 0.92, y, z);
      alignToNormal(g, TAIL_NY, TAIL_NZ);
      hullGroup.add(g);
    }
    void place;
  }

  // Буксирные крюки на нижнем носовом листе.
  for (const sx of [-1, 1]) {
    const hook = createTowHook(mats);
    const y = BELLY + 0.2;
    const f = NOSE_F - (y - BELLY) * 0.45;
    const ang = Math.atan2(GLACIS_BOT_Y - BELLY, NOSE_F - GLACIS_BOT_F);
    hook.position.set(sx * 0.74, y, -f);
    hook.rotation.set(-ang, 0, 0);
    hullGroup.add(hook);
  }

  // Крыша МТО: две решётки и круглые крышки. Палуба за башней.
  {
    const gxF = 0.45;
    for (const sx of [-1, 1]) {
      const gr = createGrille(mats, 0.62, 0.72, 7);
      gr.position.set(sx * gxF, DECK, 1.42);
      hullGroup.add(gr);
    }
    hullGroup.add(createRoundCap(mats, 0.15).translateX(-0.52).translateY(DECK).translateZ(1.94));
    hullGroup.add(createRoundCap(mats, 0.12).translateX(0.52).translateY(DECK).translateZ(1.94));
    hullGroup.add(createRoundCap(mats, 0.1).translateX(0).translateY(DECK).translateZ(0.86));
  }

  // Опорное кольцо башни под литым куполом.
  hullGroup.add(
    mesh(new THREE.CylinderGeometry(RING_R, RING_R + 0.05, RING_H + 0.01, 32), mats.hullDark, 0, DECK + RING_H / 2 - 0.005, TURRET_DZ, 'TurretRing')
  );

  // ── крылья, брызговики, фара, трос (на шасси, чтобы не резались с гусеницей) ──
  const fenderIn = HULL_W / 2 - FENDER_UNDERLAP;
  const fenderOut = TRACK_X + TRACK_W / 2;
  const fenderTop = FENDER_Y + FENDER_T / 2;
  const fenderEdge = fenderOut + SKIRT_OFFSET;
  const fenderMidX = (fenderIn + fenderEdge) / 2;
  for (const sx of [-1, 1]) {
    tracksAndWheelsGroup.add(box(fenderEdge - fenderIn, FENDER_T, TRACK_L, mats.hull, sx * fenderMidX, FENDER_Y, 0, 'Fender'));
    // отбортовка по внешнему краю полки
    tracksAndWheelsGroup.add(box(0.028, 0.11, TRACK_L, mats.hull, sx * (fenderEdge - 0.014), FENDER_Y - 0.045, 0, 'FenderLip'));
    // брызговики: передний и задний, под углом вниз
    const flapLen = 0.34;
    const flapW = TRACK_W + 0.22;
    const a = 0.6; // ~34° вниз
    const front = box(flapW, 0.035, flapLen, mats.hullDark, sx * fenderMidX, fenderTop - 0.04 - (flapLen / 2) * Math.sin(a), -TRACK_L / 2 - (flapLen / 2) * Math.cos(a) + 0.02, 'MudguardFront');
    front.rotation.x = -a;
    tracksAndWheelsGroup.add(front);
    // задний брызговик: короче, уже и по центру гусеницы — висит с задней кромки крыла, а не «доской» за габаритом
    const aRear = 0.85, rearLen = 0.22, rearW = TRACK_W - 0.02;
    const rear = box(rearW, 0.035, rearLen, mats.hullDark, sx * TRACK_X,
      fenderTop - 0.04 - (rearLen / 2) * Math.sin(aRear), TRACK_L / 2 + 0.01 - (rearLen / 2) * Math.cos(aRear), 'MudguardRear');
    rear.rotation.x = aRear;
    tracksAndWheelsGroup.add(rear);
    // Трос вдоль борта: три сегмента с лёгким провисом впритык к верхнему бортовому листу + три хомута,
    // которыми он притянут к броне (раньше это была ровная палка с незакреплёнными концами).
    const sideXAt = (y) => HULL_W / 2 - ((HULL_W / 2 - DECK_HALF_W) * (y - SIDE_KNEE)) / (DECK - SIDE_KNEE);
    const cablePt = (z, y) => new THREE.Vector3(sx * (sideXAt(y) + 0.045), y, z);
    const cPts = [cablePt(-1.55, 1.2), cablePt(-0.55, 1.15), cablePt(0.55, 1.15), cablePt(1.55, 1.2)];
    const cableYAt = (z) => {
      for (let i = 0; i < cPts.length - 1; i++) {
        const a0 = cPts[i], b0 = cPts[i + 1];
        if (z >= a0.z && z <= b0.z) return a0.y + ((b0.y - a0.y) * (z - a0.z)) / (b0.z - a0.z);
      }
      return cPts[0].y;
    };
    const cableGeo = [];
    for (let i = 0; i < cPts.length - 1; i++) cableGeo.push(tubeBetween(cPts[i], cPts[i + 1], 0.028));
    const clamps = [];
    for (const z of [-1.05, 0, 1.05]) {
      const y = cableYAt(z);
      cableGeo.push(tubeBetween(new THREE.Vector3(sx * (sideXAt(y) + 0.045), y, z - 0.035),
        new THREE.Vector3(sx * (sideXAt(y) + 0.045), y, z + 0.035), 0.042)); // обойма вокруг троса
      clamps.push(new THREE.BoxGeometry(0.1, 0.07, 0.05).translate(sx * (sideXAt(y) + 0.02), y - 0.015, z)); // лапка к броне
    }
    tracksAndWheelsGroup.add(mesh(mergeGeometries(cableGeo), mats.metal, 0, 0, 0, 'TowCable'));
    tracksAndWheelsGroup.add(mesh(mergeGeometries(clamps), mats.hullDark, 0, 0, 0, 'CableClamps'));
  }
  // фара на левом переднем крыле с защитой (решётка из трёх прутьев перед линзой)
  {
    const lampX = -(fenderMidX + 0.1);
    const lampZ = -TRACK_L / 2 + 0.5;
    const lamp = createHeadlight(mats);
    lamp.position.set(lampX, fenderTop + 0.2, lampZ);
    lamp.rotation.y = Math.PI; // локальная ось +Z (в которую смотрит линза) разворачивается вперёд, к носу
    tracksAndWheelsGroup.add(lamp);
    tracksAndWheelsGroup.add(box(0.09, 0.24, 0.09, mats.hullDark, lampX, fenderTop + 0.1, lampZ + 0.04, 'HeadlightPost'));
    tracksAndWheelsGroup.add(box(0.16, 0.03, 0.16, mats.hullDark, lampX, fenderTop + 0.015, lampZ, 'HeadlightPad'));
  }

  // ─────────── башня ───────────
  // Литой купол: тело вращения с профилем «плоское основание → выпуклый купол → плоская крыша»,
  // вытянутое вдоль оси танка (масштаб меша по длине 1.15).
  turretGroup.position.set(0, RING_TOP, TURRET_DZ);
  const ROOF = TURRET_H;
  // Плоское основание → выпуклый купол → плоская крыша. Наибольшая ширина на 1/3 высоты, к крыше
  // купол быстро сходится — силуэт приземистый, как у литой башни, а не «яйцо».
  const TURRET_PROFILE = [
    [0.0, 0.0], [0.94, 0.0], [1.02, 0.03], [1.08, 0.1], [1.09, 0.2],
    [1.06, 0.29], [0.99, 0.37], [0.88, 0.44], [0.75, 0.5], [0.6, TURRET_H], [0.0, TURRET_H],
  ];
  {
    // Тело вращения + сужение к носу: у литой башни лобовая часть заметно уже кормовой, от этого
    // силуэт сверху читается как капля/почка, а не как правильный эллипс.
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
    turretGroup.add(mesh(new THREE.CylinderGeometry(0.96, 0.93, 0.05, 40), mats.turret, 0, 0.015, 0, 'TurretSkirt'));
  }

  // Командирская башенка слева-сзади (низкий цилиндр-купол с кольцом люка и ручкой).
  {
    const cup = createCupola(mats);
    cup.position.set(-0.34, ROOF, 0.24);
    turretGroup.add(cup);
    // зенитный пулемёт на турели башенки
    const aa = createAAMG(mats);
    aa.position.set(-0.34, ROOF + 0.16, 0.24);
    turretGroup.add(aa);
  }

  // Люк заряжающего справа: плоский диск с ручкой.
  {
    turretGroup.add(mesh(new THREE.CylinderGeometry(0.25, 0.26, 0.05, 22), mats.turret, 0.34, ROOF + 0.02, 0.32, 'LoaderHatch'));
    turretGroup.add(mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.24, 8).rotateZ(Math.PI / 2), mats.metal, 0.3, ROOF + 0.075, 0.32, 'LoaderHandle'));
  }

  // Прицел наводчика слева-спереди на крыше: корпус + линза вперёд, узел Sight — у линзы.
  {
    const head = createSightHead(mats);
    head.position.set(-0.44, ROOF, -0.34);
    turretGroup.add(head);
    const sight = new THREE.Object3D();
    sight.name = 'Sight';
    sight.position.set(-0.44, ROOF + 0.08, -0.34 - 0.24); // 6 мм перед линзой
    turretGroup.add(sight);
  }

  // Кластеры дымовых гранатомётов: 3 трубки на бортах носа башни. Опорная плита ставится В ТОЧКУ КУПОЛА
  // (та же формула, что и у геометрии: профиль → сужение к носу → масштаб по Z), поэтому она лежит на броне,
  // а не висит «ушами»; разворот мягкий (±0.32 рад вместо ±0.55).
  {
    const domeSurface = (theta, y) => {
      let R = 0;
      for (let i = 1; i < TURRET_PROFILE.length; i++) {
        const [r0, y0] = TURRET_PROFILE[i - 1], [r1, y1] = TURRET_PROFILE[i];
        if (y >= y0 && y <= y1) { R = y1 - y0 > 1e-9 ? r0 + (r1 - r0) * ((y - y0) / (y1 - y0)) : r1; break; }
      }
      const x0 = R * Math.cos(theta), z0 = R * Math.sin(theta);
      const taper = z0 < 0 ? 1 - 0.24 * Math.pow(Math.min(1, -z0 / 1.09), 1.4) : 1;
      return new THREE.Vector3(x0 * taper, y, z0 * TURRET_SCALE_Z);
    };
    const TH = Math.PI + 0.95; // параметр сечения: левый борт носа купола (x < 0, z < 0)
    const pL = domeSurface(TH, 0.22);
    // нормаль к куполу в этой точке (численно, по соседним точкам сечения) — по ней ставим плиту
    const e = 0.02;
    const a1 = domeSurface(TH - e, 0.22), a2 = domeSurface(TH + e, 0.22);
    let nx = -(a2.z - a1.z), nz = a2.x - a1.x;
    const nl = Math.hypot(nx, nz);
    nx /= nl; nz /= nl;
    if (nx * pL.x + nz * pL.z < 0) { nx = -nx; nz = -nz; } // нормаль наружу — от оси башни
    const yawL = Math.atan2(-nx, -nz); // локальная +Z группы → внутрь купола (плита заподлицо)
    for (const sx of [-1, 1]) {
      const yaw = sx < 0 ? yawL : -yawL; // плита по нормали к броне
      // трубы смотрят вперёд-наружу ровно на ±0.32 от оси танка: блок труб доворачивается в группе
      const cl = createSmokeCluster(mats, -sx * 0.32 - yaw);
      cl.position.set(sx * Math.abs(pL.x), pL.y, pL.z);
      cl.rotation.y = yaw;
      turretGroup.add(cl);
    }
  }

  // Ящики ЗИП/снаряжения на бортах башни сзади.
  for (const sx of [-1, 1]) {
    const b = createStowageBox(mats, 0.34, 0.21, 0.4);
    b.position.set(sx * 0.55, 0.16, 0.9);
    b.rotation.y = -sx * 0.46;
    turretGroup.add(b);
  }

  // Антенна у кормы башни: тонкая, высокая, слегка назад — сзади прицела, вид из оптики не перекрывает.
  {
    turretGroup.add(box(0.1, 0.09, 0.1, mats.metal, -0.3, ROOF + 0.045, 0.6, 'AntennaBase'));
    const ant = mesh(new THREE.CylinderGeometry(0.008, 0.018, 1.75, 6), mats.metal, -0.3, ROOF + 0.93, 0.61, 'Antenna');
    ant.rotation.x = 0.06;
    turretGroup.add(ant);
  }

  // ─────────── орудие ───────────
  // Цапфы: на уровне оси канала ствола, у передней поверхности купола (масштаб по Z учтён).
  const pivotY = 0.26;
  const domeR = 1.086; // радиус профиля купола на высоте цапф
  gunGroup.position.set(0, pivotY, -domeR * TURRET_SCALE_Z + 0.05);
  gunGroup.add(createMantlet(mats)); // маска — не откатывается

  // Ствол: казённик 0.11 → дуло 0.075, три конические теплозащитные муфты, эжектор на 57 % длины,
  // прежний двухкамерный дульный тормоз. Всё орудие — в barrelGroup (откат уносит тормоз и муфты).
  barrelGroup.add(mesh(cylinderAlongForward(0.075, 0.11, BARREL_L, 18), mats.gun, 0, 0, -BARREL_START, 'BarrelTube'));
  {
    // три конические теплозащитные муфты: каждая чуть толще ствола и сужается к дулу
    const rAt = (t) => 0.11 + (0.075 - 0.11) * t; // радиус ствола в долях длины
    const at = [0.19, 0.4, 0.72];
    const lens = [0.42, 0.34, 0.3];
    for (let i = 0; i < 3; i++) {
      const t0 = at[i] - lens[i] / 2 / BARREL_L;
      const t1 = at[i] + lens[i] / 2 / BARREL_L;
      // конус: у казённика толще, к дулу тоньше; передний торец уходит внутрь ствола (без щели)
      const geo = cylinderAlongForward(rAt(t1) + 0.006, rAt(t0) + 0.05, lens[i], 18);
      barrelGroup.add(mesh(geo, mats.gun, 0, 0, -(BARREL_START + at[i] * BARREL_L - lens[i] / 2), 'ThermalSleeve'));
    }
    // эжектор на 55–60 % длины ствола: конус–цилиндр–конус с буртиками
    const ejector = [[0.088, 0], [0.126, 0.035], [0.126, 0.072], [0.146, 0.1], [0.146, 0.42], [0.126, 0.448], [0.126, 0.485], [0.088, 0.52]];
    const eCenter = 0.57 * BARREL_L; // 1.68 м от начала ствола
    barrelGroup.add(
      mesh(latheAlongForward(ejector, 20), mats.gun, 0, 0, -(BARREL_START + eCenter - 0.26), 'Ejector')
    );
  }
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
