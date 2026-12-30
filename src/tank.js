// tank.js — ЛОГИКА танка: движение корпуса с инерцией, башня, ствол, столкновения.
//
// Принципы (чтобы позже перенести в Godot):
//   • Состояние танка — обычные числа (x, z, heading, speed, ...). Three.js нужен только в
//     applyToRig(), где состояние записывается в узлы визуальной модели.
//   • Все цифры берутся из config (tankConfig.js). Здесь нет «магических» значений поведения.
//   • Танк получает от внешнего мира только:  controls {throttle, steer}  и  aim (yaw, pitch).
//   В Godot этот файл станет скриптом на CharacterBody3D (_physics_process).
//
// Соглашения: вперёд = -Z. Курс heading: 0 — смотрит на -Z, положительный — поворот ВЛЕВО
// (против часовой стрелки сверху), как rotation.y в Three.js и Godot.
// Вектор «вперёд» для курса h:  (-sin h, -cos h) в плоскости (x, z).

import { DEG, clamp, wrapAngle, approach, Slewer } from './mathUtils.js';

const GRAVITY = 9.81; // м/с² — для составляющей силы тяжести вдоль склона (доля — config.terrain.slopeGravity)

// Параметры устойчивости столкновений (не «характер» танка, а техническая настройка алгоритма).
const COLLISION_STEP = 0.2; // м — максимум пути за один подшаг (меньше радиуса кругов корпуса)
const MAX_SUBSTEPS = 60; // потолок числа подшагов за кадр
const DEPENETRATION_ITERATIONS = 8; // проходов выталкивания за подшаг
const MAX_PUSH = 0.5; // м — максимум выталкивания из одного препятствия за один проход
const COLLISION_TOLERANCE = 0.0005; // м — на столько поворот может «углубить» корпус и всё равно считаться свободным

// Дорожный просвет (rideHeight / suspensionOffset): +10 см ПОВЕРХ базового подъёма config.terrain.lift.
// Причина бага: сетка земли построена с ячейкой 2 м, и её треугольники лежат не точно на гладкой формуле
// getGroundHeight (хорда ячейки на выпуклом участке ниже формулы, на вогнутом — выше). Даже правильная посадка
// по 4 опорам давала заход низа траков под полигоны до 1.1 см в ~3 % положений, а на старой посадке по 5 точкам —
// до 4.9 см в 26 % положений. Замер по всей карте (шаг 3 м × 8 курсов, полосы 0.6 × 4.4 м):
// с этой добавкой траки не заходят под меш НИГДЕ, минимальный зазор — 8.9 см.
// Если захочется прижать танк к земле вплотную — уменьшать эту одну константу (например, до 0.05).
const RIDE_HEIGHT_BOOST = 0.1; // м

