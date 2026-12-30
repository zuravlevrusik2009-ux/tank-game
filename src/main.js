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
import { World, SPAWN_POINTS } from './world.js';
import { Tank } from './tank.js';
import { ThirdPersonCamera } from './camera.js';
import { TANK_CONFIGS, DEFAULT_TANK_ID } from './tankConfig.js';
import { createPlaceholderTankModel } from './tankModel.js';
import { Effects } from './effects.js';
import { ProjectileSystem } from './projectiles.js';
import { GameMode } from './gameMode.js';
import { clamp, wrapAngle } from './mathUtils.js';
import { Hud } from './ui.js';

// ── Выбор танка: адрес ?tank=light | medium | heavy ──
const params = new URLSearchParams(location.search);
const tankId = params.get('tank') in TANK_CONFIGS ? params.get('tank') : DEFAULT_TANK_ID;
const tankConfig = TANK_CONFIGS[tankId];

// ── Диагностика инициализации ────────────────────────────────────────────────────────────────────────────────
// Если стартие падает (нет WebGL-контекста, не найден DOM-узел), страница раньше оставалась просто чёрной: причину
// можно было увидеть только в консоли разработчика. Ниже — компактная плашка, которая выводит саму ошибку. Она ничего
// не меняет в работе игры: показывается только когда инициализация уже не удалась.
function showFatal(title, detail) {
  if (document.getElementById('fatal')) return;
  const box = document.createElement('div');
  box.id = 'fatal';
  box.setAttribute('role', 'alert');
  for (const [k, v] of Object.entries({
    position: 'fixed', left: '50%', top: '50%', transform: 'translate(-50%, -50%)', maxWidth: 'min(680px, 90vw)',
    padding: '14px 18px', background: 'rgba(18, 22, 20, 0.94)', border: '1px solid #3d443a', borderRadius: '2px',
    color: '#d3dab6', font: '13px/1.5 Consolas, "Courier New", monospace', whiteSpace: 'pre-wrap', zIndex: '20',
  })) box.style[k] = v;
  const head = document.createElement('div');
  head.style.cssText = 'font-weight:700;letter-spacing:0.12em;color:#c9a227;margin-bottom:8px';
  head.textContent = title;
  const body = document.createElement('div');
  body.textContent = detail;
  box.append(head, body);
  document.body.append(box);
}

// Неисключённая ошибка на старте (в этом модуле или в первом кадре) — видна на экране, а не только в консоли.
window.addEventListener('error', (e) => {
  if (window.game) return; // игра уже работает — значит это ошибка в рантайме, а не сбой инициализации
  showFatal('СБОЙ ИНИЦИАЛИЗАЦИИ', `${e.message}\n${e.filename || ''}${e.lineno ? ':' + e.lineno : ''}`);
});
window.addEventListener('unhandledrejection', (e) => {
  if (window.game) return;
  const r = e.reason;
  showFatal('СБОЙ ИНИЦИАЛИЗАЦИИ', String((r && r.stack) || (r && r.message) || r));
});

// ── Рендерер и сцена ──
const container = document.getElementById('app');
if (!container) {
  showFatal('НЕТ КОНТЕЙНЕРА СЦЕНЫ', 'В разметке отсутствует элемент <div id="app"> — рисовать сцену некуда.');
  throw new Error('#app not found');
}
let renderer;
try {
  // three r188 работает только с WebGL2: если контекст недоступен (браузер/среда без WebGL2, блокировка GPU-ускорения,
  // исчерпан лимит контекстов), конструктор бросает исключение — ловим его и объясняем причину на экране.
  renderer = new THREE.WebGLRenderer({ antialias: true });
} catch (e) {
  const probe = document.createElement('canvas');
  const gl2 = !!(window.WebGL2RenderingContext && probe.getContext('webgl2'));
  showFatal(
    'WEBGL НЕДОСТУПЕН',
    `Трёхмерная сцена не может быть создана: ${e.message}\n\n` +
      `WebGL2 в этой среде ${gl2 ? 'доступен, но контекст создать не удалось (лимит контекстов или памяти)' : 'недоступен'}.\n` +
      (gl2 ? '' : 'Включите аппаратное ускорение (GPU) в настройках браузера и обновите страницу.\n') +
      'Требуется WebGL2: three.js r188 не поддерживает WebGL1.'
  );
  throw e;
}
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
container.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const world = new World(scene);
const effects = new Effects(scene);
effects.setGround((x, z) => world.getGroundHeight(x, z)); // следы взрывов и комья земли ложатся на рельеф
const projectiles = new ProjectileSystem(scene, world, effects);

// ── Танк ──
// Чтобы подключить настоящую GLB-модель, замените эту строку на createRigFromGLB(...) из tankModel.js.
// Остальной код (tank.js, камера, ввод, HUD) менять не нужно.
const rig = createPlaceholderTankModel(tankConfig.visual);
scene.add(rig.root);
// Спавн — на возвышенной площадке у края карты, лицом к центру. ?spawn=b — зеркальная площадка с противоположной стороны.
const spawn = SPAWN_POINTS[params.get('spawn') === 'b' ? 1 : 0];
const tank = new Tank(tankConfig, rig, spawn);
tank.snapToGround(world); // посадить на землю и наклонить по склону ещё до первого кадра

