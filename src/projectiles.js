// projectiles.js — снаряды: полёт с гравитацией, попадание в землю/препятствия, трассер.
//
// Разделение для переноса в Godot:
//   • ЛОГИКА снаряда (x, y, z, vx, vy, vz, возраст) — обычные числа; шаг полёта и проверка попадания
//     (world.raycast) не зависят от Three.js. В Godot это будет Node3D со скриптом или RigidBody3D.
//   • ВИЗУАЛ — только tracer-меш и вызовы effects.* (трассер, взрыв).
//   • predictImpact() считает точку падения тем же способом, что и сам снаряд — на нём построен
//     второй маркер прицела («куда реально попадёт выстрел из ствола»).
//
// Параметры снаряда берутся из конфига танка (tankConfig.js → weapon): muzzleVelocity, gravity,
// maxFlightTime. Здесь нет «магических» чисел оружия.

import * as THREE from 'three';
import { MAP_HALF } from './world.js';

const SUBSTEP = 1 / 120; // шаг симуляции снаряда, с (на 260 м/с ≈ 2.2 м за шаг)
const BOUNDS = 560; // дальше этого расстояния от центра карты снаряд просто исчезает (равнина кончается)
const TAIL_LENGTH = 14; // длина светящегося хвоста трассера, м

// Предсказание точки попадания (для маркера орудия)
const PREDICT_STEP = 1 / 30; // шаг, с
const PREDICT_MAX_STEPS = 900; // потолок: 30 с полёта — больше, чем у любого выстрела
const PREDICT_AREA = MAP_HALF + 4; // попадание дальше стен карты (они на ±101…102 м) считается «вне карты» (маркер без подсветки попадания)
// Потолок для маркера: без него точка падения при взгляде вверх улетает на километры (замерено: 5285 м),
// лежит у линии горизонта и маркер «падает» вниз экрана, а при переходе через границу прыгает.
const PREDICT_MAX_DISTANCE = 350; // м: дальше этой дистанции от дула точку падения не показываем
const PREDICT_MAX_TIME = 3.0; // с: и по времени полёта тоже
const PREDICT_CLAMP_DISTANCE = 300; // м: куда ставим точку вместо «улетающей в бесконечность»
// Если на пути снаряда НЕТ препятствий, маркер ставится на ТРАЕКТОРИЮ полёта, а не на ось ствола: точка берётся в
// момент, когда снаряд проходит дальность сведения (aimRange). Ствол сведён с лучом камеры именно на этой дальности,
// поэтому такая точка лежит ровно на перекрестии — сколько бы ни набежало падение снаряда под гравитацией.
// Без сведения (aimRange = 0) берётся полёт на PREDICT_NO_HIT_DISTANCE: фиксированная дистанция вместо «улетающей в
// бесконечность» точки (иначе проекция уходила за near/экран и маркер залипал в углу).
const PREDICT_NO_HIT_DISTANCE = 250; // м — запасная дистанция полёта, когда дальность сведения неизвестна

// Сведение ствола с лучом прицела (computeGunAim)
const CONVERGE_MAX_DISTANCE = PREDICT_CLAMP_DISTANCE; // м: дальность сведения по умолчанию (снайперский режим; от 3-го лица передаётся своя — см. camera.js)
const CONVERGE_MIN_DISTANCE = 3; // м: ближе — расчёт вырождается (стена вплотную), остаётся обычное наведение