export class Tank {
  /**
   * @param {object} config — запись из TANK_CONFIGS
   * @param {import('./tankModel.js').TankRig} rig — визуальная модель (заглушка или GLB)
   * @param {{x?: number, z?: number, heading?: number}} spawn
   */
  constructor(config, rig, spawn = {}) {
    this.config = config;
    this.rig = rig;

    // ── состояние корпуса ──
    this.x = spawn.x ?? 0;
    this.z = spawn.z ?? 0;
    this.heading = spawn.heading ?? 0; // рад
    this.speed = 0; // м/с вдоль корпуса, + вперёд
    this.yawRate = 0; // рад/с, + влево

    // ── башня и ствол (углы башни — в МИРОВЫХ координатах, чтобы башня «держала» направление,
    //    пока корпус поворачивается; относительный угол считаем при записи в модель) ──
    this.turret = new Slewer({
      maxRate: config.turretTurnSpeed * DEG,
      accel: config.turretTurnAcceleration * DEG,
      wrap: true,
      value: this.heading,
    });
    this.gun = new Slewer({
      maxRate: config.gunPitchSpeed * DEG,
      accel: config.gunPitchAcceleration * DEG,
      min: -config.gunDepression * DEG,
      max: config.gunElevation * DEG,
    });
    this.aimYaw = this.heading;
    this.aimPitch = 0;

    // ── служебное ──
    this.leftTrackSpeed = 0;
    this.rightTrackSpeed = 0;
    this.inContact = false;
    // Визуальная подвеска. pitch качается ТОЛЬКО от отдачи выстрела (tryFire) — от газа и торможения корпус не клюёт;
    // roll — крен наружу в повороте. Наклон по рельефу хранится отдельно (this.terrain).
    this.tilt = { pitch: 0, pitchVel: 0, roll: 0, rollVel: 0 };

    // ── посадка на рельеф (считается в updateTerrain по world.getGroundHeight) ──
    // y — высота центра корпуса (низ гусениц); terrain.pitch/roll — наклон ШАССИ вместе с землёй
    // (pitch > 0 — впереди подъём, roll > 0 — правый борт выше). Подвеска (tilt) добавляет поверх этого только крен в повороте и отдачу.
    this.y = 0;
    this.terrain = { pitch: 0, roll: 0 };
    rig.root.rotation.order = 'YXZ'; // курс, затем тангаж, затем крен — так наклон считается в осях корпуса

    // ── орудие: перезарядка и откат (параметры — config.weapon) ──
    this.reloadLeft = 0; // с до готовности; 0 = заряжено (на старте орудие заряжено)
    this.recoilTime = Infinity; // с с момента последнего выстрела (Infinity = выстрелов ещё не было)

    this.applyToRig(0);
  }

  /** Один раз при появлении: посадить танк на землю в точке спавна и сразу записать позу в модель. */
  snapToGround(world) {
    this.updateTerrain(world);
    this.applyToRig(0);
  }

  /** Куда игрок хочет навести орудие (мировые углы, рад; pitch + вверх). */
  setAim(yaw, pitch) {
    this.aimYaw = yaw;
    this.aimPitch = pitch;
  }

  get turretYaw() { return this.turret.value; }
  get gunPitch() { return this.gun.value; }

  // ───────────────────────────── орудие ─────────────────────────────

  /** Заряжено ли орудие. */
  get isReady() { return this.reloadLeft <= 0; }

  /** Прогресс перезарядки 0..1 (1 — готово). */
  get reloadProgress() {
    const t = this.config.weapon.reloadTime;
    return t > 0 ? clamp(1 - this.reloadLeft / t, 0, 1) : 1;
  }

  /**
   * Реальная точка дула и направление ствола в МИРОВЫХ координатах (с учётом поворота башни,
   * подъёма ствола и наклона корпуса) — не взгляд камеры.
   * outPos / outDir — объекты с методами THREE.Vector3; outDir получается единичным.
   * Требование к модели: узел muzzle смотрит «вперёд» по -Z (см. контракт в tankModel.js).
   */
  getMuzzle(outPos, outDir) {
    const m = this.rig.muzzle;
    m.updateWorldMatrix(true, false);
    m.getWorldPosition(outPos);
    m.getWorldDirection(outDir).negate(); // getWorldDirection отдаёт +Z узла, ствол смотрит в -Z
  }

  /**
   * Попытка выстрела. Если идёт перезарядка — возвращает false и ничего не меняет.
   * Иначе: запускает перезарядку и откат ствола, даёт толчок корпусу, записывает дуло в outPos/outDir
   * и возвращает true. Сам снаряд и эффекты создаёт вызывающий код (main.js) — танк о них не знает.
   */
  tryFire(outPos, outDir) {
    if (this.reloadLeft > 0) return false;
    const w = this.config.weapon;

    this.getMuzzle(outPos, outDir);

    this.reloadLeft = w.reloadTime;
    this.recoilTime = 0;

    // Толчок корпуса: отдача направлена ПРОТИВ ствола. Раскладываем по осям корпуса:
    // выстрел вперёд (rel = 0) — нос приподнимается; в сторону — корпус кренится в сторону отдачи.
    const rel = wrapAngle(this.turret.value - this.heading); // азимут башни относительно корпуса
    this.tilt.pitchVel += w.hullKick * Math.cos(rel);
    this.tilt.rollVel += -w.hullKick * Math.sin(rel);
    return true;
  }

