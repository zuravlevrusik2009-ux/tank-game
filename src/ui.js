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
//   • Корпус повёрнут на (курс корпуса − взгляд камеры): видно, как стоит корпус относительно того, куда вы смотрите.
//   • Башня — потомок корпуса и повёрнута на (угол башни − курс корпуса): ствол показывает ТОЧНЫЙ угол орудия к корпусу
//     (если башня доворачивается к прицелу, виден остаток доворота).
//   • Кольцо с буквами С/В/Ю/З вращается: север — это направление −Z мира (курс 0), восток — +X.
// Все углы приводятся к [−π, π) — числа в transform не растут. В SVG положительный поворот идёт ПО часовой стрелке, а
// курсы танка и камеры растут ПРОТИВ часовой (как rotation.y), поэтому в transform везде стоит минус.
//
// ── СНАЙПЕРСКИЙ ПРИЦЕЛ ───────────────────────────────────────────────────────────────────────────
//   • Когда камера переходит в прицел (cam.sniperBlend → 1), поверх сцены плавно появляется оптика: круглое поле
//     зрения с затемнением по краям (виньетка) и сетка в милах. Обычное перекрестие гаснет.
//   • Сетка построена по реальному FOV прицела: расстояние между рисками соответствует угловым милам
//     (1 мил = 1/1000 рад), т.е. риска «10» отстоит от центра ровно на 10 мил в мире (проверено проекцией).
//     Риски стоят каждые 5 мил, длинные — каждые 10, подписаны — каждые 20. По вертикали это поправки на падение
//     снаряда (на 150 м при 260 м/с снаряд падает на ≈ 11 мил), по горизонтали — упреждение на движущуюся цель.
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
  reticleMinorMil: 5, // шаг коротких рисок, мил
  reticleMajorMil: 10, // шаг длинных рисок, мил
  reticleLabelMil: 20, // шаг подписей, мил

  // тактический виджет
  twCardinalRadius: 46, // радиус, на котором стоят буквы сторон света (в единицах viewBox виджета, радиус круга = 57)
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

function svgEl(name, attrs) {
  const el = document.createElementNS(SVG_NS, name);
  for (const k in attrs) el.setAttribute(k, attrs[k]);
  return el;
}

