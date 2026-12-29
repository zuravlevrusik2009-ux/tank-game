// ui.js — HUD (экранный интерфейс): скорость танка, маркер орудия с кольцом перезарядки,
// снайперский прицел (виньетка + сетка в милах).
// Никакой игровой логики здесь нет: модуль только ЧИТАЕТ состояние танка и камеры и пишет в DOM.
// В Godot это будет сцена Control/CanvasLayer со своим скриптом.
//
// ── МАРКЕР ОРУДИЯ ────────────────────────────────────────────────────────────────────────────────
// Перекрестие по центру экрана показывает, куда смотрит камера (его двигать не нужно).
// Маркер орудия показывает, куда РЕАЛЬНО летит снаряд из ствола:
//   • центральная точка — точка попадания; кольцо вокруг неё — индикатор перезарядки.
//
// Какую точку мира показывает маркер:
//   • снаряд попадает в препятствие/землю в пределах карты → точку возврата predictImpact;
//   • точка дальше ~300 м (в небо, за стены карты) → predictImpact уже возвращает ограниченную точку,
//     поэтому она не улетает на километры к линии горизонта;
//   • если predictImpact вернул некорректную точку (NaN) — страховка: muzzle + dir · noHitDistance.
//
// Как устроен расчёт (и почему он не скачет):
//   1. Сначала обновляются матрицы танка и «прицельной» камеры этого кадра (updateMatrixWorld) — маркер
//      строится по актуальным позам, а не по позам прошлого кадра.
//   2. Точка переводится в ПРОСТРАНСТВО КАМЕРЫ (point.applyMatrix4(camera.matrixWorldInverse)).
//      «За спиной» — строго когда camSpace.z > −camera.near. Никаких сравнений с z проекции > 1:
//      у Vector3.project() z растёт с дальностью, и для любой точки за camera.far он тоже > 1, что
//      давало бы ложное «за спиной» и скачок маркера при взгляде вверх.
//   3. Экранные координаты сглаживаются через damp() с поправкой на движение камеры: поворот мыши сдвигает
//      маркер мгновенно (он не отстаёт от картинки), а резкие изменения самой точки попадания — сглаживаются.
//   4. Если точка за краем экрана или за спиной камеры, маркер прижимается к краю экрана в её сторону, а
//      центральная точка тускнеет (класс «edge»): кольцо перезарядки остаётся видимым.
//
// ── ТАКТИЧЕСКИЙ ВИДЖЕТ (слева внизу) ─────────────────────────────────────────────────────────────
// Круглый компас с силуэтом танка сверху. Верх виджета — направление взгляда камеры (туда же смотрит прицел).
//   • Корпус — строгий векторный силуэт (гусеницы с насечками траков, прямая корма, трапециевидная лобовая деталь) —
//     повёрнут на (курс корпуса − взгляд камеры): видно, как стоит корпус относительно того, куда вы смотрите.
//   • Башня со стволом — потомок корпуса и повёрнута на (угол башни − курс корпуса) вокруг оси погона: ствол показывает
//     ТОЧНЫЙ угол орудия к корпусу (если башня доворачивается к прицелу, виден остаток доворота). Обновляется каждый кадр.
//   • Кольцо с буквами С/В/Ю/З вращается: север — это направление −Z мира (курс 0), восток — +X. Засечки — каждые 30°.
//   • Размер задаёт CSS-переменная --tw-size (index.html); геометрия рисуется в координатах viewBox (1 единица = 1 px при 176).
// Все углы приводятся к [−π, π) — числа в transform не растут. В SVG положительный поворот идёт ПО часовой стрелке, а
// курсы танка и камеры растут ПРОТИВ часовой (как rotation.y), поэтому в transform везде стоит минус.
//
// ── СНАЙПЕРСКИЙ ПРИЦЕЛ ───────────────────────────────────────────────────────────────────────────
//   • Когда камера переходит в прицел (cam.sniperBlend → 1), поверх сцены плавно появляется оптика: круглое поле
//     зрения с затемнением по краям (виньетка) и тонкая строгая сетка. Обычное перекрестие гаснет.
//   • Сетка (в стиле немецкой/советской танковой оптики), без цифр:
//       – шеврон «^» в центре: его вершина — точка прицеливания (ствол, ровно по центру экрана);
//       – слева и справа от центра — короткие деления поправок на упреждение: шаг reticleLeadMil мил;
//       – вниз от центра — риски падения снаряда для дальностей reticleDropRangesM (по умолчанию 100/200/300/400 м).
//         Положение каждой риски считается из оружия танка: угол падения ≈ 1000·g·R / (2·v²) мил. Чтобы попасть в цель
//         на R метрах, совместите цель с риской этой дальности — ствол при этом уйдёт выше цели.
//   • Деления стоят по реальному FOV прицела: 1 мил = 1/1000 рад, расстояние до риски — точная перспективная
//     проекция px(m) = (H/2)·tan(m/1000)/tan(fov/2), а не просто m·px/мил.
//   • Маркер орудия в прицеле остаётся (показывает, куда реально смотрит ствол, пока башня доворачивается),
//     но удерживается внутри круга прицела — иначе он ушёл бы под чёрную виньетку вместе с кольцом перезарядки.

