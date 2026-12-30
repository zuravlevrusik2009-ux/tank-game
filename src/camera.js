// camera.js — камера от третьего лица + снайперский прицел наводчика (переключается ПКМ).
//
// ── ОБЫЧНЫЙ ВИД ──────────────────────────────────────────────────────────────────────────────────
//   • Мышь задаёт yaw/pitch ВЗГЛЯДА камеры в мировых координатах (не зависят от поворота корпуса).
//     Эти же углы передаются танку как «куда навести башню» (tank.setAim).
//   • Камера стоит позади опорной точки (pivot) над танком по линии взгляда. Опорная точка следует за танком
//     с небольшим запаздыванием (followSharpness): оно даёт ощущение скорости, но не превращается в «резиновый поводок».
//   • Взгляд камеры выставляется напрямую из yaw/pitch, поэтому прицел в центре экрана ВСЕГДА
//     точно совпадает с направлением взгляда.
//   • Камера не заходит внутрь зданий и камней (подтягивается к танку) и не зарывается в землю.
//   • При взгляде вверх подвес приподнимается (pivotLiftOnLookUp), а длина подвеса ограничивается вдоль линии
//     взгляда, чтобы камера не ложилась на землю.
//
// ── СНАЙПЕРСКИЙ ПРИЦЕЛ ───────────────────────────────────────────────────────────────────────────
//   • Камера переезжает в точку оптического прицела на башне (узел `sight` модели — см. attachSight) и
//     зумится: FOV 62° → 18° (≈ 3.4×). Взгляд по-прежнему задают yaw/pitch, поэтому центр прицела = то, куда
//     наводится башня.
//   • Переход быстрый и плавный: позиция и FOV интерполируются за sniperTransition = 0.15 с (smoothstep).
//   • Чувствительность мыши пропорциональна текущему FOV: sens · (fov / baseFov) → в прицеле
//     sens · 18/62 ≈ 0.29, точное выцеливание.
//   • Корпус и башня не перекрывают обзор: когда переход пройден на 60 %, меши танка перестают рисоваться
//     (в материалах отключаются colorWrite и depthWrite). Танк при этом продолжает отбрасывать тень — она нужна,
//     если в прицеле видна земля рядом с танком, поэтому `visible = false` не используется: он убрал бы и тень.
//   • Тряска от выстрела в прицеле уменьшается пропорционально FOV, чтобы на экране она не казалась сильнее,
//     чем в обычном виде.
//
// Две камеры: `camera` рисует картинку (с тряской), `aimCamera` — та же поза и тот же FOV, но БЕЗ тряски; по ней
// HUD проецирует маркер орудия и сетку прицела.
//
// В Godot: Node3D (yaw) → Node3D (pitch) → SpringArm3D → Camera3D; прицел — вторая Camera3D на узле Marker3D башни.

import * as THREE from 'three';
import { DEG, clamp, damp, wrapAngle, approach } from './mathUtils.js';

export const CAMERA_CONFIG = {
  fov: 62,
  distance: 10.5,          // м от опорной точки до камеры
  minDistance: 2.5,        // м — штатная минимальная длина подвеса (у препятствий камера может стать ближе)
  pivotHeight: 3.0,        // м над землёй ПОД ТАНКОМ — опорная точка над башней при взгляде в горизонт
  pivotLiftOnLookUp: 1.2,  // м — насколько приподнимается pivot при полном подъёме взгляда (pitch = maxPitch)
  pivotLiftSharpness: 9,   // 1/с — как быстро подвес догоняет новую высоту
  groundFollowSharpness: 12, // 1/с — как быстро опорная точка следует за высотой земли под танком (рельеф)
  followSharpness: 18,     // 1/с — жёсткость слежения за танком (было 7). Отставание на скорости ≈ v / followSharpness:
                           // при 22 м/с камера «опаздывает» на ~1.2 м (при 7 было ~3.1 м)
  distanceReturnSharpness: 3, // 1/с — как быстро подвес возвращается на полную длину
  collisionMargin: 0.5,    // м — запас до стен, м
  raySafetyMargin: 0.45,   // м — дополнительный запас луча (шаг raycastBlocked = 0.4 м)
  minHeight: 0.8,          // м — ниже этой высоты НАД ЗЕМЛЁЙ ПОД КАМЕРОЙ (getGroundHeight) камера не опускается
  groundClearance: 0.25,   // м — дополнительный запас от земли при ограничении длины подвеса
  mouseSensitivity: 0.0022, // рад на пиксель мыши (при базовом FOV)
  // Сведение ствола с лучом взгляда (ProjectileSystem.computeGunAim): ствол поднимается так, чтобы снаряд пришёл в точку под
  // перекрестием — но не дальше этой дистанции от камеры. Если луч уходит в небо/к горизонту, сводим ровно на неё.
  convergenceSniper: 300, // м — снайперский режим (камера в оптике на башне)
  convergenceThirdPerson: 175, // м — вид от 3-го лица (камера за танком: параллакс по высоте ~4 м и по длине ~10 м)
  minPitch: -35 * DEG,     // вниз
  maxPitch: 25 * DEG,      // вверх
  startPitch: 6 * DEG,

  // Снайперский прицел
  sniperFov: 18,           // ° — вертикальный FOV в прицеле (62 / 18 ≈ 3.4× приближение)
  sniperTransition: 0.15,  // с — время перехода между видами (позиция и FOV)
  sniperHideTankAt: 0.6,   // с какой доли перехода (0…1) меши танка перестают рисоваться

  // Тряска при выстреле. Сила выстрела (0..1) приходит из tankConfig → weapon.cameraShake;
  // здесь — «физика» самой тряски. Смещение растёт как сила², поэтому слабая тряска почти незаметна.
  shake: {
    maxAngle: 2.4 * DEG,   // ° — поворот камеры при силе 1
    maxOffset: 0.2,        // м — смещение камеры при силе 1
    decayPerSec: 2.0,      // как быстро тряска затухает (сила 1 → 0 за ~0.5 с)
    frequency: 24,         // частота дрожания
  },
};