// Режим «Захват точки»: точка в центре карты (создаёт сам режим), реестр юнитов (игрок + 3 тестовых манекена), счёт и таймер.
// Консоль: __mode.test('1v0' | '1v1' | '2v1' | 'enemyOwned'), __mode.reset(), __mode.status().
const mode = new GameMode(scene, world, tank);
window.__mode = mode; // ВРЕМЕННО, для ручного теста из консоли
window.__capturePoint = mode.capturePoint;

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
// Для сведения ствола с лучом прицела (снайперский режим)
const _viewOrigin = new THREE.Vector3();
const _viewDir = new THREE.Vector3();
const _gunAim = { yaw: 0, pitch: 0, distance: 0, range: 0 };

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
  // Камера обновляется ДО наведения: getViewRay ниже берёт позу и FOV ЭТОГО кадра, а не прошлого. Раньше здесь стояла
  // команда по взгляду, а cam.update шёл в конце кадра — в переходе в прицел поза отставала на кадр (это метры пути
  // за 0.15 с), и ствол с маркером дёргались. cam.update зависит только от позиции танка, мыши и флага прицела —
  // от наведения ствола не зависит, поэтому порядок чистый. Танк и выстрел остаются ПОСЛЕ наведения (ниже).
  cam.update(dt, tank.x, tank.z, world);
  tank.setAim(cam.yaw, cam.pitch);
  // Сведение ствола с лучом взгляда (в обоих видах): ствол наводится не параллельно взгляду, а на точку под перекрестием
  // (баллистика + параллакс), поэтому маркер орудия стоит у перекрестия, а не падает под него. Точка — первое попадание луча
  // в препятствие/землю, но не дальше cam.getConvergenceDistance(): 300 м в снайперском режиме, ~175 м от 3-го лица (на
  // горизонт и в небо сводим ровно на эту дальность). Не вышло посчитать (точка вплотную/позади дула/вне досягаемости) —
  // остаётся обычное наведение по взгляду.
  cam.getViewRay(_viewOrigin, _viewDir);
  tank.getMuzzle(_muzzlePos, _muzzleDir);
  const aimed = projectiles.computeGunAim(_viewOrigin, _viewDir, _muzzlePos, tankConfig.weapon, _gunAim, cam.getConvergenceDistance());
  hud.setAimRange(aimed ? _gunAim.range : 0); // маркер орудия покажет положение снаряда на дальности сведения (ровно в перекрестии)
  if (aimed) {
    // На наклонённом корпусе реальный азимут ствола чуть отличается от угла башни (поворот идёт вокруг наклонной оси).
    // Это смещение измеряется прямо с модели: угол башни минус фактический азимут дула — и добавляется к команде.
    // Без накопления состояния: смещение мгновенное, поэтому раскачки и «заматывания» нет.
    const bias = clamp(wrapAngle(tank.turretYaw - Math.atan2(-_muzzleDir.x, -_muzzleDir.z)), -0.1, 0.1);
    // Так же по тангажу: стабилизатор в tank.js считает возвышение ствола приближённо (pitch·cos a − roll·sin a), и на сильно
    // наклонённом корпусе реальный угол дула отличается от «угол ствола + наклон корпуса» на доли градуса (0.3–0.9 мрад, это
    // до полупикселя в 3-м лице). Поправка — мгновенная геометрическая разница, измеренная по модели: ни накопления, ни раскачки.
    const hullElev = tank.hullElevationAtTurret();
    const pitchModelErr = clamp(Math.asin(clamp(_muzzleDir.y, -1, 1)) - (tank.gunPitch + hullElev), -0.05, 0.05);
    tank.setAim(_gunAim.yaw + bias, _gunAim.pitch + (tankConfig.gunStabilizer - 1) * hullElev - pitchModelErr);
  }

  tank.update(dt, { throttle: input.throttle, steer: input.steer }, world);

  // Свежие дуло и ось ствола — ПОСЛЕ tank.update и непосредственно перед выстрелом. Матрицы модели обновились вместе с
  // башней и стабилизатором, поэтому здесь те же pos/dir, по которым HUD в этом же кадре считает predictImpact (его
  // update идёт ниже, уже после танка, и не двигает его). Раньше сюда попадали векторы, снятые ДО tank.update: ствол за
  // кадр доворачивает (на dt = 0.05 это до ~1.7°), и снаряд уходил мимо маркера — в сторону устаревшего ствола.
  tank.getMuzzle(_muzzlePos, _muzzleDir);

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

  projectiles.update(dt);
  effects.update(dt, cam.camera, renderer);
  world.update(tank.x, tank.z, cam.camera.position);
  mode.update(dt);

  hud.update(dt, mode.getState()); // строго после всего остального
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
window.game = { tank, cam, world, input, renderer, scene, effects, projectiles, hud, mode, tick };