import * as THREE from 'three';
import { damp, clamp, wrapAngle } from './mathUtils.js';

export const HUD_CONFIG = {
  markerSize: 36, // px — размер маркера орудия; должен совпадать с CSS (#gunMarker)
  markerSmoothing: 28, // 1/с — жёсткость сглаживания экранных координат (больше = резче; 28 ≈ 36 мс «инерции»)
  edgePadding: 26, // px — на сколько центр маркера не подходит к краю экрана
  noHitDistance: 120, // м — страховка: если точка попадания не вычислена, маркер ставится на столько вперёд по стволу

  // снайперская оптика
  scopeRadius: 0.47, // радиус круга прицела в долях от min(ширина, высота) окна
  scopeMarkerPadding: 24, // px — центр маркера орудия не подходит к краю круга прицела ближе, чем на столько
  reticleLeadMil: 10, // шаг делений упреждения по горизонтали, мил
  reticleLeadCount: 4, // сколько делений с каждой стороны
  reticleDropRangesM: [100, 200, 300, 400], // дальности, м, для которых рисуются риски падения снаряда (вниз от центра)
  reticleCenterGap: 18, // px — пустое место вокруг центра на горизонтальной оси (не закрывает цель)
  reticleChevron: { halfWidth: 10, height: 9 }, // px — размеры шеврона «^» (вершина в центре экрана)

  // режим «Захват точки»
  captureSegments: 20, // наклонных сегментов в индикаторе захвата (MFD)

  // тактический виджет (единицы viewBox; 1 единица = 1 px при --tw-size: 176px)
  twRingRadius: 83, // радиус обода компаса
  twTickMinor: 5, // длина засечек каждые 30°
  twTickMajor: 8, // длина засечек на сторонах света (каждые 90°)
  twCardinalRadius: 66, // радиус, на котором стоят буквы сторон света (14 px: внешний край 73 < начала засечек 75)
};

const SVG_NS = 'http://www.w3.org/2000/svg';

// Временные векторы: в HUD update() вызывается каждый кадр, allocations в цикле не нужны.
// (Логика та же, что у point.clone().applyMatrix4(camera.matrixWorldInverse), но без мусора в GC.)
const _camSpace = new THREE.Vector3();

/**
 * Переводит точку мира в экран через переданную камеру (её matrixWorld и matrixWorldInverse уже обновлены).
 * Пишет в out:
 *   behind  — точка позади камеры (camSpace.z > −near): проецировать её нельзя, знаки переворачиваются;
 *   x, y    — пиксели (только когда !behind);
 *   dirX, dirY — направление к точке на экране (dirX вправо, dirY ВНИЗ экрана). Нужно для behind-случая:
 *              точка справа и позади → индикатор уходит вправо, точка выше → вверх.
 */
function toScreen(point, camera, w, h, out) {
  _camSpace.copy(point).applyMatrix4(camera.matrixWorldInverse); // three: вперёд = −Z
  out.behind = _camSpace.z > -camera.near;
  out.dirX = _camSpace.x;
  out.dirY = -_camSpace.y; // экранная ось Y направлена вниз

  if (!out.behind) {
    const e = camera.projectionMatrix.elements; // e[0] = f/aspect, e[5] = f
    out.nx = (e[0] * _camSpace.x) / -_camSpace.z;
    out.ny = (e[5] * _camSpace.y) / -_camSpace.z;
    out.x = (out.nx * 0.5 + 0.5) * w;
    out.y = (-out.ny * 0.5 + 0.5) * h;
  }
  return out;
}

/** Точка в поле зрения (экран + запас 25 % с каждой стороны). */
function inView(x, y, w, h) {
  return x > -0.25 * w && x < 1.25 * w && y > -0.25 * h && y < 1.25 * h;
}