/** Гладкий псевдошум -1..1 из суммы синусов (без случайных скачков между кадрами). */
function smoothNoise(t, seed) {
  return (
    Math.sin(t * 1.0 + seed * 12.9898) * 0.5 +
    Math.sin(t * 2.3 + seed * 78.233) * 0.3 +
    Math.sin(t * 4.1 + seed * 37.719) * 0.2
  );
}

export class ThirdPersonCamera {
  constructor(aspect, config = CAMERA_CONFIG) {
    this.config = config;
    this.camera = new THREE.PerspectiveCamera(config.fov, aspect, 0.3, 1500);
    this.camera.rotation.order = 'YXZ';
    // «Прицельная» камера: та же поза и FOV, но БЕЗ тряски от выстрела. По ней HUD проецирует маркер орудия —
    // иначе маркер дрожал бы по экрану вместе с картинкой после каждого выстрела, а перекрестие стояло бы на месте.
    this.aimCamera = new THREE.PerspectiveCamera(config.fov, aspect, 0.3, 1500);
    this.aimCamera.rotation.order = 'YXZ';

    this.yaw = 0; // рад, + влево (как heading у танка)
    this.pitch = config.startPitch; // рад, + вверх
    this.pivot = new THREE.Vector3();
    this.groundY = 0; // сглаженная высота земли под танком (pivot.y = groundY + pivotLift)
    this.pivotLift = config.pivotHeight; // высота опорной точки НАД землёй под танком (сглаженная)
    this.distance = config.distance;
    this.initialized = false;

    this.trauma = 0; // текущая сила тряски 0..1
    this.shakeTime = 0;

    // снайперский прицел
    this.fov = config.fov; // текущий (анимируемый) вертикальный FOV, °
    this.sniper = false; // желаемое состояние: true — прицел включён
    this.sniperBlend = 0; // 0…1 — насколько пройден переход (линейно по времени)
    this.sniperEase = 0; // smoothstep(sniperBlend) — ОДНО вычисление на позу, FOV и дальность сведения (см. update)
    this.sightNode = null; // Object3D точки прицела наводчика (узел модели)
    this._third = new THREE.Vector3(); // позиция камеры в обычном виде
    this._sight = new THREE.Vector3(); // позиция прицела в мире
    this._occRoot = null; // что скрывать в прицеле (корень модели танка)
    this._occMats = null; // кэш материалов с исходными флагами
    this._occHidden = false;
  }

  /** Добавить тряску (0..1). Складывается с текущей, но не больше 1. */
  addShake(amount) {
    this.trauma = Math.min(1, this.trauma + amount);
  }

  resize(aspect) {
    for (const cam of [this.camera, this.aimCamera]) {
      cam.aspect = aspect;
      cam.updateProjectionMatrix();
    }
  }

  // ───────────── снайперский прицел ─────────────

  /** Включить/выключить прицел (переход идёт плавно, sniperTransition секунд). */
  setSniper(on) {
    this.sniper = !!on;
  }

  toggleSniper() {
    this.sniper = !this.sniper;
  }

  /** Узел модели, в котором стоит оптика наводчика (дочерний узел башни). Камера прицела едет в его позицию. */
  attachSight(node) {
    this.sightNode = node || null;
  }

  /** Корень модели, меши которой не рисуются, пока камера в прицеле (см. шапку файла). */
  hideInSniper(root) {
    if (this._occHidden) this._setOccluderHidden(false);
    this._occRoot = root || null;
    this._occMats = null; // кэш материалов пересоберётся
  }