  /** Текущий откат ствола назад, м: быстро назад, потом плавно обратно. */
  get recoilOffset() {
    const w = this.config.weapon;
    const t = this.recoilTime;
    if (t < w.recoilBackTime) {
      const u = t / w.recoilBackTime;
      return w.recoilDistance * (1 - (1 - u) * (1 - u));
    }
    const u = (t - w.recoilBackTime) / w.recoilReturnTime;
    if (u >= 1) return 0;
    return w.recoilDistance * (1 - u * u * (3 - 2 * u));
  }

  /**
   * @param {number} dt — секунды
   * @param {{throttle: number, steer: number}} controls — throttle: +1 вперёд / -1 назад; steer: +1 влево / -1 вправо
   * @param {import('./world.js').World} world
   */
  update(dt, controls, world) {
    if (dt <= 0) return;

    // Таймеры орудия
    this.reloadLeft = Math.max(0, this.reloadLeft - dt);
    this.recoilTime += dt;

    const prevHeading = this.heading;
    this.updateHull(dt, controls);
    // Поворот «в стену» не выталкивает танк назад и в сторону — он просто блокируется.
    this.blockRotationIntoObstacles(prevHeading, world);

    // Движение вдоль курса корпуса (гусеничная машина не «дрейфует» боком) — короткими подшагами,
    // после каждого препятствия выталкиваем только из самого препятствия. Отскока нет.
    this.moveAndCollide(dt, world);

    // Посадка на рельеф для новой позиции: высота и наклон шасси (до подвески и стабилизатора).
    this.updateTerrain(world);

    // Подвеска считается ДО башни и ствола: стабилизатор берёт наклон корпуса этого же кадра.
    this.updateSuspension(dt);

    this.turret.update(this.aimYaw, dt);
    // Стабилизатор: ствол в корпусе доворачивается на минус наклон корпуса, и в мире он остаётся там,
    // куда целится игрок, пока корпус качается на подвеске.
    this.gun.update(this.aimPitch - this.config.gunStabilizer * this.hullElevationAtTurret(), dt);

    // Скорости гусениц: при повороте влево (yawRate > 0) левая гусеница медленнее, правая быстрее.
    const half = this.config.trackGauge / 2;
    this.leftTrackSpeed = this.speed - this.yawRate * half;
    this.rightTrackSpeed = this.speed + this.yawRate * half;

    this.applyToRig(dt);
  }

  /**
   * На сколько (рад) наклон корпуса поднимает горизонтальный ствол, направленный в сторону башни. Тангаж корпуса
   * поднимает ствол, смотрящий вперёд, и опускает смотрящий назад; крен — ствол, смотрящий вбок.
   * Наклон корпуса = рельеф (terrain) + качание подвески (tilt). Точно: высота единичного вектора ствола
   * после поворотов Rx(pitch)·Rz(roll):  sin Δ = cos(a)·sin(p) − sin(a)·sin(r)·cos(p),  a — азимут башни
   * относительно корпуса (+ влево). При малых углах это pitch·cos(a) − roll·sin(a).
   */
  hullElevationAtTurret() {
    const a = wrapAngle(this.turret.value - this.heading);
    const p = this.tilt.pitch + this.terrain.pitch;
    const r = this.tilt.roll + this.terrain.roll;
    return Math.asin(clamp(Math.cos(a) * Math.sin(p) - Math.sin(a) * Math.sin(r) * Math.cos(p), -1, 1));
  }

  // ───────────────────────────── корпус ─────────────────────────────