export class ProjectileSystem {
  /**
   * @param {THREE.Scene} scene
   * @param {import('./world.js').World} world
   * @param {import('./effects.js').Effects} effects
   */
  constructor(scene, world, effects) {
    this.scene = scene;
    this.world = world;
    this.effects = effects;
    this.shells = [];

    // Трассер: яркая тонкая «спица» + более широкое тёплое свечение вокруг. Геометрия общая для всех.
    this._coreGeo = new THREE.BoxGeometry(0.1, 0.1, 2.2);
    this._coreMat = new THREE.MeshBasicMaterial({ color: 0xfff4c2, fog: false });
    this._glowGeo = new THREE.BoxGeometry(0.34, 0.34, 3.4);
    this._glowMat = new THREE.MeshBasicMaterial({
      color: 0xff9a2e, transparent: true, opacity: 0.55, depthWrite: false,
      blending: THREE.AdditiveBlending, fog: false,
    });

    // Светящийся хвост: тонкая «спица» позади снаряда. Яркая у снаряда и гаснет к концу — для этого
    // цвета вершин плавно уходят в чёрный (при аддитивном смешивании чёрный = прозрачный).
    this._tailGeo = new THREE.BoxGeometry(0.16, 0.16, TAIL_LENGTH);
    this._tailGeo.translate(0, 0, -TAIL_LENGTH / 2); // от снаряда (z = 0) назад (−Z)
    const pos = this._tailGeo.attributes.position;
    const colors = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      const f = Math.pow(1 + pos.getZ(i) / TAIL_LENGTH, 1.4); // 1 у снаряда → 0 на конце
      colors[i * 3] = f;
      colors[i * 3 + 1] = 0.68 * f;
      colors[i * 3 + 2] = 0.26 * f;
    }
    this._tailGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    this._tailMat = new THREE.MeshBasicMaterial({
      vertexColors: true, transparent: true, depthWrite: false,
      blending: THREE.AdditiveBlending, fog: false,
    });
  }

  get count() {
    return this.shells.length;
  }

  /**
   * Выпустить снаряд.
   * @param {{x:number,y:number,z:number}} pos — точка дула
   * @param {{x:number,y:number,z:number}} dir — единичное направление ствола (реальное, а не взгляд камеры)
   * @param {object} weapon — tankConfig.weapon
   */
  spawn(pos, dir, weapon) {
    const mesh = new THREE.Group();
    const tail = new THREE.Mesh(this._tailGeo, this._tailMat);
    tail.scale.z = 0.01;
    mesh.add(new THREE.Mesh(this._coreGeo, this._coreMat), new THREE.Mesh(this._glowGeo, this._glowMat), tail);
    mesh.position.set(pos.x, pos.y, pos.z);
    this.scene.add(mesh);

    const v = weapon.muzzleVelocity;
    this.shells.push({
      x: pos.x, y: pos.y, z: pos.z,
      vx: dir.x * v, vy: dir.y * v, vz: dir.z * v,
      age: 0,
      travel: 0, // пройденный путь, м (хвост трассера «вырастает» от дула)
      g: weapon.gravity,
      maxT: weapon.maxFlightTime,
      weapon,
      mesh,
      tail,
    });
  }

  update(dt) {
    const world = this.world;
    for (let i = this.shells.length - 1; i >= 0; i--) {
      const s = this.shells[i];
      let left = dt;
      let dead = false;

      while (left > 1e-9 && !dead) {
        const h = Math.min(SUBSTEP, left);
        left -= h;
        const ox = s.x, oy = s.y, oz = s.z;

        // Точный шаг при постоянной гравитации
        s.x += s.vx * h;
        s.y += s.vy * h - 0.5 * s.g * h * h;
        s.z += s.vz * h;
        s.vy -= s.g * h;
        s.age += h;

        // Попадание: луч по отрезку пути за шаг (быстрый снаряд не «пролетает сквозь» тонкие стены)
        const dx = s.x - ox, dy = s.y - oy, dz = s.z - oz;
        const len = Math.hypot(dx, dy, dz);
        s.travel += len;
        if (len > 1e-9) {
          const hit = world.raycast(ox, oy, oz, dx / len, dy / len, dz / len, len);
          if (hit) {
            this.effects.explosion(hit, s.weapon);
            dead = true;
            break;
          }
        }
        this.effects.trail(s.x, s.y, s.z);
        if (s.age > s.maxT || Math.abs(s.x) > BOUNDS || Math.abs(s.z) > BOUNDS) dead = true;
      }

      if (dead) {
        this.scene.remove(s.mesh);
        this.shells.splice(i, 1);
      } else {
        s.mesh.position.set(s.x, s.y, s.z);
        s.mesh.lookAt(s.x + s.vx, s.y + s.vy, s.z + s.vz); // длинной стороной вдоль скорости
        s.tail.scale.z = Math.max(0.01, Math.min(1, s.travel / TAIL_LENGTH));
        this.effects.tracerGlow(s.x, s.y, s.z);
      }
    }
  }

  /**
   * Сведение ствола с лучом прицела (снайперский режим). Раньше ствол наводился ПАРАЛЛЕЛЬНО взгляду, и снаряд
   * приходил ниже перекрестия по двум причинам: (1) падение под действием гравитации (≈ 7 мил на 100 м) и
   * (2) параллакс — оптика стоит сбоку и выше оси ствола (на модели 0.36 м влево и 0.39 м вверх), поэтому
   * ось ствола и луч взгляда не пересекаются. Здесь ствол наводится на ТОЧКУ под перекрестием:
   *   1. точка = первое попадание луча взгляда в препятствие или рельеф, но не дальше CONVERGE_MAX_DISTANCE (300 м);
   *      если луч уходит в небо — точка на 300 м вдоль луча;
   *   2. от ДУЛА до этой точки решается баллистическая задача (тот же полёт, что у реального снаряда: постоянная
   *      гравитация, начальная скорость weapon.muzzleVelocity), берётся настильная (нижняя) траектория;
   *   3. азимут считается от дула, а не от оптики — это и снимает параллакс.
   * Когда башня и ствол довернули, снаряд проходит через точку под шевроном, и маркер орудия (predictImpact) стоит в
   * центре сетки. Пока доворачивают — маркер честно показывает остаток. Дальше 300 м снаряд, как и в реальности,
   * проходит под линией визирования (сводка на 300 м).
   *
   * @param {{x:number,y:number,z:number}} origin — начало луча взгляда (оптика), @param dir — его единичное направление
   * @param {{x:number,y:number,z:number}} muzzle — текущая точка дула, @param weapon — tankConfig.weapon
   * @param {{yaw:number,pitch:number,distance:number,range:number}} out — куда записать мировые углы ствола (yaw — как heading
   *        танка, pitch — вверх), дистанцию сведения вдоль луча и горизонтальную дальность от дула до точки (range — она
   *        нужна маркеру орудия: predictImpact(…, aimRange))
   * @param {number} [maxDistance] — дальность сведения: точка не дальше этого расстояния от начала луча (по умолчанию 300 м;
   *        от 3-го лица ~175 м — см. camera.js getConvergenceDistance)
   * @returns {boolean} true — решение есть, и его надо передать в tank.setAim; false — расчёт невозможен (точка вплотную,
   *          вне досягаемости): вызывающий оставляет обычное наведение по взгляду
   */
  computeGunAim(origin, dir, muzzle, weapon, out, maxDistance = CONVERGE_MAX_DISTANCE) {
    const hit = this.world.raycast(origin.x, origin.y, origin.z, dir.x, dir.y, dir.z, maxDistance);
    const dist = hit ? hit.t : maxDistance;
    if (dist < CONVERGE_MIN_DISTANCE) return false;

    const dx = origin.x + dir.x * dist - muzzle.x;
    const dy = origin.y + dir.y * dist - muzzle.y;
    const dz = origin.z + dir.z * dist - muzzle.z;
    const r = Math.hypot(dx, dz); // горизонтальная дистанция от дула до точки
    if (r < 1) return false;
    // Точка должна лежать ВПЕРЕДИ дула по взгляду. От 3-го лица камера стоит за танком, и цель, видимая ближе дула
    // (стена за кормой, склон вплотную), иначе развернула бы башню назад — тогда остаётся обычное наведение по взгляду.
    if (dx * dir.x + dy * dir.y + dz * dir.z < 2) return false;

    // Угол возвышения θ для попадания в точку (r, dy) при скорости v и гравитации g (нижний корень):
    //   tan θ = (v² − √(v⁴ − g·(g·r² + 2·dy·v²))) / (g·r)
    const v2 = weapon.muzzleVelocity * weapon.muzzleVelocity;
    const g = weapon.gravity;
    const disc = v2 * v2 - g * (g * r * r + 2 * dy * v2);
    if (disc < 0) return false; // точка вне досягаемости

    out.pitch = Math.atan((v2 - Math.sqrt(disc)) / (g * r));
    out.yaw = Math.atan2(-dx, -dz); // вперёд = −Z, курс растёт против часовой (как heading танка)
    out.distance = dist;
    out.range = r;
    return true;
  }

  /**
   * Предсказывает точку, куда попадёт снаряд, выпущенный СЕЙЧАС из дула (pos, dir). Результат — в out,
   * возвращается true, если это попадание в пределах карты (препятствие или рельеф между стенами).
   * На этой функции построен маркер орудия, поэтому она обязана быть НЕПРЕРЫВНОЙ по углам ствола.
   *
   *   1. Шагаем по траектории тем же способом, что и настоящий снаряд, и на каждом шаге бросаем world.raycast:
   *      он знает и препятствия, и РЕЛЬЕФ (getGroundHeight), поэтому холмы закрывают траекторию так же, как в игре.
   *      Аналитического «падения на y = 0» больше нет — оно не знает про холмы.
   *   2. Если препятствий на пути НЕТ (снаряд ничего не встретил в пределах PREDICT_MAX_DISTANCE / PREDICT_MAX_TIME),
   *      точка ставится на ту же траекторию, но в момент прохождения дальности сведения (aimRange): она лежит точно на
   *      линии визирования, поэтому маркер стоит под перекрестием, а не выше него (падение снаряда уже учтено).
   *      Без сведения — полёт на PREDICT_NO_HIT_DISTANCE (250 м). Точка остаётся внятной точкой впереди танка, так что
   *      непрерывность сохраняется: прежний расчёт отдавал «улетающую в бесконечность» точку (при выстреле в небо —
   *      километры), её проекция уходила за плоскость near / за край экрана, и маркер орудия залипал в углу.
   *
   * ignore — владелец, которого луч пропускает (танк стрелка), чтобы маркер не «врезался» в свою модель.
   *
   * aimRange (м, необязательно, 0 = выключено) — горизонтальная дальность от дула до точки прицеливания
   * (computeGunAim → out.range). Задаёт момент, в который берётся точка на свободной траектории (см. п. 2):
   * снаряд в этот момент проходит ровно через точку сведения, то есть через центр перекрестия.
   */
  predictImpact(pos, dir, weapon, out, ignore = null, aimRange = 0) {
    const h = PREDICT_STEP;
    const g = weapon.gravity;
    let x = pos.x, y = pos.y, z = pos.z;
    let vx = dir.x * weapon.muzzleVelocity;
    let vy = dir.y * weapon.muzzleVelocity;
    let vz = dir.z * weapon.muzzleVelocity;
    let t = 0;
    // Время, когда снаряд пройдёт aimRange по горизонтали (горизонтальная скорость постоянна): последний шаг закончится ровно там.
    const vh = Math.hypot(vx, vz);
    const tAim = aimRange > 0 && vh > 1e-6 ? aimRange / vh : Infinity;

    const speed = Math.hypot(vx, vy, vz); // начальная скорость снаряда (не зависит от направления)
    const fallbackTime = speed > 1e-6 ? PREDICT_NO_HIT_DISTANCE / speed : 0; // полёт на запасную дистанцию

    /**
     * Снаряд ничего не встретил (или расчёт вырожден). Точка — на БАЛЛИСТИЧЕСКОЙ ТРАЕКТОРИИ, в момент, когда снаряд
     * проходит дальность сведения (tAim). Это ровно тот момент, в который снаряд пересекает луч камеры (computeGunAim
     * сводит ствол именно на этой дальности), поэтому при взгляде в горизонт маркер стоит точно под перекрестием, а не
     * выше него. Формула та же, что у интегратора ниже: pos + v·T − ½·g·T² по вертикали.
     * Без сведения (aimRange = 0) — полёт на PREDICT_NO_HIT_DISTANCE: точка заведомо впереди танка и внутри кадра,
     * «улетающей в бесконечность» проекции не бывает.
     */
    const setNoHit = () => {
      const T = Number.isFinite(tAim) && tAim > 0 ? tAim : fallbackTime;
      out.set(
        pos.x + dir.x * speed * T,
        pos.y + dir.y * speed * T - 0.5 * g * T * T,
        pos.z + dir.z * speed * T
      );
      return false;
    };

    for (let i = 0; i < PREDICT_MAX_STEPS; i++) {
      const ox = x, oy = y, oz = z;
      const atAim = t + h >= tAim; // этот шаг доходит до дальности прицеливания
      const step = atAim ? tAim - t : h; // …и заканчивается на ней ровно
      if (step <= 0) return setNoHit();
      x += vx * step;
      y += vy * step - 0.5 * g * step * step;
      z += vz * step;
      vy -= g * step;
      t += step;
      const dx = x - ox, dy = y - oy, dz = z - oz;
      const len = Math.hypot(dx, dy, dz);
      if (len > 1e-9) {
        const hit = this.world.raycast(ox, oy, oz, dx / len, dy / len, dz / len, len, ignore);
        if (hit) {
          const tHit = t - step + step * (hit.t / len); // время до попадания
          const dHit = Math.hypot(hit.x - pos.x, hit.y - pos.y, hit.z - pos.z); // ~дистанция от дула до точки падения
          if (dHit <= PREDICT_MAX_DISTANCE && tHit <= PREDICT_MAX_TIME) {
            out.set(hit.x, hit.y, hit.z);
            return Math.abs(hit.x) <= PREDICT_AREA && Math.abs(hit.z) <= PREDICT_AREA;
          }
          return setNoHit(); // попадание слишком далеко/поздно — считаем, что препятствий нет
        }
      }
      // Путь свободен на всей дистанции прицеливания — препятствий нет.
      if (atAim) return setNoHit();
      const dist = Math.hypot(x - pos.x, y - pos.y, z - pos.z);
      if (t >= PREDICT_MAX_TIME || dist > PREDICT_MAX_DISTANCE) break; // дальше точку не ищем — препятствий нет
    }

    return setNoHit();
  }
}
