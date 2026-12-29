// main.js — точка входа: собирает сцену и крутит игровой цикл.
// Здесь НЕТ игровой логики — только связывание модулей:
//   input → (камера, танк) → снаряды/эффекты → мир → HUD → рендер.
//
// Порядок кадра tick(dt) (в Godot это _process / _physics_process):
//   1. читаем ввод (в т.ч. ПКМ — переключение прицела)   2. поворачиваем взгляд камеры мышью   3. передаём танку «куда целиться»
//   4. обновляем танк (физика, подвеска, башня, ствол, стабилизатор)
//   5. стрельба: выстрел → снаряд, вспышка, тряска камеры
//   6. двигаем камеру за танком   7. обновляем снаряды и эффекты
//   8. HUD — СТРОГО ПОСЛЕДНИМ: маркер орудия считается по уже обновлённым позам танка и камеры

import * as THREE from 'three';
import { Input } from './input.js';
import { World } from './world.js';
import { Tank } from './tank.js';
import { ThirdPersonCamera } from './camera.js';
import { TANK_CONFIGS, DEFAULT_TANK_ID } from './tankConfig.js';
import { createPlaceholderTankModel } from './tankModel.js';
import { Effects } from './effects.js';
import { ProjectileSystem } from './projectiles.js';
import { Hud } from './ui.js';

// ── Выбор танка: адрес ?tank=light | medium | heavy ──
const params = new URLSearchParams(location.search);
const tankId = params.get('tank') in TANK_CONFIGS ? params.get('tank') : DEFAULT_TANK_ID;
const tankConfig = TANK_CONFIGS[tankId];

// ── Рендерер и сцена ──
const container = document.getElementById('app');
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
container.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const world = new World(scene);
const effects = new Effects(scene);
const projectiles = new ProjectileSystem(scene, world, effects);

// ── Танк ──
// Чтобы подключить настоящую GLB-модель, замените эту строку на createRigFromGLB(...) из tankModel.js.
// Остальной код (tank.js, камера, ввод, HUD) менять не нужно.
const rig = createPlaceholderTankModel(tankConfig.visual);
scene.add(rig.root);
const tank = new Tank(tankConfig, rig, { x: 0, z: 30, heading: 0 });

// ── Камера и ввод ──
const cam = new ThirdPersonCamera(window.innerWidth / window.innerHeight);
cam.yaw = tank.heading; // стартуем «за спиной» танка
cam.update(0.016, tank.x, tank.z, world);
tank.setAim(cam.yaw, cam.pitch);
tank.turret.value = cam.yaw;

const input = new Input(renderer.domElement);

// Снайперский прицел (ПКМ): камера едет в оптику наводчика на башне (узел rig.sight). Если у модели такого узла нет,
// запасной вариант — дуло. Пока камера в прицеле, меши танка не рисуются (тень остаётся).
cam.attachSight(rig.sight ?? rig.muzzle);
cam.hideInSniper(rig.root);

// ── HUD ──
const hud = new Hud({
  tank,
  cam,
  projectiles,
  title: tankConfig.name + (rig.isPlaceholder ? ' · временная модель-заглушка' : ''),
});
input.onLockChange = (locked) => {
  hud.setPointerLocked(locked);
  if (!locked) cam.setSniper(false); // отпустили мышь (Esc) — возвращаемся в обычный вид
};

// Во сколько раз уменьшаются вспышка и дым у дула, когда камера в снайперском прицеле
const SNIPER_FLASH_SCALE = 0.12;

// Временные векторы для выстрела (дуло и направление ствола)
const _muzzlePos = new THREE.Vector3();
const _muzzleDir = new THREE.Vector3();

// ── Размер окна ──
window.addEventListener('resize', () => {
  renderer.setSize(window.innerWidth, window.innerHeight);
  cam.resize(window.innerWidth / window.innerHeight);
  hud.resize();
});

// ── Один игровой кадр ──
function tick(dt) {
  if (input.consumeSniperToggle()) cam.toggleSniper();
  const { dx, dy } = input.consumeMouseDelta();
  cam.rotate(dx, dy);
  tank.setAim(cam.yaw, cam.pitch);

  tank.update(dt, { throttle: input.throttle, steer: input.steer }, world);

  // Выстрел: снаряд вылетает из дула В НАПРАВЛЕНИИ СТВОЛА (где реально повёрнута башня), а не туда,
  // куда смотрит камера. Если идёт перезарядка, tryFire() вернёт false.
  if (input.fireHeld && tank.tryFire(_muzzlePos, _muzzleDir)) {
    projectiles.spawn(_muzzlePos, _muzzleDir, tankConfig.weapon);
    // В прицеле камера стоит в ~3 м за дулом и зумит ×3.4: вспышка и дым закрыли бы половину оптики (в обычном виде они
    // в 13 м от камеры). Поэтому в прицеле эффекты дула уменьшаются (размеры берутся из weapon.muzzleFlashSize).
    const scoped = cam.sniperBlend > 0.5;
    const flashWeapon = scoped
      ? { ...tankConfig.weapon, muzzleFlashSize: (tankConfig.weapon.muzzleFlashSize ?? 1) * SNIPER_FLASH_SCALE }
      : tankConfig.weapon;
    effects.muzzleFlash(_muzzlePos, _muzzleDir, flashWeapon);
    cam.addShake(tankConfig.weapon.cameraShake);
  }

  cam.update(dt, tank.x, tank.z, world);
  projectiles.update(dt);
  effects.update(dt, cam.camera, renderer);
  world.update(tank.x, tank.z, cam.camera.position);

  hud.update(dt); // строго после всего остального
}

// ── Игровой цикл ──
let last = performance.now();
function frame(now) {
  const dt = Math.min((now - last) / 1000, 0.05); // ограничиваем dt при «подвисании» вкладки
  last = now;
  tick(dt);
  renderer.render(scene, cam.camera);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// Для отладки из консоли браузера: window.game.tank.config, window.game.tank.speed и т.д.
window.game = { tank, cam, world, input, renderer, scene, effects, projectiles, hud, tick };