/**
 * Поиск элемента HUD. Ни один элемент не считается обязательным: отсутствующий узел (устаревшая или изменённая разметка,
 * опечатка в id) иначе роняет конструктор Hud с TypeError — main.js не доходит до рендерера, canvas не создаётся, экран
 * остаётся чёрным. Здесь элемент возвращается как null, а все обращения к полям элементов защищены ниже, так что игра
 * запускается и работает с тем интерфейсом, который реально присутствует в DOM.
 */
function hudEl(id) {
  const el = document.getElementById(id);
  if (!el) console.warn(`[HUD] элемент #${id} не найден — этот виджет пропущен`);
  return el;
}

function svgEl(name, attrs) {
  const el = document.createElementNS(SVG_NS, name);
  for (const k in attrs) el.setAttribute(k, attrs[k]);
  return el;
}

export class Hud {
  /**
   * @param {{tank: import('./tank.js').Tank, cam: import('./camera.js').ThirdPersonCamera,
   *          projectiles: import('./projectiles.js').ProjectileSystem}} deps
   */
  constructor({ tank, cam, projectiles }) {
    this.tank = tank;
    this.cam = cam;
    this.projectiles = projectiles;

    this.elSpeed = hudEl('hudSpeedValue'); // только число; «КМ/Ч» — статичная подпись в разметке
    this.elHint = hudEl('hint');
    this.elMarker = hudEl('gunMarker');
    this.elRing = hudEl('gunRing');
    this.elArc = hudEl('gunArc');
    this.elCrosshair = hudEl('crosshair');
    this.elScope = hudEl('scope');
    this.elReticle = hudEl('scopeReticle');
    if (this.elRing) this.elRing.addEventListener('animationend', () => this.elRing.classList.remove('pulse'));

    // тактический виджет
    this.elTwHull = hudEl('twHull');
    this.elTwTurret = hudEl('twTurret');
    this.elTwTicks = hudEl('twTicks');
    this.twCards = [
      { el: hudEl('twN'), deg: 0 },
      { el: hudEl('twE'), deg: 90 },
      { el: hudEl('twS'), deg: 180 },
      { el: hudEl('twW'), deg: 270 },
    ];
    this.buildTactical();
    /** Для проверок: последние углы виджета в градусах SVG (по часовой), как записаны в transform. */
    this.tactical = { hull: 0, turret: 0, ring: NaN }; // ring = NaN: при первом кадре буквы обязательно расставятся

    // состояние кольца перезарядки
    this.wasReady = true;

    // состояние маркера
    this.muzzle = new THREE.Vector3();
    this.dir = new THREE.Vector3();
    this.raw = new THREE.Vector3(); // точка, которую показывает маркер, в мире (этот кадр)
    this.prevRaw = new THREE.Vector3(); // она же, прошлый кадр
    this.cur = { x: 0, y: 0, nx: 0, ny: 0, dirX: 0, dirY: 0, behind: false };
    this.prev = { x: 0, y: 0, behind: false };
    this.tmp = { x: 0, y: 0, nx: 0, ny: 0, dirX: 0, dirY: 0, behind: false };
    this.smooth = { x: 0, y: 0 };
    this.hasPrev = false;
    this.aimRange = 0; // м — горизонтальная дальность сведения (main.js → setAimRange); 0 — маркер = место падения снаряда

    // оптика прицела
    this.scopeOpacity = 0; // 0…1 — насколько проявлена оптика (для CSS и для ограничения маркера)
    this._lastScopeOpacity = -1;
    this.reticle = null; // {cx, cy, R, px(mil), pxPerMil} — геометрия сетки; заполняется в buildReticle()
    this.buildReticle();

    // режим «Захват точки»: верхняя панель и полоса захвата (ui.js только читает срез состояния от режима)
    this.buildModeHud();

    /** Для отладки и проверок: последние рассчитанные значения маркера. */
    this.marker = { rawX: 0, rawY: 0, x: 0, y: 0, edge: false, hit: false, behind: false, distance: 0 };
  }

  /**
   * Дальность, на которую сведён ствол с лучом камеры (ProjectileSystem.computeGunAim → out.range), м; 0 — сведения нет.
   * С ней маркер орудия показывает положение снаряда на этой дальности, то есть точно на линии визирования.
   */
  setAimRange(range) {
    this.aimRange = range > 0 ? range : 0;
  }

  /** Подсказка «кликните, чтобы захватить мышь» показывается, пока мышь не захвачена. */
  setPointerLocked(locked) {
    if (this.elHint) this.elHint.style.display = locked ? 'none' : 'block';
  }