  updateHull(dt, controls) {
    const c = this.config;
    const throttle = clamp(controls.throttle, -1, 1);
    const steer = clamp(controls.steer, -1, 1);

    // --- Склон: составляющая силы тяжести вдоль корпуса. pitch > 0 — впереди подъём, и она тормозит езду вперёд;
    // на спуске, наоборот, разгоняет. Применяем ДО тяги и трения: у стоящего танка на пологом склоне сила
    // меньше трения качения (rollingResistance), поэтому он остаётся на месте и не сползает.
    this.speed -= c.terrain.slopeGravity * GRAVITY * Math.sin(this.terrain.pitch) * dt;

    // --- Продольное движение: ускорение = сила / масса ---
    const dir = Math.sign(throttle);
    const movingAgainstThrottle = dir !== 0 && this.speed * dir < -0.1;

    if (dir === 0 || movingAgainstThrottle) {
      // Накат (клавиш нет) или торможение (жмём в сторону, противоположную движению).
      const force = dir === 0 ? c.rollingResistance : c.brakeForce + c.rollingResistance;
      const dv = (force / c.mass) * dt;
      this.speed = Math.abs(this.speed) <= dv ? 0 : this.speed - Math.sign(this.speed) * dv;
    } else {
      // Разгон. Тяга падает по мере приближения к максимальной скорости.
      const vmax = dir > 0 ? c.maxForwardSpeed : c.maxReverseSpeed;
      const ratio = this.speed * dir > 0 ? clamp(Math.abs(this.speed) / vmax, 0, 1) : 0;
      const force = c.engineForce * (1 - ratio ** 3);
      this.speed += dir * (force / c.mass) * dt;
    }
    this.speed = clamp(this.speed, -c.maxReverseSpeed, c.maxForwardSpeed);

    // --- Поворот корпуса: целевая угловая скорость + инерция (угловое ускорение) ---
    // Защёлка направления (turnBlockDir, ставится в blockRotationIntoObstacles): упёршись в стену,
    // танк не разгоняет поворот в неё заново каждый кадр — иначе получаются «тараны»
    // (разгон → блок → сброс в 0 → снова разгон), и корпус мелко дёргается у стены.
    if (this.turnBlockDir === undefined) this.turnBlockDir = 0;
    if (steer === 0 || steer * this.turnBlockDir < 0) this.turnBlockDir = 0; // отпустили клавишу / нажали противоположную
    const latched = steer * this.turnBlockDir > 0;
    const speedRatio = clamp(Math.abs(this.speed) / c.maxForwardSpeed, 0, 1);
    const turnScale = 1 - c.turnSpeedLossAtMaxSpeed * speedRatio; // на скорости поворачивается хуже
    const targetRate = latched ? 0 : steer * c.hullTurnSpeed * DEG * turnScale;
    // Упёршись в стену, остаток угловой скорости гасим затуханием, а не ускорением: ускорением он бы
    // снова «дожимал» в препятствие.
    const rateAccel = (steer !== 0 && !latched ? c.hullTurnAcceleration : c.hullTurnDamping) * DEG;
    this.yawRate = approach(this.yawRate, targetRate, rateAccel * dt);
    this.heading = wrapAngle(this.heading + this.yawRate * dt);
  }

  // ───────────────────────────── столкновения ─────────────────────────────
  // Принципы: танк весит десятки тонн, поэтому
  //   • отскока НЕТ: скорость при ударе только гасится (никогда не меняет знак), а выталкивание из
  //     препятствия — это чисто геометрическое «вынуть из стены», без импульса;
  //   • лобовой удар — линейная скорость сразу 0; удар по касательной — танк скользит вдоль препятствия;
  //   • сдавать назад (S) можно сразу, в том числе когда упёрся в стену;
  //   • поворот корпуса «в стену» блокируется (корпус не «шоркает» и не отлетает от стены).

  /** Суммарная глубина проникновения всех кругов корпуса во все препятствия при заданном курсе, м. */
  penetration(world, heading) {
    const fx = -Math.sin(heading);
    const fz = -Math.cos(heading);
    let total = 0;
    for (const circle of this.config.collisionCircles) {
      for (const ct of world.collideCircle(this.x + fx * circle.along, this.z + fz * circle.along, circle.radius)) {
        total += ct.depth;
      }
    }
    return total;
  }

