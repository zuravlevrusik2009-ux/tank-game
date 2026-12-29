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

// Параметры устойчивости столкновений (не «характер» танка, а техническая настройка алгоритма).
const COLLISION_STEP = 0.2; // м — максимум пути за один подшаг (меньше радиуса кругов корпуса)
const MAX_SUBSTEPS = 60; // потолок числа подшагов за кадр
const DEPENETRATION_ITERATIONS = 8; // проходов выталкивания за подшаг
const MAX_PUSH = 0.5; // м — максимум выталкивания из одного препятствия за один проход
const COLLISION_TOLERANCE = 0.0005; // м — на столько поворот может «углубить» корпус и всё равно считаться свободным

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
    this.prevSpeed = 0;
    this.tilt = { pitch: 0, pitchVel: 0, roll: 0, rollVel: 0 }; // визуальная подвеска

    // ── орудие: перезарядка и откат (параметры — config.weapon) ──
    this.reloadLeft = 0; // с до готовности; 0 = заряжено (на старте орудие заряжено)
    this.recoilTime = Infinity; // с с момента последнего выстрела (Infinity = выстрелов ещё не было)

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
    this.prevSpeed = this.speed;
  }

  /**
   * На сколько (рад) наклон корпуса поднимает ствол, направленный в сторону башни. Тангаж корпуса поднимает
   * ствол, смотрящий вперёд (cos 0 = 1), и опускает смотрящий назад; крен — ствол, смотрящий вбок.
   * Малые углы: Δ ≈ pitch·cos(a) − roll·sin(a), где a — азимут башни относительно корпуса (+ влево).
   */
  hullElevationAtTurret() {
    const a = wrapAngle(this.turret.value - this.heading);
    return this.tilt.pitch * Math.cos(a) - this.tilt.roll * Math.sin(a);
  }

  // ───────────────────────────── корпус ─────────────────────────────

  updateHull(dt, controls) {
    const c = this.config;
    const throttle = clamp(controls.throttle, -1, 1);
    const steer = clamp(controls.steer, -1, 1);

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
    const speedRatio = clamp(Math.abs(this.speed) / c.maxForwardSpeed, 0, 1);
    const turnScale = 1 - c.turnSpeedLossAtMaxSpeed * speedRatio; // на скорости поворачивается хуже
    const targetRate = steer * c.hullTurnSpeed * DEG * turnScale;
    const rateAccel = (steer !== 0 ? c.hullTurnAcceleration : c.hullTurnDamping) * DEG;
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
   * Если поворот за этот кадр загнал бы корпус глубже в препятствие — отменяем поворот и гасим
   * угловую скорость. Повороту ОТ препятствия ничто не мешает.
   */
  blockRotationIntoObstacles(prevHeading, world) {
    if (this.heading === prevHeading) return;
    const before = this.penetration(world, prevHeading);
    const after = this.penetration(world, this.heading);
    if (after > before + COLLISION_TOLERANCE) {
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
    const total = speedBefore * dt;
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

  // ───────────────────────────── подвеска (визуальная) ─────────────────────────────
  // Наклон применяется только к rig.body (корпус + башня). Гусеницы в body не входят и стоят на земле.
  // Точка наклона — origin body, он лежит на уровне низа гусениц. Пружина сама возвращает угол к нулю,
  // когда ускорение пропадает (цель наклона становится 0).

  updateSuspension(dt) {
    const s = this.config.suspension;
    const maxA = s.maxTiltAngle * DEG;
    const t = this.tilt;

    // Продольное ускорение (резкое торможение об стену тоже даёт «клевок»).
    const accel = clamp((this.speed - this.prevSpeed) / dt, -10, 10);
    // Центростремительное ускорение при повороте.
    const lat = clamp(this.speed * this.yawRate, -8, 8);

    const targetPitch = clamp(accel * s.pitchPerAccel, -maxA, maxA); // разгон — нос вверх, торможение — вниз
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
    rig.root.position.set(this.x, 0, this.z);
    rig.root.rotation.y = this.heading;
    rig.body.rotation.x = this.tilt.pitch; // + = нос вверх
    rig.body.rotation.z = this.tilt.roll;
    rig.turret.rotation.y = wrapAngle(this.turret.value - this.heading); // относительно корпуса
    rig.gun.rotation.x = this.gun.value; // + = ствол вверх
    if (rig.setRecoil) rig.setRecoil(this.recoilOffset); // откат ствола назад, м
    if (rig.updateTracks) rig.updateTracks(this.leftTrackSpeed, this.rightTrackSpeed, dt);
  }
}
