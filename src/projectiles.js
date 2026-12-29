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
const BOUNDS = 560; // дальше этого расстояния от центра карты снаряд просто исчезает (земля кончается)
const TAIL_LENGTH = 14; // длина светящегося хвоста трассера, м

// Предсказание точки попадания (для маркера орудия)
const PREDICT_STEP = 1 / 30; // шаг, с
const PREDICT_MAX_STEPS = 900; // потолок: 30 с полёта — больше, чем у любого выстрела
const PREDICT_AREA = MAP_HALF + 4; // за стенами карты (они на ±101…102 м) препятствий уже нет
// Потолок для маркера: без него точка падения при взгляде вверх улетает на километры (замерено: 5285 м),
// лежит у линии горизонта и маркер «падает» вниз экрана, а при переходе через границу прыгает.
const PREDICT_MAX_DISTANCE = 350; // м: дальше этой дистанции от дула точку падения не показываем
const PREDICT_MAX_TIME = 3.0; // с: и по времени полёта тоже
const PREDICT_CLAMP_DISTANCE = 300; // м: куда ставим точку вместо «улетающей в бесконечность»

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
   * Предсказывает точку, куда попадёт снаряд, выпущенный СЕЙЧАС из дула (pos, dir). Результат — в out,
   * возвращается true, если это попадание во что-то реальное (препятствие или земля в пределах карты).
   * На этой функции построен маркер орудия, поэтому она обязана быть НЕПРЕРЫВНОЙ по углам ствола.
   *
   *   1. Пока траектория над картой — шагаем и проверяем препятствия лучом (как настоящий снаряд).
   *   2. За стенами карты препятствий нет, остаётся только земля: точка падения считается аналитически
   *      (пересечение параболы с y = 0).
   *   3. Если эта точка дальше PREDICT_MAX_DISTANCE (350 м) от дула ИЛИ общее время полёта больше
   *      PREDICT_MAX_TIME (3.0 с), то вместо неё ставим точку на PREDICT_CLAMP_DISTANCE (300 м) ОТ ДУЛА
   *      вдоль НАПРАВЛЕНИЯ ПОЛЁТА в последней посчитанной точке траектории. Именно «вдоль направления
   *      полёта», а не «дуло + направление ствола × 300»: иначе на границе клампа маркер подпрыгивает
   *      (замерено: 3.4 px против 1.0 px на шаге подъёма взгляда 0.05°).
   *
   * ignore — владелец, которого луч пропускает (танк стрелка), чтобы маркер не «врезался» в свою модель.
   */
  predictImpact(pos, dir, weapon, out, ignore = null) {
    const h = PREDICT_STEP;
    const g = weapon.gravity;
    let x = pos.x, y = pos.y, z = pos.z;
    let vx = dir.x * weapon.muzzleVelocity;
    let vy = dir.y * weapon.muzzleVelocity;
    let vz = dir.z * weapon.muzzleVelocity;
    let t = 0;

    for (let i = 0; i < PREDICT_MAX_STEPS; i++) {
      if (Math.abs(x) > PREDICT_AREA || Math.abs(z) > PREDICT_AREA) break; // дальше препятствий нет — только земля
      const ox = x, oy = y, oz = z;
      x += vx * h;
      y += vy * h - 0.5 * g * h * h;
      z += vz * h;
      vy -= g * h;
      t += h;
      const dx = x - ox, dy = y - oy, dz = z - oz;
      const len = Math.hypot(dx, dy, dz);
      if (len > 1e-9) {
        const hit = this.world.raycast(ox, oy, oz, dx / len, dy / len, dz / len, len, ignore);
        if (hit) {
          out.set(hit.x, hit.y, hit.z);
          return true;
        }
      }
    }

    // Падение на землю: y + vy·tf − g·tf²/2 = 0  →  tf = (vy + √(vy² + 2·g·y)) / g
    const y0 = Math.max(0, y);
    const tf = (vy + Math.sqrt(vy * vy + 2 * g * y0)) / g;
    const landX = x + vx * tf;
    const landZ = z + vz * tf;
    const landDist = Math.hypot(landX - pos.x, y0, landZ - pos.z); // ~дистанция от дула до точки падения

    if (landDist <= PREDICT_MAX_DISTANCE && t + tf <= PREDICT_MAX_TIME) {
      out.set(landX, 0, landZ);
      return false;
    }

    // Кламп: идём вдоль направления полёта (vx, vy, vz) столько, чтобы итоговая дистанция от дула
    // стала ровно PREDICT_CLAMP_DISTANCE. Решаем |a + u·s| = D относительно s (u — единичный вектор).
    const dl = Math.hypot(vx, vy, vz) || 1;
    const ux = vx / dl, uy = vy / dl, uz = vz / dl;
    const ax = x - pos.x, ay = y - pos.y, az = z - pos.z;
    const D = PREDICT_CLAMP_DISTANCE;
    const bu = ax * ux + ay * uy + az * uz;
    const aa = ax * ax + ay * ay + az * az;
    const disc = bu * bu - (aa - D * D);
    if (disc <= 0) {
      // Мы уже дальше D от дула (на практике недостижимо: выход за карту ≈ 105 м) — ставим точку на линии
      out.set(pos.x + ax, pos.y + ay, pos.z + az);
    } else {
      const s = -bu + Math.sqrt(disc);
      out.set(x + ux * s, Math.max(0, y + uy * s), z + uz * s); // ниже земли не уходим
    }
    return false;
  }
}