  /** Прячет/показывает модель танка для камеры. Тень от модели сохраняется. */
  _setOccluderHidden(hidden) {
    if (hidden === this._occHidden || !this._occRoot) return;
    if (!this._occMats) {
      const set = new Set();
      this._occRoot.traverse((o) => {
        if (!o.isMesh || !o.material) return;
        for (const m of Array.isArray(o.material) ? o.material : [o.material]) set.add(m);
      });
      this._occMats = [...set].map((m) => ({ m, colorWrite: m.colorWrite, depthWrite: m.depthWrite }));
    }
    for (const s of this._occMats) {
      s.m.colorWrite = hidden ? false : s.colorWrite;
      s.m.depthWrite = hidden ? false : s.depthWrite;
    }
    this._occHidden = hidden;
  }

  _applyFov(camera) {
    if (Math.abs(camera.fov - this.fov) > 1e-4) {
      camera.fov = this.fov;
      camera.updateProjectionMatrix();
    }
  }

  // ───────────── поворот и обновление ─────────────

  /** Повернуть взгляд на смещение мыши в пикселях (dx вправо → поворот вправо). В прицеле чувствительность ниже. */
  rotate(dxPixels, dyPixels) {
    const c = this.config;
    const k = c.mouseSensitivity * (this.fov / c.fov); // sens · (fov / baseFov); в прицеле = sens · sniperFov/baseFov
    this.yaw = wrapAngle(this.yaw - dxPixels * k);
    this.pitch = clamp(this.pitch - dyPixels * k, c.minPitch, c.maxPitch);
  }

  /**
   * Дальность сведения ствола с лучом взгляда, м — непрерывная функция ПРОЙДЕННОГО перехода, а не флага sniper.
   * Берётся тот же easedBlend (smoothstep от sniperBlend), которым update() крутит позицию камеры и FOV: пока камера
   * едет в прицел, дальность едет вместе с ней, поэтому команда возвышения ствола не скачет одним кадром.
   */
  getConvergenceDistance() {
    const c = this.config;
    return c.convergenceThirdPerson + (c.convergenceSniper - c.convergenceThirdPerson) * this.sniperEase;
  }

  /**
   * Луч наведения камеры: начало — позиция прицельной камеры (в прицеле это оптика на башне, в обычном виде — камера
   * за танком), направление — взгляд по yaw/pitch (единичный вектор, без тряски). Центр экрана и шеврон прицела
   * смотрят ровно по этому лучу. Нужен, чтобы свести ствол с лучом: ProjectileSystem.computeGunAim.
   * outOrigin и outDir — объекты с set()/copy() как у THREE.Vector3.
   */
  getViewRay(outOrigin, outDir) {
    const cp = Math.cos(this.pitch);
    outOrigin.copy(this.aimCamera.position);
    outDir.set(-Math.sin(this.yaw) * cp, Math.sin(this.pitch), -Math.cos(this.yaw) * cp);
  }

  /** Целевая высота опорной точки: при взгляде вверх подвес поднимается, чтобы камера не легла на землю. */
  targetPivotHeight() {
    const c = this.config;
    const pitchUpRatio = Math.max(0, this.pitch / c.maxPitch); // 0 при взгляде вниз/по горизонту, 1 при maxPitch
    return c.pivotHeight + pitchUpRatio * c.pivotLiftOnLookUp;
  }