  /** Окно изменило размер: сетка прицела зависит от размеров экрана. */
  resize() {
    this.buildReticle();
  }

  /**
   * Вызывать ОДИН раз за кадр, строго после того как обновились танк, башня, ствол и камера.
   * @param {number} dt — секунды
   * @param {object} [modeState] — срез состояния режима: GameMode.getState() (панель счёта/таймера и полоса захвата)
   */
  update(dt, modeState) {
    // 1. Матрицы: пишем актуальные позы в matrixWorld, и только потом читаем их (дуло, камера).
    this.tank.rig.root.updateMatrixWorld(true);
    this.cam.aimCamera.updateMatrixWorld(true);

    this.updateSpeed();
    this.updateReloadRing();
    this.updateScope();
    this.updateTactical();
    if (modeState) this.updateMode(modeState);
    this.updateGunMarker(dt);
  }

  /** Цифровой спидометр: целые км/ч; при движении назад перед числом стоит «-». Подпись «КМ/Ч» задана в разметке. */
  updateSpeed() {
    const v = this.tank.speed;
    const kmh = Math.round(Math.abs(v) * 3.6);
    if (this.elSpeed) this.elSpeed.textContent = (v < -0.3 && kmh > 0 ? '-' : '') + kmh;
  }

  /**
   * Кольцо перезарядки на маркере орудия: после выстрела пустое, затем дуга заполняется по часовой стрелке
   * (длина дуги = прогресс перезарядки). Когда орудие заряжено — кольцо цельное, светло-зелёное,
   * и в момент готовности один раз пульсирует.
   */
  updateReloadRing() {
    const tank = this.tank;
    const ready = tank.isReady;
    if (this.elArc) this.elArc.style.strokeDasharray = `${(tank.reloadProgress * 100).toFixed(2)} 100`;
    if (this.elMarker) this.elMarker.classList.toggle('ready', ready);
    if (ready && !this.wasReady && this.elRing) {
      if (this.elRing) this.elRing.classList.remove('pulse');
      void this.elRing.getBoundingClientRect(); // сбрасываем анимацию, чтобы она проигралась заново
      if (this.elRing) this.elRing.classList.add('pulse');
    }
    this.wasReady = ready;
  }

  // ───────────── тактический виджет ─────────────

  /** Засечки компаса: каждые 30°, на сторонах света (каждые 90°) длиннее. Группа с ними вращается целиком (updateTactical). */
  buildTactical() {
    const cfg = HUD_CONFIG;
    const g = this.elTwTicks;
    if (!g) return;
    g.replaceChildren();
    const R = cfg.twRingRadius;
    for (let a = 0; a < 360; a += 30) {
      const major = a % 90 === 0;
      const r0 = R - (major ? cfg.twTickMajor : cfg.twTickMinor);
      const rad = (a * Math.PI) / 180;
      g.append(
        svgEl('line', {
          class: major ? 'tw-tick major' : 'tw-tick',
          x1: (r0 * Math.sin(rad)).toFixed(2),
          y1: (-r0 * Math.cos(rad)).toFixed(2),
          x2: (R * Math.sin(rad)).toFixed(2),
          y2: (-R * Math.cos(rad)).toFixed(2),
        })
      );
    }
  }

  /**
   * Каждый кадр: поворачивает силуэт корпуса, башню со стволом и компас (см. описание в шапке файла).
   * Углы пишутся в SVG только если изменились больше чем на 0.05° — лишних перерисовок нет.
   */
  updateTactical() {
    const { tank, cam } = this;
    const R2D = 180 / Math.PI;
    const camYaw = cam.yaw;
    const hull = -wrapAngle(tank.heading - camYaw) * R2D; // корпус относительно взгляда камеры
    const turret = -wrapAngle(tank.turret.value - tank.heading) * R2D; // башня относительно корпуса
    const ring = camYaw * R2D; // где на экране север: поворот по часовой на yaw камеры

    const t = this.tactical;
    if (Math.abs(hull - t.hull) > 0.05) {
      t.hull = hull;
      if (this.elTwHull) this.elTwHull.setAttribute('transform', `rotate(${hull.toFixed(1)})`);
    }
    if (Math.abs(turret - t.turret) > 0.05) {
      t.turret = turret;
      if (this.elTwTurret) this.elTwTurret.setAttribute('transform', `rotate(${turret.toFixed(1)})`);
    }
    if (!(Math.abs(ring - t.ring) <= 0.05)) { // не «> 0.05»: при t.ring = NaN (первый кадр) должно сработать
      t.ring = ring;
      // риски вращаются вместе с кольцом, буквы остаются вертикальными: их позицию считаем отдельно
      if (this.elTwTicks) this.elTwTicks.setAttribute('transform', `rotate(${ring.toFixed(1)})`);
      const r = HUD_CONFIG.twCardinalRadius;
      for (const c of this.twCards) {
        const a = ((c.deg + ring) * Math.PI) / 180;
        c.el?.setAttribute('x', (r * Math.sin(a)).toFixed(2));
        c.el?.setAttribute('y', (-r * Math.cos(a)).toFixed(2));
      }
    }
  }