  /**
   * Если поворот за этот кадр загнал бы корпус глубже в препятствие — отменяем поворот, гасим
   * угловую скорость и ЗАЩЁЛКИВАЕМ это направление до отпускания клавиши или нажатия противоположной
   * (пока игрок держит клавишу в стену, повторных «таранов» нет). Повороту ОТ препятствия ничто не мешает.
   */
  blockRotationIntoObstacles(prevHeading, world) {
    if (this.turnBlockDir === undefined) this.turnBlockDir = 0;

    if (this.heading === prevHeading) {
      // В этом кадре поворота нет. Если направление защёлкнуто, но место в эту сторону уже появилось
      // (танк отъехал от стены), защёлку снимаем — иначе удерживаемая клавиша не работала бы на свободе.
      // Пробник — шаг на полной скорости разворота за один кадр 60 Гц: защёлка держится, пока в стену
      // не влезает даже такой шаг, и снимается, как только влезает.
      if (this.turnBlockDir !== 0) {
        const probe = wrapAngle(this.heading + this.turnBlockDir * this.config.hullTurnSpeed * DEG / 60);
        if (this.penetration(world, probe) <= this.penetration(world, this.heading) + COLLISION_TOLERANCE) {
          this.turnBlockDir = 0;
        }
      }
      return;
    }

    const before = this.penetration(world, prevHeading);
    const after = this.penetration(world, this.heading);
    if (after > before + COLLISION_TOLERANCE) {
      this.turnBlockDir = Math.sign(this.heading - prevHeading);
      this.heading = prevHeading;
      this.yawRate = 0;
    }
  }

  /**
   * Выталкивает корпус из препятствий (несколько проходов: выталкивание из одного может задеть другое,
   * а в вогнутом углу между двумя стенами нужно несколько итераций, чтобы разойтись с обеими).
   * Возвращает накопленную нормаль (взвешенную глубиной) или null, если контактов не было.
   * Нормаль направлена ОТ препятствия к танку.
   */
  depenetrate(world) {
    let nx = 0;
    let nz = 0;
    let hit = false;
    for (let iter = 0; iter < DEPENETRATION_ITERATIONS; iter++) {
      const fx = -Math.sin(this.heading);
      const fz = -Math.cos(this.heading);
      for (const circle of this.config.collisionCircles) {
        const cx = this.x + fx * circle.along;
        const cz = this.z + fz * circle.along;
        for (const ct of world.collideCircle(cx, cz, circle.radius)) {
          const push = Math.min(ct.depth, MAX_PUSH); // страховка: никогда не «выстреливаем» танк из препятствия
          this.x += ct.nx * push;
          this.z += ct.nz * push;
          if (iter === 0) {
            nx += ct.nx * ct.depth;
            nz += ct.nz * ct.depth;
            hit = true;
          }
        }
      }
    }
    return hit ? { nx, nz } : null;
  }

