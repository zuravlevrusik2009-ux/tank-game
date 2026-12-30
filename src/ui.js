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
  edgePadding: 26, // px — на сколько центр маркера не подходит к краю экрана (только когда точка В кадре)
  noHitDistance: 120, // м — страховка: если точка попадания не вычислена, маркер ставится на столько вперёд по стволу
  markerViewMargin: 1.0, // NDC-запас «в кадре»: |nx|,|ny| ≤ margin. За этим пределом маркер не прижимается к краю, а гаснет
  markerFadeSpeed: 14, // 1/с — скорость плавного появления/скрытия маркера вне конуса видимости (~0.15 с)
  // 1/с — скорость, с которой HUD догоняет новую дальность сведения (damp): при переходе в прицел она едет
  // вместе с камерой, а не перескакивает. Слишком вялое сглаживание само выносит маркер с перекрестия: пока aimRange
  // отстаёт на переходе 0.15 с (175 → 300 м), точка прогноза уходит в сторону. Замеры выброса маркера в прицеле:
  // 6/с — 12.2 px (порог 6 px), 10/с — 10.5, 14/с — 8.8, 24/с — 5.7. Взято 24/с: резкий скачок дальности
  // (луч ушёл с неба в стену в паре метров) всё равно растягивается на ~6 кадров вместо телепорта.
  aimRangeSharpness: 24,

  // снайперская оптика
  scopeRadius: 0.47, // радиус круга прицела в долях от min(ширина, высота) окна
  scopeMarkerPadding: 24, // px — центр маркера орудия не подходит к краю круга прицела ближе, чем на столько
  reticleLeadMil: 10, // шаг делений упреждения по горизонтали, мил
  reticleLeadCount: 4, // сколько делений с каждой стороны
  reticleDropRangesM: [100, 200, 300, 400], // дальности, м, для которых рисуются риски падения снаряда (вниз от центра)
  reticleCenterGap: 18, // px — пустое место вокруг центра на горизонтальной оси (не закрывает цель)
  reticleChevron: { halfWidth: 10, height: 9 }, // px — размеры шеврона «^» (вершина в центре экрана)

  // режим «Захват точки»: порог, начиная с которого точка считается захваченной
  captureLockedAt: 0.999,
  // 1/с — сглаживание финала плашки захвата (--cap-lock): 0 → 1 при взятии и обратно при отборе.
  // Одна и та же резкость на весь финал: заливка, цвет и тень текста, его прозрачность и блик — производные от неё.
  captureLockSharpness: 4.5,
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

    // радар («кукла» танка): корпус, башня и строка телеметрии
    this.elTwHull = hudEl('twHull');
    this.elTwTurret = hudEl('twTurret');
    this.elTwHeading = hudEl('twHeading');
    /** Для проверок: последние углы силуэта в градусах SVG (по часовой), как записаны в transform. */
    this.tactical = { hull: 0, turret: 0, heading: '' };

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
    // Дальность сведения: ЦЕЛЬ приходит из main.js (setAimRange), а в predictImpact уходит сглаженное значение.
    // 0 — только до первого успешного сведения сессии: краткие «не посчиталось» у земли точку прогноза не двигают.
    this.aimRangeTarget = 0; // м — последняя ВАЛИДНАЯ дальность сведения
    this.aimRange = 0; // м — она же, сглаженная damp-ом (её и получает predictImpact)

    // оптика прицела
    this.scopeOpacity = 0; // 0…1 — насколько проявлена оптика (для CSS и для ограничения маркера)
    this._lastScopeOpacity = -1;
    this.reticle = null; // {cx, cy, R, px(mil), pxPerMil} — геометрия сетки; заполняется в buildReticle()
    this.buildReticle();

    // режим «Захват точки»: верхняя панель и полоса захвата (ui.js только читает срез состояния от режима)
    this.buildModeHud();

    /** Для отладки и проверок: последние рассчитанные значения маркера. */
    this.marker = { rawX: 0, rawY: 0, x: 0, y: 0, edge: false, hit: false, behind: false, inView: true, alpha: 0, distance: 0 };
    this.markerAlpha = 0; // плавно гасим маркер, когда точка попадания вне конуса видимости (позади камеры / за кадром)
    this.wasInView = null; // предыдущее состояние «в кадре»; null — ещё не считали (на первом кадре сглаживание снапим)
  }

  /**
   * Дальность, на которую сведён ствол с лучом камеры (ProjectileSystem.computeGunAim → out.range), м; 0 — сведения нет.
   * С ней маркер орудия показывает положение снаряда на этой дальности, то есть точно на линии визирования.
   */
  setAimRange(range) {
    // range = 0 значит «сведение не посчиталось» (точка вплотную / позади дула / вне досягаемости) — это НЕ «дальность
    // ноль»: цель не трогаем, остаётся последнее валидное значение. Иначе на границе у земли фликеринг aimed дёргал бы
    // точку прогноза, хотя ствол всё это время сведён на прежнюю дальность.
    if (range > 0) this.aimRangeTarget = range;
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
    if (modeState) this.updateMode(modeState, dt);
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

  // ───────────── радар («кукла» танка) ─────────────

  /**
   * Каждый кадр: поворачивает силуэт корпуса и башню со стволом, обновляет строку телеметрии.
   * Верх радара = направление взгляда камеры, поэтому корпус повёрнут на (курс − взгляд камеры), а башня — ещё на
   * угол башни относительно корпуса: ствол на приборе показывает ровно то же, что и в мире. Никаких сторон света,
   * засечек и перекрестий в приборе нет — только силуэт и цифры.
   * Углы пишутся в SVG только если изменились больше чем на 0.05° (лишних перерисовок нет).
   */
  updateTactical() {
    const { tank, cam } = this;
    const R2D = 180 / Math.PI;
    const camYaw = cam.yaw;
    const hull = -wrapAngle(tank.heading - camYaw) * R2D; // корпус относительно взгляда камеры
    const turret = -wrapAngle(tank.turret.value - tank.heading) * R2D; // башня относительно корпуса

    const t = this.tactical;
    if (Math.abs(hull - t.hull) > 0.05) {
      t.hull = hull;
      if (this.elTwHull) this.elTwHull.setAttribute('transform', `rotate(${hull.toFixed(1)})`);
    }
    if (Math.abs(turret - t.turret) > 0.05) {
      t.turret = turret;
      if (this.elTwTurret) this.elTwTurret.setAttribute('transform', `rotate(${turret.toFixed(1)})`);
    }

    // Курс в градусах: 0 — на «север» (−Z), растёт по часовой стрелке, всегда три цифры («045°»).
    const deg = Math.round((((tank.heading * R2D) % 360) + 360) % 360) % 360;
    const heading = `${String(deg).padStart(3, '0')}°`;
    if (heading !== t.heading) {
      t.heading = heading;
      if (this.elTwHeading) this.elTwHeading.textContent = heading;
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
   * Верхняя панель (шкалы очков, таймер, иконка базы) и индикатор захвата «Target Lock».
   * Разметка и стили — в index.html; здесь только поиск узлов и их кэш. Значения пишутся в DOM лишь при изменении.
   */
  buildModeHud() {
    this.elModePanel = hudEl('modePanel');
    this.elTimer = hudEl('modeTimer');
    this.elBarAlly = hudEl('barAlly');
    this.elBarEnemy = hudEl('barEnemy');
    this.elAllyValue = hudEl('barAllyValue');
    this.elEnemyValue = hudEl('barEnemyValue');
    this.elPoints = hudEl('modePoints');
    this.elCaptureBar = hudEl('captureBar');
    this.elCaptureStatus = hudEl('captureStatus');
    this.elCaptureFill = hudEl('captureFill'); // заливка прогресса внутри плашки
    this.elCaptureText = hudEl('captureText'); // текст поверх заливки
    // Терминал режима — НЕ обязательная часть интерфейса: если какого-то узла нет (другая разметка, опечатка в id),
    // играть всё равно можно. Поэтому отсутствующие узлы не роняют весь HUD, а отключают только индикатор захвата.
    const nodes = { modePanel: this.elModePanel, modeTimer: this.elTimer, barAlly: this.elBarAlly, barEnemy: this.elBarEnemy, barAllyValue: this.elAllyValue, barEnemyValue: this.elEnemyValue, modePoints: this.elPoints, captureBar: this.elCaptureBar, captureStatus: this.elCaptureStatus, captureFill: this.elCaptureFill, captureText: this.elCaptureText };
    const absent = Object.keys(nodes).filter((k) => !nodes[k]);
    this.modeHud = absent.length === 0;
    if (!this.modeHud) {
      console.warn('[HUD] нет узлов терминала режима:', absent.join(', '), '— индикатор захвата отключён, остальной интерфейс работает');
      return;
    }
    // Одноразовой вспышки с принудительным reflow больше нет: финал плашки ведёт один сглаженный параметр
    // --cap-lock, а бегущий блик — его производная в CSS. Слушатель animationend поэтому не нужен.
    this.pointEls = []; // иконки точек под таймером: {root, fill, letter, owner, fillPct, label}
    this.modeCache = {
      shown: false, timer: '', ally: -1, enemy: -1, allyPts: -1, enemyPts: -1,
      barShown: false, cap: -1, locked: false, side: '', contested: false, status: '',
      capLock: 0, // 0…1 — сглаженный финал плашки (пишется в CSS-переменную --cap-lock)
      capLockCss: -1, // последнее записанное в CSS значение (пишем только при изменении > 0.001)
      lockShown: false, // какое состояние сейчас показывает текст: false — проценты, true — «ЗАХВАЧЕНА»
    };
  }

  /**
   * Обновляет терминал по срезу GameMode.getState(): {timeLeft, allyScore, enemyScore, allyMax, enemyMax, point | points}.
   * @param {object} st — срез состояния режима
   * @param {number} [dt] — секунды с прошлого кадра; нужен для сглаживания финала плашки захвата
   */
  updateMode(st, dt = 1 / 60) {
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

    // Шкалы очков: полосы только НАПОЛНЯЮТСЯ (0 → scoreMax), числа — на внешних краях, без скобок.
    // Направление роста задано в CSS: зелёная растёт справа налево (от таймера к левому краю),
    // красная — слева направо (от таймера к правому краю).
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
    const allyPts = Math.round(st.allyScore);
    if (allyPts !== m.allyPts) {
      m.allyPts = allyPts;
      if (this.elAllyValue) this.elAllyValue.textContent = String(allyPts);
    }
    const enemyPts = Math.round(st.enemyScore);
    if (enemyPts !== m.enemyPts) {
      m.enemyPts = enemyPts;
      if (this.elEnemyValue) this.elEnemyValue.textContent = String(enemyPts);
    }

    // иконки баз под таймером (сейчас одна — «A»): буква в квадратной рамке, заливка снизу вверх
    const points = st.points || [st.point];
    while (this.pointEls.length < points.length) this.addPointSquare();
    points.forEach((p, i) => {
      const el = this.pointEls[i];
      if (el.owner !== p.owner) {
        el.owner = p.owner;
        el.root.className = `mh-point ${p.owner}`; // цвет по владельцу, перекраска — CSS transition
      }
      const pct = Math.round(Math.abs(p.value) * 1000) / 10;
      if (pct !== el.fillPct) {
        el.fillPct = pct;
        el.fill.style.height = `${pct}%`;
      }
      if (p.label !== el.label) {
        el.label = p.label;
        el.letter.textContent = p.label;
      }
    });

    // Индикатор захвата: виден, только когда игрок в зоне одной из точек.
    const mine = points.find((p) => p.playerInZone);
    if (!!mine !== m.barShown) {
      m.barShown = !!mine;
      this.elCaptureBar?.classList.toggle('show', !!mine); // выезд из-под панели: transform в маске (CSS)
      if (mine) {
        // Плашка выезжает из-под панели (0.38 с): состояние финала выставляем МОЛЧА по текущему значению, чтобы
        // при заезде на уже взятую точку не проигрывалось «взятие» с нуля.
        const v0 = clamp(Math.abs(mine.value), 0, 1);
        const locked0 = v0 >= HUD_CONFIG.captureLockedAt;
        m.capLock = locked0 ? 1 : 0;
        m.lockShown = locked0;
        m.capLockCss = -1; // заставит записать --cap-lock в этом же кадре
        m.status = '';
      }
    }
    if (mine) {
      // Прогресс |value| заливает плашку слева направо (ширина #captureFill), на 100 % — плавный финал.
      const v = clamp(Math.abs(mine.value), 0, 1);
      const locked = v >= HUD_CONFIG.captureLockedAt;
      const side = mine.value > 0 ? 'ally' : mine.value < 0 ? 'enemy' : '';
      const bar = this.elCaptureBar;

      if (Math.abs(v - m.cap) > 0.001) {
        m.cap = v;
        if (this.elCaptureFill) this.elCaptureFill.style.width = `${(v * 100).toFixed(1)}%`;
      }
      if (locked !== m.locked) {
        m.locked = locked;
        bar?.classList.toggle('locked', locked); // только семантика: всем видом финала управляет --cap-lock
      }
      if (side !== m.side) {
        m.side = side;
        bar?.classList.toggle('ally', side === 'ally');
        bar?.classList.toggle('enemy', side === 'enemy');
      }
      if (!!mine.contested !== m.contested) {
        m.contested = !!mine.contested;
        bar?.classList.toggle('contested', m.contested); // заливка и текст — янтарным
      }

      // Один ведомый параметр финала: damp 0 → 1 при взятии точки и 1 → 0 при отборе. Никаких классов-рубильников.
      m.capLock = damp(m.capLock, locked ? 1 : 0, HUD_CONFIG.captureLockSharpness, dt);
      // Текст перекидывается ровно в середине пути — там, где его прозрачность по CSS равна нулю. Сравниваем не
      // с 0.5 напрямую, а с СЕРЕДИНОЙ между текущим и следующим кадром (следующий предсказывает тот же damp):
      // так чередование кадров не может «промахнуться» мимо середины, и подмена строки всегда попадает в кадр
      // с прозрачностью |2·capLock − 1| < 0.04. Середина — одна и та же в обе стороны, отбор идёт тем же путём.
      const halfStep = (((locked ? 1 : 0) - m.capLock) * (1 - Math.exp(-HUD_CONFIG.captureLockSharpness * dt))) / 2;
      if ((m.capLock + halfStep >= 0.5) !== m.lockShown) {
        m.lockShown = m.capLock + halfStep >= 0.5;
        m.status = ''; // строка ниже пересчитается по m.lockShown и впишется в ещё невидимый текст
      }

      // CSS-переменная на плашку: только при изменении больше 0.001 (лишних записей в стиль каждый кадр нет).
      const lockCss = Math.round(m.capLock * 1000) / 1000;
      if (Math.abs(lockCss - m.capLockCss) > 0.001) {
        m.capLockCss = lockCss;
        bar?.style.setProperty('--cap-lock', lockCss.toFixed(3));
      }

      // Компактный статус: «ТОЧКА A · 45%», при блокировке — «· БЛОКИРОВКА», при взятии — «ЗАХВАЧЕНА».
      // Ветку выбирает m.lockShown (а не сырое v), поэтому строка меняется только на середине перехода.
      const label = mine.label || 'A';
      const status = m.lockShown
        ? `ТОЧКА ${label} ЗАХВАЧЕНА`
        : mine.contested
          ? `ТОЧКА ${label} · БЛОКИРОВКА`
          : `ТОЧКА ${label} · ${Math.round(v * 100)}%`;
      // Пока переход в сторону взятия идёт (класс уже locked, а текст ещё показывает проценты), строку не трогаем:
      // иначе на полкадра мелькнуло бы «· 100%» прямо перед «ЗАХВАЧЕНА».
      if (status !== m.status && locked === m.lockShown) {
        m.status = status;
        if (this.elCaptureText) this.elCaptureText.textContent = status;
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
    // Дальность сведения — непрерывная величина: damp к последней валидной цели. Скачок цели (175 ↔ 300 м при переходе
    // в прицел) превращается в плавный проезд, поэтому точка прогноза уезжает, а не телепортируется.
    this.aimRange = damp(this.aimRange, this.aimRangeTarget, HUD_CONFIG.aimRangeSharpness, dt);
    const hit = projectiles.predictImpact(this.muzzle, this.dir, tank.config.weapon, this.raw, tank, this.aimRange);
    this.marker.hit = hit;

    // Страховка: точка должна быть конечной и впереди/рядом с танком. Если расчёт не дал валидной точки —
    // показываем направление ствола: muzzle + dir · noHitDistance.
    const d2 = this.raw.distanceTo(this.muzzle);
    if (!Number.isFinite(d2) || d2 < 1e-3) {
      this.raw.copy(this.muzzle).addScaledVector(this.dir, HUD_CONFIG.noHitDistance);
    }
    this.marker.distance = Math.round(this.raw.distanceTo(this.muzzle));

    // 3. В пространство камеры → экран.
    //    toScreen уже считает cur.behind = (camSpace.z > −camera.near): такую точку проецировать нельзя — знаки
    //    переворачиваются, NDC улетает, и «грубый» clamp прижимал маркер к краю/углу экрана, где он залипал.
    toScreen(this.raw, camera, w, h, cur);

    // Точка в кадре, только если она ПЕРЕД камерой (z < −near) и её NDC в пределах экрана с небольшим запасом.
    const inViewNow = !cur.behind &&
      Math.abs(cur.nx) <= HUD_CONFIG.markerViewMargin &&
      Math.abs(cur.ny) <= HUD_CONFIG.markerViewMargin;

    // Куда ставить маркер:
    //   • в кадре — на точку, прижатую к границам экрана (edge: она за краем, но направление честное);
    //   • ВНЕ кадра (позади камеры, за плоскостью near или за краем проекции) — позицию НЕ трогаем: маркер плавно
    //     гаснет до opacity 0 и не залипает в углу. Как только ствол снова войдёт в конус видимости — проявится.
    // 4. Цель маркера.
    //    В кадре — точка попадания, прижатая к границам экрана; за кадром — ТЕКУЩАЯ позиция маркера, то есть цель
    //    совпадает с ним самим: он замирает там, где был, и плавно гаснет (никакого залипания в углу).
    let tx;
    let ty;
    let edge = false;
    if (inViewNow) {
      tx = clamp(cur.x, pad, w - pad);
      ty = clamp(cur.y, pad, h - pad);
      edge = tx !== cur.x || ty !== cur.y;

      // Круг оптики ограничивает цель ДО сглаживания и одинаково каждый кадр (в обычном виде лимит не мешает:
      // там маркер и так держится у краёв экрана). Так нет скачка при переходе через порог прозрачности прицела.
      if (this.scopeOpacity > 0.01 && this.reticle) {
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
    } else {
      tx = smooth.x;
      ty = smooth.y;
    }

    // 5. Сглаживание экранных координат — ВСЕГДА через damp, без мгновенных переносов:
    //    при возврате в кадр маркер плавно догоняет новую точку, а не прыгает в неё.
    if (!this.hasPrev) {
      smooth.x = tx; // самый первый кадр: предыдущей позиции нет, прыжка не видно (маркер ещё прозрачный)
      smooth.y = ty;
    } else {
      if (inViewNow) {
        // Камера повернулась или сместилась: куда за это время на экране сдвинулась бы прошлая точка?
        // На столько же сдвигаем и сглаженный маркер — иначе он отставал бы от картинки при повороте мыши.
        toScreen(this.prevRaw, camera, w, h, this.tmp);
        if (!this.tmp.behind && inView(prev.x, prev.y, w, h) && inView(this.tmp.x, this.tmp.y, w, h)) {
          smooth.x += this.tmp.x - prev.x;
          smooth.y += this.tmp.y - prev.y;
        }
      }
      smooth.x = damp(smooth.x, tx, HUD_CONFIG.markerSmoothing, dt);
      smooth.y = damp(smooth.y, ty, HUD_CONFIG.markerSmoothing, dt);
    }
    this.wasInView = inViewNow;
    prev.x = cur.x;
    prev.y = cur.y;
    prev.behind = cur.behind;
    this.prevRaw.copy(this.raw);
    this.hasPrev = true;

    // Плавное появление/скрытие: вне конуса видимости маркер уходит в opacity 0 (никаких «прилипших» углов).
    this.markerAlpha = damp(this.markerAlpha, inViewNow ? 1 : 0, HUD_CONFIG.markerFadeSpeed, dt);

    // 5. В DOM
    const half = HUD_CONFIG.markerSize / 2;
    const px = Math.round(smooth.x * 10) / 10;
    const py = Math.round(smooth.y * 10) / 10;
    if (this.elMarker) {
      this.elMarker.style.display = 'block';
      this.elMarker.style.transform = `translate3d(${px - half}px, ${py - half}px, 0)`;
      // Прозрачность — единственное, что управляет видимостью: за кадром маркер не «прилипает», а гаснет.
      this.elMarker.style.opacity = this.markerAlpha.toFixed(3);
      this.elMarker.style.visibility = this.markerAlpha < 0.02 ? 'hidden' : 'visible';
      this.elMarker.classList.toggle('edge', edge);
    }

    const m = this.marker;
    m.rawX = tx;
    m.rawY = ty;
    m.x = px;
    m.y = py;
    m.edge = edge;
    m.behind = cur.behind;
    m.inView = inViewNow;
    m.alpha = this.markerAlpha;
  }
}