export class Hud {
  /**
   * @param {{tank: import('./tank.js').Tank, cam: import('./camera.js').ThirdPersonCamera,
   *          projectiles: import('./projectiles.js').ProjectileSystem, title?: string}} deps
   */
  constructor({ tank, cam, projectiles, title = '' }) {
    this.tank = tank;
    this.cam = cam;
    this.projectiles = projectiles;

    this.elSpeed = document.getElementById('hudSpeed');
    this.elHint = document.getElementById('hint');
    this.elMarker = document.getElementById('gunMarker');
    this.elRing = document.getElementById('gunRing');
    this.elArc = document.getElementById('gunArc');
    this.elCrosshair = document.getElementById('crosshair');
    this.elScope = document.getElementById('scope');
    this.elReticle = document.getElementById('scopeReticle');
    document.getElementById('hudTank').textContent = title;
    this.elRing.addEventListener('animationend', () => this.elRing.classList.remove('pulse'));

    // тактический виджет
    this.elTwHull = document.getElementById('twHull');
    this.elTwTurret = document.getElementById('twTurret');
    this.elTwTicks = document.getElementById('twTicks');
    this.twCards = [
      { el: document.getElementById('twN'), deg: 0 },
      { el: document.getElementById('twE'), deg: 90 },
      { el: document.getElementById('twS'), deg: 180 },
      { el: document.getElementById('twW'), deg: 270 },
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

    // оптика прицела
    this.scopeOpacity = 0; // 0…1 — насколько проявлена оптика (для CSS и для ограничения маркера)
    this._lastScopeOpacity = -1;
    this.reticle = null; // {cx, cy, R, px(mil), pxPerMil} — геометрия сетки; заполняется в buildReticle()
    this.buildReticle();

    /** Для отладки и проверок: последние рассчитанные значения маркера. */
    this.marker = { rawX: 0, rawY: 0, x: 0, y: 0, edge: false, hit: false, behind: false, distance: 0 };
  }

  /** Подсказка «кликните, чтобы захватить мышь» показывается, пока мышь не захвачена. */
  setPointerLocked(locked) {
    this.elHint.style.display = locked ? 'none' : 'block';
  }

  /** Окно изменило размер: сетка прицела зависит от размеров экрана. */
  resize() {
    this.buildReticle();
  }

  /**
   * Вызывать ОДИН раз за кадр, строго после того как обновились танк, башня, ствол и камера.
   * @param {number} dt — секунды
   */
  update(dt) {
    // 1. Матрицы: пишем актуальные позы в matrixWorld, и только потом читаем их (дуло, камера).
    this.tank.rig.root.updateMatrixWorld(true);
    this.cam.aimCamera.updateMatrixWorld(true);

    this.updateSpeed();
    this.updateReloadRing();
    this.updateScope();
    this.updateTactical();
    this.updateGunMarker(dt);
  }

  updateSpeed() {
    const s = this.tank.speed;
    this.elSpeed.textContent = `${Math.round(Math.abs(s) * 3.6)} км/ч${s < -0.3 ? ' (назад)' : ''}`;
  }

  /**
   * Кольцо перезарядки на маркере орудия: после выстрела пустое, затем дуга заполняется по часовой стрелке
   * (длина дуги = прогресс перезарядки). Когда орудие заряжено — кольцо цельное, светло-зелёное,
   * и в момент готовности один раз пульсирует.
   */
  updateReloadRing() {
    const tank = this.tank;
    const ready = tank.isReady;
    this.elArc.style.strokeDasharray = `${(tank.reloadProgress * 100).toFixed(2)} 100`;
    this.elMarker.classList.toggle('ready', ready);
    if (ready && !this.wasReady) {
      this.elRing.classList.remove('pulse');
      void this.elRing.getBoundingClientRect(); // сбрасываем анимацию, чтобы она проигралась заново
      this.elRing.classList.add('pulse');
    }
    this.wasReady = ready;
  }

  // ───────────── тактический виджет ─────────────

  /** Риски компаса: каждые 30°, длинные — каждые 90°. Группа с ними вращается целиком (updateTactical). */
  buildTactical() {
    const g = this.elTwTicks;
    g.replaceChildren();
    for (let a = 0; a < 360; a += 30) {
      const major = a % 90 === 0;
      const r0 = major ? 50 : 53;
      const rad = (a * Math.PI) / 180;
      g.append(
        svgEl('line', {
          class: major ? 'tw-tick major' : 'tw-tick',
          x1: (r0 * Math.sin(rad)).toFixed(2),
          y1: (-r0 * Math.cos(rad)).toFixed(2),
          x2: (57 * Math.sin(rad)).toFixed(2),
          y2: (-57 * Math.cos(rad)).toFixed(2),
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
      this.elTwHull.setAttribute('transform', `rotate(${hull.toFixed(1)})`);
    }
    if (Math.abs(turret - t.turret) > 0.05) {
      t.turret = turret;
      this.elTwTurret.setAttribute('transform', `rotate(${turret.toFixed(1)})`);
    }
    if (!(Math.abs(ring - t.ring) <= 0.05)) { // не «> 0.05»: при t.ring = NaN (первый кадр) должно сработать
      t.ring = ring;
      // риски вращаются вместе с кольцом, буквы остаются вертикальными: их позицию считаем отдельно
      this.elTwTicks.setAttribute('transform', `rotate(${ring.toFixed(1)})`);
      const r = HUD_CONFIG.twCardinalRadius;
      for (const c of this.twCards) {
        const a = ((c.deg + ring) * Math.PI) / 180;
        c.el.setAttribute('x', (r * Math.sin(a)).toFixed(2));
        c.el.setAttribute('y', (-r * Math.cos(a)).toFixed(2));
      }
    }
  }

  // ───────────── снайперская оптика ─────────────

  /**
   * Строит сетку прицела (SVG) под текущий размер окна и FOV прицела. Вызывается при создании и при resize.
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
    this.elScope.style.setProperty('--scope-r', `${R.toFixed(1)}px`);

    const svg = this.elReticle;
    svg.replaceChildren();
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('width', W);
    svg.setAttribute('height', H);

    const GAP = 14; // px — пустое место вокруг центра, чтобы не закрывать цель
    const END = R * 0.985; // линии не выходят за круг оптики
    const POST_FROM = px(50); // с какого расстояния оси утолщаются («столбы» по краям поля)
    const maxMil = Math.floor((END - 8) / px(1)); // дальше этого мила риска не помещается в круг

    let axes = '';
    let posts = '';
    let ticks = '';
    // оси: влево, вправо, вниз — до столбов тонкие, потом толстые; вверх — тонкая без столба
    axes += `M ${cx - END} ${cy} L ${cx - GAP} ${cy} M ${cx + GAP} ${cy} L ${cx + END} ${cy}`;
    axes += `M ${cx} ${cy - END} L ${cx} ${cy - GAP} M ${cx} ${cy + GAP} L ${cx} ${cy + END}`;
    posts += `M ${cx - END} ${cy} L ${cx - POST_FROM} ${cy} M ${cx + POST_FROM} ${cy} L ${cx + END} ${cy}`;
    posts += `M ${cx} ${cy + POST_FROM} L ${cx} ${cy + END}`;

    const labels = [];
    for (let m = cfg.reticleMinorMil; m <= maxMil; m += cfg.reticleMinorMil) {
      const major = m % cfg.reticleMajorMil === 0;
      const half = major ? 6 : 3; // половина длины риски
      const d = px(m);
      for (const s of [-1, 1]) {
        ticks += `M ${cx + s * d} ${cy - half} L ${cx + s * d} ${cy + half}`; // на горизонтальной оси
        ticks += `M ${cx - half} ${cy + s * d} L ${cx + half} ${cy + s * d}`; // на вертикальной оси
      }
      if (m % cfg.reticleLabelMil === 0) {
        for (const s of [-1, 1]) {
          labels.push({ x: cx + s * d, y: cy + 19, anchor: 'middle', text: String(m) }); // под горизонтальной осью
          labels.push({ x: cx + 11, y: cy + s * d + 3, anchor: 'start', text: String(m) }); // справа от вертикальной
        }
      }
    }

    const halo = { fill: 'none', stroke: 'rgba(255,255,255,0.42)', 'stroke-linecap': 'butt' };
    const core = { fill: 'none', stroke: '#0c0d0b', 'stroke-linecap': 'butt' };
    svg.append(
      svgEl('path', { ...halo, 'stroke-width': 3.4, d: axes + ticks }),
      svgEl('path', { ...halo, 'stroke-width': 5, d: posts }),
      svgEl('path', { ...core, 'stroke-width': 1.2, d: axes + ticks }),
      svgEl('path', { ...core, 'stroke-width': 2.8, d: posts })
    );
    for (const l of labels) {
      const t = svgEl('text', { x: l.x, y: l.y, 'text-anchor': l.anchor, class: 'reticle-label' });
      t.textContent = l.text;
      svg.append(t);
    }
    svg.append(
      svgEl('circle', { cx, cy, r: 3.2, fill: 'rgba(255,255,255,0.55)' }),
      svgEl('circle', { cx, cy, r: 1.7, fill: '#0c0d0b' })
    );
  }

  /** Оптика проявляется вместе с переходом камеры; обычное перекрестие гаснет. */
  updateScope() {
    const t = clamp((this.cam.sniperBlend - 0.3) / 0.6, 0, 1);
    const k = t * t * (3 - 2 * t);
    this.scopeOpacity = k;
    if (Math.abs(k - this._lastScopeOpacity) > 1e-3) {
      this._lastScopeOpacity = k;
      this.elScope.style.opacity = k.toFixed(3);
      this.elCrosshair.style.opacity = (1 - k).toFixed(3);
    }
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
    const hit = projectiles.predictImpact(this.muzzle, this.dir, tank.config.weapon, this.raw, tank);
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
    this.elMarker.style.display = 'block';
    this.elMarker.style.transform = `translate3d(${px - half}px, ${py - half}px, 0)`;
    this.elMarker.classList.toggle('edge', edge);

    const m = this.marker;
    m.rawX = tx;
    m.rawY = ty;
    m.x = px;
    m.y = py;
    m.edge = edge;
    m.behind = cur.behind;
  }
}