  moveAndCollide(dt, world) {
    const c = this.config;
    const fx = -Math.sin(this.heading);
    const fz = -Math.cos(this.heading);
    const speedBefore = this.speed;

    // Подшаги: за один шаг танк проходит не больше COLLISION_STEP, поэтому глубоко в препятствие он
    // зайти не может (иначе на большой скорости или при скачке dt его выбросило бы «не с той стороны»).
    // Скорость — вдоль поверхности склона, а коллизии и координаты — в плоскости XZ: проекция = cos(наклона).
    const total = speedBefore * dt * Math.cos(this.terrain.pitch);
    const steps = Math.min(MAX_SUBSTEPS, Math.max(1, Math.ceil(Math.abs(total) / COLLISION_STEP)));
    const stepLen = total / steps;

    let nx = 0;
    let nz = 0;
    let hit = false;
    for (let i = 0; i < steps; i++) {
      this.x += fx * stepLen;
      this.z += fz * stepLen;
      const n = this.depenetrate(world);
      if (n) {
        nx += n.nx;
        nz += n.nz;
        hit = true;
      }
    }

    if (hit) {
      const len = Math.hypot(nx, nz) || 1;
      nx /= len;
      nz /= len;
      // f·n: −1 — лоб в стену, 0 — касательная. Скорость «в стену», если speed·(f·n) < 0.
      const alignment = fx * nx + fz * nz;
      const a = Math.abs(alignment);
      if (this.speed * alignment < 0) {
        if (a > 0.95) {
          this.speed = 0; // лобовой удар: линейная скорость сбрасывается в 0, никакого отскока
        } else if (!this.inContact) {
          this.speed *= 1 - a * a; // удар под углом: теряем составляющую, направленную в препятствие
        } else {
          // Скольжение вдоль препятствия: трение тормозит корпус.
          this.speed = approach(this.speed, 0, c.contactDrag * a * dt);
          // Почти лоб: скорость гасится быстро, танк «встаёт».
          const headOn = clamp((a - 0.8) / 0.2, 0, 1);
          this.speed *= Math.exp(-headOn * c.contactStopRate * dt);
        }
      }
      // Столкновение никогда не разворачивает движение: знак скорости сохраняется или скорость = 0.
      if (speedBefore * this.speed < 0) this.speed = 0;
    }
    this.inContact = hit;
  }

  // ───────────────────────────── посадка на рельеф ─────────────────────────────

  /**
   * Высота и наклон шасси по рельефу — по 4 ОПОРНЫМ ТОЧКАМ КАТКОВ, а не по одной точке центра.
   * Опоры — углы пятна контакта гусениц: передний и задний край левой и правой гусеницы
   * (полубаза terrain.wheelBase / 2 вперёд-назад, полколеи trackGauge / 2 влево-вправо).
   *   • тангаж — перепад СРЕДНЕЙ высоты передней пары катков и задней: склон под носом больше не «клюёт»
   *     корпус так, что траки задней части уходят в грунт;
   *   • крен — перепад средней высоты правой пары и левой: на диагональном склоне одна гусеница не тонет
   *     относительно другой (проверка по одной линии вдоль курса этого не видит — отсюда и был баг).
   * Плоскость через 4 угла — это и есть поверхность, на которой стоят траки.
   * Высота y подбирается так, чтобы НИ ОДНА опора не оказалась ниже земли (танк стоит на самой высокой из
   * четырёх точек), плюс базовый запас lift из конфига и добавка RIDE_HEIGHT_BOOST — дорожный просвет.
   * Точка центра тоже участвует в max: на вогнутом перегибе (чаша/ложбина) плоскость по углам может пройти
   * ниже грунта под серединой корпуса.
   */
  updateTerrain(world) {
    const T = this.config.terrain;
    const gauge = this.config.trackGauge;
    const fx = -Math.sin(this.heading);
    const fz = -Math.cos(this.heading);
    const rx = Math.cos(this.heading);
    const rz = -Math.sin(this.heading);
    const hl = T.wheelBase / 2; // половина базы: где стоят передние и задние опорные катки
    const hw = gauge / 2; // половина колеи: где проходят левая и правая гусеницы

    // 4 угла пятна контакта: FL/FR — передний край, BL/BR — задний.
    const gFL = world.getGroundHeight(this.x + fx * hl - rx * hw, this.z + fz * hl - rz * hw);
    const gFR = world.getGroundHeight(this.x + fx * hl + rx * hw, this.z + fz * hl + rz * hw);
    const gBL = world.getGroundHeight(this.x - fx * hl - rx * hw, this.z - fz * hl - rz * hw);
    const gBR = world.getGroundHeight(this.x - fx * hl + rx * hw, this.z - fz * hl + rz * hw);
    const gC = world.getGroundHeight(this.x, this.z);

    const pitch = Math.atan2((gFL + gFR) / 2 - (gBL + gBR) / 2, T.wheelBase);
    const roll = Math.atan2((gFR + gBR) / 2 - (gFL + gBL) / 2, gauge);
    this.terrain.pitch = pitch;
    this.terrain.roll = roll;

    // Высота угла относительно центра при такой посадке: dy = a·sin(roll)·cos(pitch) + b·sin(pitch),
    // где a — смещение вправо (борт), b — вперёд (база). Отсюда требуемая высота центра: y = ground − dy.
    const sp = Math.sin(pitch);
    const cp = Math.cos(pitch);
    const sr = Math.sin(roll);
    const dyF = hl * sp; // подъём переднего края над задним
    const dyR = hw * sr * cp; // подъём правого борта над левым
    const yFL = gFL + dyR - dyF;
    const yFR = gFR - dyR - dyF;
    const yBL = gBL + dyR + dyF;
    const yBR = gBR - dyR + dyF;
    this.y = Math.max(yFL, yFR, yBL, yBR, gC) + T.lift + RIDE_HEIGHT_BOOST;
  }