  /** @param {import('./world.js').World} [world] — для подтягивания камеры у стен */
  update(dt, targetX, targetZ, world) {
    const c = this.config;

    // Высота земли под танком (рельеф). Опорная точка = земля + подъём; земля и подъём сглаживаются отдельно:
    // на склоне камера плавно едет вверх/вниз вместе с танком, а подъём при взгляде вверх живёт по-старому.
    const groundTarget = world ? world.getGroundHeight(targetX, targetZ) : 0;
    if (!this.initialized) {
      this.groundY = groundTarget;
      this.pivotLift = this.targetPivotHeight();
      this.pivot.set(targetX, this.groundY + this.pivotLift, targetZ);
      this.initialized = true;
    } else {
      this.pivot.x = damp(this.pivot.x, targetX, c.followSharpness, dt);
      this.pivot.z = damp(this.pivot.z, targetZ, c.followSharpness, dt);
      this.groundY = damp(this.groundY, groundTarget, c.groundFollowSharpness, dt);
      this.pivotLift = damp(this.pivotLift, this.targetPivotHeight(), c.pivotLiftSharpness, dt);
      this.pivot.y = this.groundY + this.pivotLift;
    }

    // Направление взгляда
    const cp = Math.cos(this.pitch);
    const fx = -Math.sin(this.yaw) * cp;
    const fy = Math.sin(this.pitch);
    const fz = -Math.cos(this.yaw) * cp;

    // Подтягиваем камеру, если между ней и танком стена. Вплотную — мгновенно, обратно — плавно.
    // Запас луча: margin + raySafetyMargin (raycastBlocked в world.js идёт шагом 0.4 м).
    const margin = c.collisionMargin + c.raySafetyMargin;
    let safe = c.distance;
    if (world) {
      safe = world.raycastBlocked(this.pivot.x, this.pivot.y, this.pivot.z, -fx, -fy, -fz, c.distance, margin);
    }

    // Земля под камерой, если подвес имеет длину d (рельеф вместо плоского y = 0).
    const groundAt = (d) => (world ? world.getGroundHeight(this.pivot.x - fx * d, this.pivot.z - fz * d) : 0);

    // Потолок длины подвеса по высоте: camY = pivot.y − fy·d, при взгляде вверх (fy > 0) камера с ростом d
    // опускается. Ограничиваем d так, чтобы camY ≥ земля под камерой + minHeight + groundClearance — это мягче,
    // чем clamp по Y (камера остаётся на линии взгляда, прицел не «отъезжает» от центра).
    // Холмы, перекрывающие обзор, отсекает уже raycastBlocked выше (земля там считается препятствием).
    let want = safe;
    if (fy > 1e-4) {
      const dMax = (this.pivot.y - (groundAt(want) + c.minHeight + c.groundClearance)) / fy;
      if (dMax < want) want = Math.max(0, dMax);
    }

    const free = safe >= c.distance - 1e-6; // ничто не мешает — можно держать штатную длину
    this.distance = want < this.distance ? want : damp(this.distance, want, c.distanceReturnSharpness, dt);
    // Штатный минимум — только когда подвесу ничто не мешает: у стены камере надо дать подойти ближе,
    // иначе она упрётся в minDistance и окажется внутри геометрии (эффект «застревания в стене»).
    this.distance = Math.max(this.distance, free ? c.minDistance : Math.min(c.minDistance, want));

    this._third.set(
      this.pivot.x - fx * this.distance,
      Math.max(this.pivot.y - fy * this.distance, groundAt(this.distance) + c.minHeight),
      this.pivot.z - fz * this.distance
    );

    // ── снайперский прицел: переход камеры обычный вид ⇄ оптика наводчика ──
    // Линейный прогресс по времени (за sniperTransition секунд), к нему применяется smoothstep.
    const step = c.sniperTransition > 0 ? dt / c.sniperTransition : 1;
    this.sniperBlend = approach(this.sniperBlend, this.sniper ? 1 : 0, step);
    const b = this.sniperBlend;
    const e = b * b * (3 - 2 * b);
    this.sniperEase = e; // единственное вычисление easing: его же берёт getConvergenceDistance()

    const cam = this.camera;
    cam.position.copy(this._third);
    if (e > 0 && this.sightNode) {
      this.sightNode.getWorldPosition(this._sight); // сам обновляет матрицы родителей — берём позу этого кадра
      cam.position.lerp(this._sight, e);
    }
    this.fov = c.fov + (c.sniperFov - c.fov) * e;
    this._applyFov(cam);
    this._applyFov(this.aimCamera);
    // Танк скрываем только если есть куда «приехать»: без точки прицела зум идёт из обычного вида и танк нужен.
    this._setOccluderHidden(!!this.sightNode && b >= c.sniperHideTankAt);

    cam.rotation.set(this.pitch, this.yaw, 0);
    this.aimCamera.position.copy(cam.position);
    this.aimCamera.rotation.copy(cam.rotation);

    // Тряска накладывается только на отрисовываемую камеру; yaw/pitch (прицел и башня) не меняются.
    // В прицеле амплитуду уменьшаем пропорционально FOV: зум в 3.4 раза иначе делал бы тряску в 3.4 раза заметнее.
    if (this.trauma > 0) {
      const s = c.shake;
      const zoomK = this.fov / c.fov;
      this.shakeTime += dt;
      const k = this.trauma * this.trauma;
      const t = this.shakeTime * s.frequency;
      cam.rotation.x += smoothNoise(t, 1) * s.maxAngle * k * zoomK;
      cam.rotation.y += smoothNoise(t, 2) * s.maxAngle * k * zoomK;
      cam.rotation.z += smoothNoise(t, 3) * s.maxAngle * 0.6 * k * zoomK;
      cam.position.x += smoothNoise(t, 4) * s.maxOffset * k * zoomK;
      cam.position.y += smoothNoise(t, 5) * s.maxOffset * k * zoomK;
      cam.position.z += smoothNoise(t, 6) * s.maxOffset * k * zoomK;
      this.trauma = Math.max(0, this.trauma - s.decayPerSec * dt);
    }
  }
}