  // ───────────── снайперская оптика ─────────────

  /**
   * Строит сетку прицела (SVG: шеврон, деления упреждения, риски падения) под текущий размер окна, FOV прицела и оружие танка.
   * Вызывается при создании и при resize.
   * Экранное смещение для угла m мил: px(m) = (H/2) · tan(m/1000) / tan(fov/2) — точная формула перспективной
   * проекции (а не просто m·px/мил), поэтому риски не расходятся с реальным миром и на краю круга.
   */
  buildReticle() {
    const cfg = HUD_CONFIG;
    const W = window.innerWidth;
    const H = window.innerHeight;
    const cx = W / 2;
    const cy = H / 2;
    const R = Math.min(W, H) * cfg.scopeRadius;
    const halfTan = Math.tan((this.cam.config.sniperFov * Math.PI) / 360); // tan(fov/2)
    const px = (mil) => ((H / 2) * Math.tan(mil / 1000)) / halfTan;
    this.reticle = { cx, cy, R, px, pxPerMil: px(1) };

    // круг оптики для CSS (виньетка рисуется градиентом с радиусом R)
    if (this.elScope) this.elScope.style.setProperty('--scope-r', `${R.toFixed(1)}px`);

    const svg = this.elReticle;
    if (!svg) return; // this.reticle посчитан выше: маркер орудия живёт и без SVG-сетки
    svg.replaceChildren();
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('width', W);
    svg.setAttribute('height', H);

    const END = R * 0.985 - 8; // всё рисуем строго внутри круга оптики
    const f = (v) => v.toFixed(1);
    const { halfWidth: cw, height: ch } = cfg.reticleChevron;

    // 1. Шеврон «^»: вершина — в центре экрана (точка прицеливания), «усы» уходят вниз и в стороны.
    const chevron = `M ${f(cx - cw)} ${f(cy + ch)} L ${f(cx)} ${f(cy)} L ${f(cx + cw)} ${f(cy + ch)}`;

    // 2. Горизонталь: деления поправок на упреждение — leadMil, 2·leadMil, … по обе стороны, с разрывом в центре.
    const leads = [];
    for (let i = 1; i <= cfg.reticleLeadCount; i++) {
      const d = px(i * cfg.reticleLeadMil);
      if (d > END - 8) break;
      leads.push(d);
    }
    const gapH = Math.min(cfg.reticleCenterGap, px(cfg.reticleLeadMil) * 0.7);
    const leadEnd = leads.length ? leads[leads.length - 1] + 8 : gapH;
    let axes = `M ${f(cx - leadEnd)} ${f(cy)} L ${f(cx - gapH)} ${f(cy)} M ${f(cx + gapH)} ${f(cy)} L ${f(cx + leadEnd)} ${f(cy)}`;
    let marks = '';
    leads.forEach((d, i) => {
      const half = i % 2 === 0 ? 3 : 4.5; // чередуем короткие и чуть более длинные деления
      for (const s of [-1, 1]) marks += `M ${f(cx + s * d)} ${f(cy - half)} L ${f(cx + s * d)} ${f(cy + half)} `;
    });

    // 3. Вертикаль вниз: риски падения снаряда. Угол падения для дальности R: 1000·g·R / (2·v²) мил (малые углы).
    const weapon = this.tank.config && this.tank.config.weapon;
    const drops = weapon
      ? cfg.reticleDropRangesM
          .map((range) => px((1000 * weapon.gravity * range) / (2 * weapon.muzzleVelocity * weapon.muzzleVelocity)))
          .filter((d) => d < END - 8)
      : [];
    if (drops.length) {
      const top = cy + ch + 5; // ось начинается под шевроном
      axes += ` M ${f(cx)} ${f(top)} L ${f(cx)} ${f(cy + drops[drops.length - 1] + 8)}`;
      drops.forEach((d, i) => {
        const half = i % 2 === 0 ? 4 : 6;
        marks += `M ${f(cx - half)} ${f(cy + d)} L ${f(cx + half)} ${f(cy + d)} `;
      });
    }

    // слои: слабый светлый ореол (читаемость на тёмной земле) → оси → деления → шеврон
    svg.append(
      svgEl('path', { class: 'rt-halo', d: `${axes} ${marks} ${chevron}` }),
      svgEl('path', { class: 'rt-axis', d: axes }),
      svgEl('path', { class: 'rt-mark', d: marks }),
      svgEl('path', { class: 'rt-chevron', d: chevron })
    );
  }