  // ───────────────────────────── подвеска (визуальная) ─────────────────────────────
  // Наклон применяется только к rig.body (корпус + башня). Гусеницы в body не входят и стоят на земле
  // (наклоняются вместе с рельефом — см. applyToRig). Подвеска качает корпус ПОВЕРХ наклона земли, но только в двух случаях:
  //   • крен наружу в повороте (центростремительное ускорение);
  //   • краткий толчок отдачи при выстреле (tryFire кладёт импульс в tilt.pitchVel / tilt.rollVel).
  // От ГАЗА И ТОРМОЖЕНИЯ корпус не наклоняется вообще: цель продольного угла всегда 0, а ускорение (производная скорости)
  // в подвеску не подаётся. Пружина по тангажу остаётся только как демпфер отдачи — без выстрела tilt.pitch === 0 строго.

  updateSuspension(dt) {
    const s = this.config.suspension;
    const maxA = s.maxTiltAngle * DEG;
    const t = this.tilt;

    // Центростремительное ускорение при повороте.
    const lat = clamp(this.speed * this.yawRate, -8, 8);

    const targetPitch = 0; // никакого «приседания» от разгона и «клевка» от торможения
    const targetRoll = clamp(-lat * s.rollPerLatAccel, -maxA, maxA); // в повороте кренится наружу

    t.pitchVel += (s.stiffness * (targetPitch - t.pitch) - s.damping * t.pitchVel) * dt;
    t.pitch += t.pitchVel * dt;
    t.rollVel += (s.stiffness * (targetRoll - t.roll) - s.damping * t.rollVel) * dt;
    t.roll += t.rollVel * dt;

    // Жёсткий предел из конфига: пружина не может раскачать корпус сильнее maxTiltAngle.
    if (Math.abs(t.pitch) > maxA) { t.pitch = clamp(t.pitch, -maxA, maxA); t.pitchVel = 0; }
    if (Math.abs(t.roll) > maxA) { t.roll = clamp(t.roll, -maxA, maxA); t.rollVel = 0; }
  }

  // ───────────────────────────── запись в визуальную модель ─────────────────────────────

  applyToRig(dt) {
    const rig = this.rig;
    // root = шасси: стоит на рельефе (высота y) и наклонено по нему (курс → тангаж → крен, порядок 'YXZ').
    rig.root.position.set(this.x, this.y, this.z);
    rig.root.rotation.set(this.terrain.pitch, this.heading, this.terrain.roll, 'YXZ');
    rig.body.rotation.x = this.tilt.pitch; // + = нос вверх
    rig.body.rotation.z = this.tilt.roll;
    rig.turret.rotation.y = wrapAngle(this.turret.value - this.heading); // относительно корпуса
    rig.gun.rotation.x = this.gun.value; // + = ствол вверх
    if (rig.setRecoil) rig.setRecoil(this.recoilOffset); // откат ствола назад, м
    if (rig.updateTracks) rig.updateTracks(this.leftTrackSpeed, this.rightTrackSpeed, dt);
  }
}
