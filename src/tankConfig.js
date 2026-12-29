// tankConfig.js — ВСЕ параметры танков живут здесь.
// Логика (tank.js) ничего не знает о конкретных числах: чтобы сделать новый танк,
// достаточно добавить ещё один объект в TANK_CONFIGS.
// В Godot это будет Resource (TankStats.tres) или словарь, который читает скрипт танка.
//
// Единицы: метры, секунды, килограммы, ньютоны, ГРАДУСЫ (в коде переводятся в радианы).
// Направления: вперёд = -Z, вверх = +Y (так же, как в Godot).
//
// Попробовать другой танк: добавьте в адрес ?tank=light или ?tank=heavy

export const TANK_CONFIGS = {
  // ───────────────────────────── Средний танк (по умолчанию) ─────────────────────────────
  medium: {
    name: 'Средний (прототип)',

    // --- Масса и двигатель: ускорение = сила / масса ---
    mass: 36000,                 // кг
    engineForce: 190000,         // Н, тяга на малой скорости (~5.3 м/с²)
    brakeForce: 275000,          // Н, торможение «в обратную сторону» клавишей (~7.6 м/с²)
    rollingResistance: 98000,    // Н, торможение накатом при отпущенных клавишах (~2.7 м/с²)
    maxForwardSpeed: 22,         // м/с (≈ 79 км/ч)
    maxReverseSpeed: 8,          // м/с (≈ 29 км/ч)

    // --- Поворот корпуса ---
    // Скорость поворота увеличена на ~26 % (было 38 °/с). Ускорение и затухание — только на ~10 %,
    // поэтому танк отзывчивее, но разгон и остановка поворота остаются плавными (вес не теряется).
    hullTurnSpeed: 48,           // °/с — максимальная скорость поворота на месте (на ходу уменьшается, см. ниже)
    hullTurnAcceleration: 94,    // °/с² — как быстро набирается скорость поворота
    hullTurnDamping: 143,        // °/с² — как быстро поворот гасится, когда A/D отпущены
    turnSpeedLossAtMaxSpeed: 0.45, // на максимальной скорости поворот медленнее на 45 %

    // --- Башня и ствол (независимо от корпуса) ---
    turretTurnSpeed: 34,         // °/с
    turretTurnAcceleration: 80,  // °/с² — «раскачка» и торможение башни
    gunPitchSpeed: 22,           // °/с
    gunPitchAcceleration: 60,    // °/с²
    gunElevation: 18,            // ° вверх
    gunDepression: 8,            // ° вниз
    // Стабилизатор: ствол «держит» прицел, пока корпус качается на подвеске (разгон, торможение, повороты).
    // 1 — наклон корпуса на прицел не влияет, 0 — ствол качается вместе с корпусом.
    gunStabilizer: 1,

    // --- Геометрия для логики ---
    // Габариты берутся из модели (tankModel.js): колея = 2·(ширина корпуса/2 + ширина гусеницы/2) = 3.0 м,
    // габарит 3.6 × 4.5 м. Круги столкновений покрывают ширину и длину этого прямоугольника.
    trackGauge: 3.0,             // м, расстояние между центрами гусениц
    // Столкновения: несколько кругов вдоль корпуса. along — смещение вдоль оси «вперёд».
    collisionCircles: [
      { along: 0.4, radius: 1.85 },
      { along: 0, radius: 1.85 },
      { along: -0.4, radius: 1.85 },
    ],
    contactDrag: 6,              // м/с² — потеря скорости при трении о препятствие (скольжение вдоль стены)
    contactStopRate: 25,         // 1/с — как быстро гасится скорость при лобовом упоре в стену

    // --- Рельеф (tank.js → updateTerrain): посадка гусениц на землю и влияние склона на разгон ---
    terrain: {
      wheelBase: 3.7,            // м — расстояние между передней и задней опорными точками гусениц (для тангажа)
      lift: 0.02,                // м — подъём над землёй: запас на разницу между формулой рельефа и треугольниками сетки
      slopeGravity: 0.6,         // доля g, действующая вдоль склона (0 — склон не влияет на скорость, 1 — «как в жизни»)
    },

    // --- Подвеска: наклон корпуса и башни (гусеницы всегда стоят на земле, не наклоняются) ---
    // Точка наклона — на уровне низа гусениц. Наклон плавно возвращается к нулю, когда ускорение пропадает.
    suspension: {
      maxTiltAngle: 2.5,         // ° — максимальный наклон корпуса (вперёд/назад и в стороны)
      pitchPerAccel: 0.006,      // рад на 1 м/с² продольного ускорения
      rollPerLatAccel: 0.0055,   // рад на 1 м/с² бокового ускорения
      stiffness: 40,             // жёсткость пружины (как быстро наклон догоняет цель/возвращается)
      damping: 11,               // демпфирование (почти критическое — без «качелей»)
    },

    // --- Орудие (стрельба на ЛКМ) ---
    weapon: {
      reloadTime: 3.0,           // с — перезарядка
      muzzleVelocity: 260,       // м/с — начальная скорость снаряда
      gravity: 9.81,             // м/с² — гравитация, действующая на снаряд
      maxFlightTime: 8,          // с — через сколько снаряд исчезает, если ни во что не попал
      recoilDistance: 0.55,      // м — на сколько ствол откатывается назад
      recoilBackTime: 0.06,      // с — быстрый откат назад
      recoilReturnTime: 1.1,     // с — медленный возврат ствола на место
      hullKick: 0.38,            // рад/с — толчок корпуса (импульс наклона; тангаж и крен по направлению ствола)
      cameraShake: 0.5,          // 0..1 — сила тряски камеры при выстреле
      explosionSize: 1.0,        // масштаб взрыва и следа от попадания
      muzzleFlashSize: 1.0,      // масштаб вспышки и дыма у дула
    },

    // --- Параметры ВРЕМЕННОЙ модели-заглушки (в GLB-модели не нужны) ---
    // Цвет брони среднего танка не задан: берётся ARMOR_COLOR из tankModel.js (матовый тёмно-оливковый 0x424b35).
    visual: { scale: 1 },
  },

  // ───────────────────────────── Лёгкий: быстрый и резкий ─────────────────────────────
  light: {
    name: 'Лёгкий (прототип)',
    mass: 18000,
    engineForce: 158000,
    brakeForce: 190000,
    rollingResistance: 54000,
    maxForwardSpeed: 28,
    maxReverseSpeed: 11,

    hullTurnSpeed: 73,           // было 58 (+26 %)
    hullTurnAcceleration: 176,
    hullTurnDamping: 220,
    turnSpeedLossAtMaxSpeed: 0.35,

    turretTurnSpeed: 55,
    turretTurnAcceleration: 160,
    gunPitchSpeed: 30,
    gunPitchAcceleration: 100,
    gunElevation: 20,
    gunDepression: 8,
    gunStabilizer: 1,

    trackGauge: 2.64,            // 3.0 × масштаб модели 0.88
    collisionCircles: [
      { along: 0.35, radius: 1.63 },
      { along: 0, radius: 1.63 },
      { along: -0.35, radius: 1.63 },
    ],
    contactDrag: 6,
    contactStopRate: 25,

    // --- Рельеф (tank.js → updateTerrain): посадка гусениц на землю и влияние склона на разгон ---
    terrain: {
      wheelBase: 3.3,            // м — расстояние между передней и задней опорными точками гусениц (для тангажа)
      lift: 0.02,                // м — подъём над землёй: запас на разницу между формулой рельефа и треугольниками сетки
      slopeGravity: 0.6,         // доля g, действующая вдоль склона (0 — склон не влияет на скорость, 1 — «как в жизни»)
    },

    suspension: {
      maxTiltAngle: 3,
      pitchPerAccel: 0.0065,
      rollPerLatAccel: 0.006,
      stiffness: 50,
      damping: 10,
    },
    weapon: {
      reloadTime: 2.2,
      muzzleVelocity: 300,
      gravity: 9.81,
      maxFlightTime: 8,
      recoilDistance: 0.4,
      recoilBackTime: 0.05,
      recoilReturnTime: 0.8,
      hullKick: 0.5,
      cameraShake: 0.35,
      explosionSize: 0.7,
      muzzleFlashSize: 0.8,
    },
    visual: { scale: 0.88, hullColor: 0x8a7b4e, turretColor: 0x948558 },
  },

  // ───────────────────────────── Тяжёлый: медленный и инертный ─────────────────────────────
  heavy: {
    name: 'Тяжёлый (прототип)',
    mass: 62000,
    engineForce: 190000,
    brakeForce: 390000,
    rollingResistance: 150000,
    maxForwardSpeed: 15,
    maxReverseSpeed: 6,

    hullTurnSpeed: 30,           // было 24 (+25 %)
    hullTurnAcceleration: 50,
    hullTurnDamping: 83,
    turnSpeedLossAtMaxSpeed: 0.5,

    turretTurnSpeed: 20,
    turretTurnAcceleration: 40,
    gunPitchSpeed: 14,
    gunPitchAcceleration: 30,
    gunElevation: 15,
    gunDepression: 6,
    gunStabilizer: 1,

    trackGauge: 3.36,            // 3.0 × масштаб модели 1.12
    collisionCircles: [
      { along: 0.45, radius: 2.07 },
      { along: 0, radius: 2.07 },
      { along: -0.45, radius: 2.07 },
    ],
    contactDrag: 6,
    contactStopRate: 25,

    // --- Рельеф (tank.js → updateTerrain): посадка гусениц на землю и влияние склона на разгон ---
    terrain: {
      wheelBase: 4.2,            // м — расстояние между передней и задней опорными точками гусениц (для тангажа)
      lift: 0.02,                // м — подъём над землёй: запас на разницу между формулой рельефа и треугольниками сетки
      slopeGravity: 0.6,         // доля g, действующая вдоль склона (0 — склон не влияет на скорость, 1 — «как в жизни»)
    },

    suspension: {
      maxTiltAngle: 2,
      pitchPerAccel: 0.005,
      rollPerLatAccel: 0.0045,
      stiffness: 28,
      damping: 10,
    },
    weapon: {
      reloadTime: 4.5,
      muzzleVelocity: 230,
      gravity: 9.81,
      maxFlightTime: 8,
      recoilDistance: 0.7,
      recoilBackTime: 0.07,
      recoilReturnTime: 1.5,
      hullKick: 0.3,
      cameraShake: 0.7,
      explosionSize: 1.5,
      muzzleFlashSize: 1.3,
    },
    visual: { scale: 1.12, hullColor: 0x3f4d34, turretColor: 0x48573a },
  },
};

export const DEFAULT_TANK_ID = 'medium';