  /** Оптика проявляется вместе с переходом камеры; обычное перекрестие гаснет. */
  updateScope() {
    const t = clamp((this.cam.sniperBlend - 0.3) / 0.6, 0, 1);
    const k = t * t * (3 - 2 * t);
    this.scopeOpacity = k;
    if (Math.abs(k - this._lastScopeOpacity) > 1e-3) {
      this._lastScopeOpacity = k;
      if (this.elScope) this.elScope.style.opacity = k.toFixed(3);
      if (this.elCrosshair) this.elCrosshair.style.opacity = (1 - k).toFixed(3);
    }
  }

  // ───────────── режим «Захват точки»: бортовой терминал ─────────────

  /**
   * Верхняя панель (полосы счёта, таймер, ряд квадратиков точек) и полоса захвата. Разметка и стили — в index.html;
   * здесь только поиск элементов и генерация сегментов полосы захвата. Все значения кладём в DOM лишь когда они изменились.
   */
  buildModeHud() {
    this.elModePanel = hudEl('modePanel');
    this.elTimer = hudEl('modeTimer');
    this.elBarAlly = hudEl('barAlly');
    this.elBarEnemy = hudEl('barEnemy');
    this.elPoints = hudEl('modePoints');
    this.elCaptureBar = hudEl('captureBar');
    this.elCaptureStatus = hudEl('captureStatus');
    this.elCaptureSegs = hudEl('captureSegs');
    // Терминал режима — НЕ обязательная часть интерфейса: если какого-то узла нет (другая разметка, опечатка в id),
    // играть всё равно можно. Поэтому отсутствующие узлы не роняют весь HUD, а отключают только индикатор захвата.
    const nodes = { modePanel: this.elModePanel, modeTimer: this.elTimer, barAlly: this.elBarAlly, barEnemy: this.elBarEnemy, modePoints: this.elPoints, captureBar: this.elCaptureBar, captureStatus: this.elCaptureStatus, captureSegs: this.elCaptureSegs };
    const absent = Object.keys(nodes).filter((k) => !nodes[k]);
    this.modeHud = absent.length === 0;
    if (!this.modeHud) {
      console.warn('[HUD] нет узлов терминала режима:', absent.join(', '), '— индикатор захвата отключён, остальной интерфейс работает');
      return;
    }
    if (this.elCaptureSegs) this.elCaptureSegs.replaceChildren();
    this.captureSegs = []; // наклонные сегменты MFD (скос задаёт CSS)
    for (let i = 0; i < HUD_CONFIG.captureSegments; i++) {
      const seg = document.createElement('i');
      if (this.elCaptureSegs) this.elCaptureSegs.append(seg);
      this.captureSegs.push(seg);
    }
    this.pointEls = []; // квадратики точек: {root, fill, letter, owner, fillPct, label}
    this.modeCache = { shown: false, timer: '', ally: -1, enemy: -1, barShown: false, segs: -1, side: '', contested: false, status: '' };
  }

  /** Обновляет терминал по срезу GameMode.getState(): {timeLeft, allyScore, enemyScore, allyMax, enemyMax, point | points}. */
  updateMode(st) {
    if (!this.modeHud) return; // терминала режима нет (см. buildModeHud) — остальной HUD работает как обычно
    const m = this.modeCache;
    if (!m.shown) {
      m.shown = true;
      this.elModePanel?.classList.add('show'); // плавное появление: opacity + translateY, 0.3 с (CSS)
    }

    // таймер MM:SS (округление вверх: на старте 10:00, в конце 00:00)
    const t = Math.max(0, Math.ceil(st.timeLeft - 1e-9));
    const timer = `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
    if (timer !== m.timer) {
      m.timer = timer;
      if (this.elTimer) this.elTimer.textContent = timer;
    }

    // полосы счёта: союзники растут справа налево, враг — слева направо (якоря в CSS), ширина — доля от максимума
    const ally = clamp(st.allyScore / st.allyMax, 0, 1) * 100;
    const enemy = clamp(st.enemyScore / st.enemyMax, 0, 1) * 100;
    if (Math.abs(ally - m.ally) > 0.01) {
      m.ally = ally;
      if (this.elBarAlly) this.elBarAlly.style.width = `${ally.toFixed(2)}%`;
    }
    if (Math.abs(enemy - m.enemy) > 0.01) {
      m.enemy = enemy;
      if (this.elBarEnemy) this.elBarEnemy.style.width = `${enemy.toFixed(2)}%`;
    }

    // ряд квадратиков точек (сейчас одна — «A»)
    const points = st.points || [st.point];
    while (this.pointEls.length < points.length) this.addPointSquare();
    points.forEach((p, i) => {
      const el = this.pointEls[i];
      if (el.owner !== p.owner) {
        el.owner = p.owner;
        el.root.className = `mh-point ${p.owner}`; // цвет по владельцу, перекраска — CSS transition 0.5 с
      }
      const pct = Math.round(Math.abs(p.value) * 1000) / 10; // заливка снизу вверх пропорционально |value|
      if (pct !== el.fillPct) {
        el.fillPct = pct;
        el.fill.style.height = `${pct}%`;
      }
      if (p.label !== el.label) {
        el.label = p.label;
        el.letter.textContent = p.label;
      }
    });

    // полоса захвата: видна, только когда игрок в зоне одной из точек
    const mine = points.find((p) => p.playerInZone);
    if (!!mine !== m.barShown) {
      m.barShown = !!mine;
      this.elCaptureBar?.classList.toggle('show', !!mine); // opacity + translateY 6 px, 0.3 с (CSS)
    }
    if (mine) {
      // заполнено round(|value| · 20) сегментов; цвет — по стороне, которая ведёт (знак value)
      const n = Math.round(Math.abs(mine.value) * this.captureSegs.length);
      const side = mine.value > 0 ? 'ally' : mine.value < 0 ? 'enemy' : '';
      if (n !== m.segs) {
        m.segs = n;
        // Заполнение идёт СПРАВА НАЛЕВО: горят n ПРАВЫХ сегментов, а новая ячейка при росте прогресса зажигается слева от уже
        // горящих. Плавность границы — CSS-переход 0.15 с на каждом сегменте (index.html: #captureSegs i), а не щелчок.
        const total = this.captureSegs.length;
        this.captureSegs.forEach((seg, i) => seg.classList.toggle('on', i >= total - n));
      }
      if (side !== m.side) {
        m.side = side;
        if (this.elCaptureBar) this.elCaptureBar.classList.toggle('ally', side === 'ally');
        if (this.elCaptureBar) this.elCaptureBar.classList.toggle('enemy', side === 'enemy');
      }
      if (!!mine.contested !== m.contested) {
        m.contested = !!mine.contested;
        this.elCaptureBar?.classList.toggle('contested', m.contested); // горящие сегменты плавно пульсируют, статус — янтарный
      }
      // Строка статуса над сегментами: при равных силах — «БЛОКИРОВКА [ ! ]», иначе — процент захвата (та же величина, что на сегментах)
      const status = m.contested ? 'БЛОКИРОВКА [ ! ]' : `ЗАХВАТ [ ${Math.round(Math.abs(mine.value) * 100)}% ]`;
      if (status !== m.status) {
        m.status = status;
        if (this.elCaptureStatus) this.elCaptureStatus.textContent = status;
      }
    }
  }

  /** Добавляет в ряд под таймером ещё один квадратик точки: рамка, заливка снизу вверх и буква поверх. */
  addPointSquare() {
    const root = document.createElement('div');
    root.className = 'mh-point neutral';
    const fill = document.createElement('div');
    fill.className = 'pf';
    const letter = document.createElement('span');
    letter.className = 'pl';
    letter.textContent = String.fromCharCode(65 + this.pointEls.length); // A, B, C… до прихода label из состояния
    root.append(fill, letter);
    if (this.elPoints) this.elPoints.append(root);
    this.pointEls.push({ root, fill, letter, owner: 'neutral', fillPct: -1, label: letter.textContent });
  }

  // ───────────── маркер орудия ─────────────

  updateGunMarker(dt) {
    const { tank, cam, projectiles, cur, prev, smooth } = this;
    const pad = HUD_CONFIG.edgePadding;
    const w = window.innerWidth;
    const h = window.innerHeight;
    const camera = cam.aimCamera; // поза и FOV без тряски

    // 2. Точка попадания. Дуло и направление ствола — из актуальных матриц (ось −Z узла дула);
    //    танк стрелка в луч не попадает (ignore = tank).
    tank.getMuzzle(this.muzzle, this.dir);
    const hit = projectiles.predictImpact(this.muzzle, this.dir, tank.config.weapon, this.raw, tank, this.aimRange);
    this.marker.hit = hit;

    // Страховка: точка должна быть конечной и впереди/рядом с танком. Если расчёт не дал валидной точки —
    // показываем направление ствола: muzzle + dir · noHitDistance.
    const d2 = this.raw.distanceTo(this.muzzle);
    if (!Number.isFinite(d2) || d2 < 1e-3) {
      this.raw.copy(this.muzzle).addScaledVector(this.dir, HUD_CONFIG.noHitDistance);
    }
    this.marker.distance = Math.round(this.raw.distanceTo(this.muzzle));

    // 3. В пространство камеры → экран
    toScreen(this.raw, camera, w, h, cur);

    // Куда ставить маркер: перед камерой — на точку, прижатую к границам экрана; за спиной — на край в её сторону.
    let tx;
    let ty;
    let edge;
    if (!cur.behind) {
      tx = clamp(cur.x, pad, w - pad);
      ty = clamp(cur.y, pad, h - pad);
      edge = tx !== cur.x || ty !== cur.y;
    } else {
      let dx = cur.dirX;
      let dy = cur.dirY;
      if (Math.hypot(dx, dy) < 1e-6) { dx = 0; dy = 1; } // направление не определено — ставим вниз экрана
      const k = Math.max(Math.abs(dx) / (w / 2 - pad), Math.abs(dy) / (h / 2 - pad));
      tx = w / 2 + dx / k;
      ty = h / 2 + dy / k;
      edge = true;
    }

    // В прицеле маркер не выходит за круг оптики (иначе его закроет чёрная виньетка вместе с кольцом перезарядки).
    if (this.scopeOpacity > 0.5) {
      const lim = this.reticle.R - HUD_CONFIG.scopeMarkerPadding;
      const dx = tx - w / 2;
      const dy = ty - h / 2;
      const d = Math.hypot(dx, dy);
      if (d > lim) {
        tx = w / 2 + (dx / d) * lim;
        ty = h / 2 + (dy / d) * lim;
        edge = true;
      }
    }

    // 4. Сглаживание экранных координат.
    if (!this.hasPrev || cur.behind !== prev.behind) {
      smooth.x = tx; // первый кадр или точка перешла между «перед камерой» и «за спиной» — переносим сразу
      smooth.y = ty;
    } else {
      if (!cur.behind && !prev.behind) {
        // Камера повернулась или сместилась: куда за это время на экране сдвинулась бы прошлая точка?
        // На столько же сдвигаем и сглаженный маркер — иначе он отставал бы от картинки при повороте мыши.
        // Только пока точка в поле зрения (с запасом): у самого края проекция растёт до бесконечности,
        // а за экраном маркер и так прижат к краю и сдвигать его не нужно.
        toScreen(this.prevRaw, camera, w, h, this.tmp);
        if (!this.tmp.behind && inView(prev.x, prev.y, w, h) && inView(this.tmp.x, this.tmp.y, w, h)) {
          smooth.x += this.tmp.x - prev.x;
          smooth.y += this.tmp.y - prev.y;
        }
      }
      smooth.x = damp(smooth.x, tx, HUD_CONFIG.markerSmoothing, dt);
      smooth.y = damp(smooth.y, ty, HUD_CONFIG.markerSmoothing, dt);
    }
    prev.x = cur.x;
    prev.y = cur.y;
    prev.behind = cur.behind;
    this.prevRaw.copy(this.raw);
    this.hasPrev = true;

    // 5. В DOM
    const half = HUD_CONFIG.markerSize / 2;
    const px = Math.round(smooth.x * 10) / 10;
    const py = Math.round(smooth.y * 10) / 10;
    if (this.elMarker) this.elMarker.style.display = 'block';
    if (this.elMarker) this.elMarker.style.transform = `translate3d(${px - half}px, ${py - half}px, 0)`;
    if (this.elMarker) this.elMarker.classList.toggle('edge', edge);

    const m = this.marker;
    m.rawX = tx;
    m.rawY = ty;
    m.x = px;
    m.y = py;
    m.edge = edge;
    m.behind = cur.behind;
  }
}
