// capturePoint.js — «Точка захвата»: 3D-объект (мачта с флагом и вешки по периметру квадрата зоны) и ядро логики захвата.
//
// Разделение для переноса в Godot 4:
//   • СОСТОЯНИЕ — обычные поля экземпляра (value, allyCount, enemyCount, contested; owner — производное).
//     В Godot это переменные скрипта на Node3D «CapturePoint».
//   • ЛОГИКА — update(dt, units): считает юнитов в зоне и двигает value. Знает только про units = [{position:{x,z}, team, alive}],
//     ни про танки, ни про Three.js. contains(x, z) — единственная проверка «внутри ли зона» (в Godot — Area3D).
//   • ВИЗУАЛ — один THREE.Group (this.group); строится в _build*(), обновляется в _applyVisual().
//
// МОДЕЛЬ СОСТОЯНИЯ — ОДНА ось: value ∈ [−1, +1]: −1 — точка полностью у врага, +1 — полностью у союзников, старт 0.
//   owner (производное): value ≥ +1 → 'ally', value ≤ −1 → 'enemy', иначе 'neutral'.
//   Скорость: delta = clamp(allyCount − enemyCount, −2, +2) · (1 / captureTime); value += delta · dt.
//   Отсюда сразу: 1v1 → delta = 0, заморозка; 2v1 → ход в пользу большинства со скоростью ×1; 2v0 → ×2.
//   contested = в зоне обе стороны и delta === 0 (для HUD).
//
// ЗОНА — КРУГ радиусом 25 м с центром в точке: hypot(x − cx, z − cz) ≤ radius. Заезд с любой стороны регистрируется
//   ровно на радиусе — углов и «мёртвых зон» у квадрата больше нет.
//   Границу обозначает ТОНКАЯ КРУГОВАЯ ЛИНИЯ по рельефу: пояс 0.45 м, вершины = getGroundHeight + 0.04 м (без Z-fighting),
//   128 сегментов. Цвет/анимация линии зависят от состояния: белая статичная (нейтраль, идёт захват) или цвет владельца
//   с бегущим пунктиром (точка взята полностью).
//
// Флаг: высота = |value| (ход flagMinY…flagMaxY по стойке), цвет полотна — плавный lerp по value:
//   −1 → приглушённый красный, 0 → серо-оливковый, +1 → приглушённый зелёный. Движение сглаживается (shownValue).
//
// Координаты: XZ — плоскость, Y вверх. Все размеры — метры. Высота основания — СТРОГО world.getGroundHeight(cx, cz).

import * as THREE from 'three';
import { clamp, damp } from './mathUtils.js';

/** Все параметры режима и объекта — здесь, чтобы не искать «магические» числа по коду. */
export const CAPTURE_POINT_CONFIG = {
  x: 0,
  z: 0,

  // ── логика ──
  radius: 25, // м — радиус круговой зоны захвата
  captureTime: 8, // с — полный ход 0 → ±1 при перевесе в 1 юнита
  maxAdvantage: 2, // перевес считается не больше чем на 2 юнита (clamp(ally − enemy, −2, +2))

  // ── отображение ──
  flagSharpness: 6, // 1/с — сглаживание движения и цвета флага (экспоненциальное; отставание ≈ 0.17 с)

  // мачта
  embed: 0.5, // м — на сколько основание заглублено в грунт (чтобы не висело на уклоне)
  baseSize: [1.6, 1.0, 1.6], // м — бетонный блок (ширина, высота, глубина)
  poleRadius: 0.12,
  poleTop: 13.9, // м над грунтом — верх стойки
  pulleyRadius: 0.34, // м — диск шкива; на 55 м это ~7 px, поэтому силуэт «мачта со шкивом» читается
  bracketLength: 0.65, // м — вынос кронштейна от стойки: между стойкой и диском виден просвет
  pulleyY: 13.93, // м над грунтом — центр шкива: низ диска (13.59) выше верхнего края флага (13.5); верх ≈ 14.27 м

  // флаг
  flagSize: [2.2, 1.4], // м
  flagMinY: 1.8, // м — локальная Y центра флага при |value| = 0
  flagMaxY: 12.8, // м — при |value| = 1 (верхний край флага = 13.5 м, ниже шкива)

  // граница зоны: тонкое круговое кольцо, лежащее на рельефе
  ringWidth: 0.45, // м — ширина пояса линии (ось — ровно на радиусе зоны)
  ringSegments: 128, // сегментов по кругу (периметр 157 м → шаг ≈ 1.2 м)
  ringLift: 0.04, // м — приподнято над грунтом, чтобы не мерцать с ним (Z-fighting)
  ringDashCount: 18, // сегментов пунктира при полном захвате
  ringSpinSpeed: 0.3, // об/с — скорость бегущего пунктира (размеренно, без спешки)

  // волна захвата: светящийся пояс, расходящийся от мачты до границы зоны
  waveRadius: 25, // м — предел расхождения (совпадает с radius: волна доходит до линии зоны)
  waveBand: 5.5, // м — ширина светящегося пояса
  waveSegments: 96, // сегментов по кругу (положение каждого пересчитывается каждый кадр — держим умеренным)
  wavePeriodActive: 2.0, // с — проход волны, пока точку активно берут
  wavePeriodHold: 4.6, // с — медленный дежурный импульс, когда точка уже чья-то
  waveOpacityActive: 0.88, // яркость волны при активном захвате
  waveOpacityHold: 0.34, // яркость дежурного импульса
  waveLift: 0.12, // м — пояс приподнят над грунтом (не мерцает с рельефом и бордюром)

  colors: {
    concrete: 0x2a2c2b, // тёмный графит
    metal: 0x3a3d38, // тёмный металл
    flagEnemy: 0x8a4038, // приглушённый красный   (value = −1)
    flagNeutral: 0x6b6f5e, // серо-оливковый       (value = 0)
    flagAlly: 0x5a7a4a, // приглушённый зелёный    (value = +1)
    ringNeutral: 0xf4f6ef, // мягкий белый — нейтраль и процесс захвата
    ringAlly: 0x8fc95a, // круг захвачен союзниками
    ringEnemy: 0xd2503c, // круг захвачен противником
    waveAlly: 0x8fc95a, // волна своих — хаки-зелёный (как полоса в HUD)
    waveEnemy: 0xd2503c, // волна противника — приглушённый красный
    waveContested: 0xe0b34a, // спор — янтарный
  },
};

export class CapturePoint {
  /**
   * @param {THREE.Scene} scene
   * @param {import('./world.js').World} world — нужен только getGroundHeight(x, z)
   */
  constructor(scene, world) {
    const c = CAPTURE_POINT_CONFIG;
    this.scene = scene;
    this.world = world;
    this.config = c;

    // ── состояние ──
    this.value = 0; // −1 (враг) … +1 (союзники)
    this.allyCount = 0; // живых союзников в зоне (на последнем update)
    this.enemyCount = 0;
    this.delta = 0; // текущая скорость value, 1/с (со знаком)
    this.contested = false; // в зоне обе стороны, и перевеса нет
    this.radius = c.radius;

    // ── отображение (производное от value; логике не нужно) ──
    this.shownValue = 0; // сглаженный value: по нему двигается и красится флаг
    this.flagHeight = 0; // |shownValue|, 0..1
    this.ringPhase = 0; // фаза бегущего пунктира кольца (0…1), крутится только у взятой точки
    this.ringDash = 0; // 0 — сплошная белая линия, 1 — пунктир владельца (плавный переход)
    this.waveOn = false; // волны идут только во время захвата/спора и гаснут у взятой точки
    this.waveTime = 0; // фаза волны захвата, с (растёт, только пока waveOn)
    this.waveLevel = 0; // сглаженная яркость волны 0..1 (плавно разгорается и гаснет)

    this.x = c.x;
    this.z = c.z;
    // Высота основания — СТРОГО из рельефа в центре точки.
    this.baseY = world.getGroundHeight(this.x, this.z);

    // ── визуал: один Group; его начало — основание мачты на грунте ──
    this.group = new THREE.Group();
    this.group.name = 'CapturePoint';
    this.group.position.set(this.x, this.baseY, this.z);

    this._mats = {
      concrete: new THREE.MeshStandardMaterial({ color: c.colors.concrete, roughness: 0.9, metalness: 0 }),
      metal: new THREE.MeshStandardMaterial({ color: c.colors.metal, roughness: 0.5, metalness: 0.6 }),
      flag: new THREE.MeshStandardMaterial({ color: c.colors.flagNeutral, roughness: 0.95, metalness: 0, side: THREE.DoubleSide }),
    };
    this._colEnemy = new THREE.Color(c.colors.flagEnemy);
    this._colNeutral = new THREE.Color(c.colors.flagNeutral);
    this._colAlly = new THREE.Color(c.colors.flagAlly);

    this._buildMast();
    this._buildBoundary();
    this._buildWave();

    this.group.traverse((o) => {
      if (o.isMesh) {
        o.castShadow = true;
        o.receiveShadow = true;
      }
    });
    if (this.boundary) this.boundary.castShadow = false; // плоская линия зоны тень не отбрасывает и не принимает
    scene.add(this.group);

    this._applyVisual(); // флаг сразу внизу и серо-оливковый (value = 0)
  }

  // ───────────────────────────── состояние и логика ─────────────────────────────

  /** Владелец — производное от value: ≥ +1 → 'ally', ≤ −1 → 'enemy', иначе 'neutral'. */
  get owner() {
    if (this.value >= 1) return 'ally';
    if (this.value <= -1) return 'enemy';
    return 'neutral';
  }

  /** Внутри ли зоны: расстояние до центра не больше радиуса — круг 25 м, заезд с любой стороны даёт одно и то же. */
  contains(x, z) {
    return Math.hypot(x - this.x, z - this.z) <= this.radius;
  }

  /** Задать value (зажимается в [−1, +1]). snap = true — флаг и цвет перескакивают сразу, без плавного хода. */
  setValue(v, snap = false) {
    this.value = Number.isFinite(v) ? clamp(v, -1, 1) : 0;
    if (snap) {
      this.shownValue = this.value;
      this._applyVisual();
    }
  }

  /**
   * Считает живых юнитов каждой стороны в зоне. Ничего не меняет, кроме allyCount / enemyCount.
   * @param {{position:{x:number,z:number}, team:string, alive:boolean}[]} units
   */
  countUnits(units) {
    let ally = 0;
    let enemy = 0;
    for (const u of units) {
      if (!u.alive || !this.contains(u.position.x, u.position.z)) continue;
      if (u.team === 'ally') ally++;
      else if (u.team === 'enemy') enemy++;
    }
    this.allyCount = ally;
    this.enemyCount = enemy;
  }

  /**
   * Раз в кадр. Логика: считает юнитов в зоне и двигает value; затем плавно подтягивает флаг.
   * @param {number} dt — секунды
   * @param {{position:{x:number,z:number}, team:'ally'|'enemy', alive:boolean}[]} [units]
   * @param {boolean} [frozen] — матч окончен: логика заморожена (value не меняется), но флаг доезжает до своего места
   */
  update(dt, units = [], frozen = false) {
    if (!(dt > 0)) return;
    const c = this.config;
    if (!frozen) {
      this.countUnits(units);
      const advantage = clamp(this.allyCount - this.enemyCount, -c.maxAdvantage, c.maxAdvantage);
      this.delta = advantage / c.captureTime;
      this.contested = this.allyCount > 0 && this.enemyCount > 0 && this.delta === 0;
      this.value = clamp(this.value + this.delta * dt, -1, 1);
    } else {
      this.delta = 0;
    }
    // отображение: экспоненциальное сглаживание к value (отставание ≈ 1 / flagSharpness)
    this.shownValue = damp(this.shownValue, this.value, c.flagSharpness, dt);
    if (Math.abs(this.value - this.shownValue) < 1e-4) this.shownValue = this.value;
    this._applyVisual();
    this._updateWave(dt);
    this._updateBoundary(dt);
  }

  /** Записывает shownValue в высоту и цвет флага: высота = |value|, цвет — lerp красный ↔ серо-оливковый ↔ зелёный. */
  _applyVisual() {
    const c = this.config;
    const sv = clamp(this.shownValue, -1, 1);
    this.flagHeight = Math.abs(sv);
    this.flagGroup.position.y = c.flagMinY + (c.flagMaxY - c.flagMinY) * this.flagHeight;
    this._mats.flag.color.copy(this._colNeutral).lerp(sv >= 0 ? this._colAlly : this._colEnemy, this.flagHeight);
  }

  // ───────────────────────────── визуал: волна захвата ─────────────────────────────

  /**
   * Светящийся пояс-волна: плоское кольцо по рельефу, расходится от мачты к границе зоны (0 → waveRadius).
   * Геометрия — три концентрических «ребра» на каждый угловой сегмент (внешнее, среднее, внутреннее): альфа
   * задаётся пер-вершинным атрибутом (0 → 1 → 0), поэтому у пояса мягкие края, а к краю волны он гаснет.
   * Позиции пересчитываются каждый кадр (пояс едет), высота берётся из getGroundHeight — пояс лежит на рельефе.
   */
  _buildWave() {
    const c = this.config;
    const n = c.waveSegments;
    const R = 4; // 4 ребра на сегмент: хвост → гребень → передний фронт
    const verts = (n + 1) * R;
    const pos = new Float32Array(verts * 3);
    const alpha = new Float32Array(verts);
    // профиль пояса от внешнего края к внутреннему: 0 → 0.35 → 1 → 0 (мягкий хвост и гаснущий фронт)
    const profile = [0, 0.35, 1, 0];
    const index = [];
    for (let i = 0; i <= n; i++) {
      for (let k = 0; k < R; k++) alpha[i * R + k] = profile[k];
    }
    for (let i = 0; i < n; i++) {
      const a = i * R;
      const b = (i + 1) * R;
      for (let k = 0; k < R - 1; k++) index.push(a + k, b + k, a + k + 1, a + k + 1, b + k, b + k + 1);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aAlpha', new THREE.BufferAttribute(alpha, 1));
    geo.setIndex(index);

    // Аддитивное свечение: не перекрывает сцену, не пишет в глубину, работает и на траве, и на бетоне.
    this._waveMat = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color(c.colors.waveAlly) },
        uOpacity: { value: 0 },
      },
      vertexShader: `
        attribute float aAlpha;
        varying float vAlpha;
        void main() {
          vAlpha = aAlpha;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 uColor;
        uniform float uOpacity;
        varying float vAlpha;
        void main() {
          float a = vAlpha * uOpacity;
          if (a <= 0.002) discard;
          gl_FragColor = vec4(uColor, a);
        }
      `,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });

    this.wave = new THREE.Mesh(geo, this._waveMat);
    this.wave.name = 'CaptureWave';
    this.wave.frustumCulled = false; // пояс меняет радиус каждый кадр — рамку не считаем
    this.wave.renderOrder = 2;
    this.wave.castShadow = false;
    this.wave.receiveShadow = false;
    this.group.add(this.wave);

    this._waveRing = { pos, alpha };
    this._colWaveAlly = new THREE.Color(c.colors.waveAlly);
    this._colWaveEnemy = new THREE.Color(c.colors.waveEnemy);
    this._colWaveContested = new THREE.Color(c.colors.waveContested);
  }

  /**
   * Кадр волны. Активный захват (|delta| > 0) — быстрый яркий проход цвета захватывающей стороны;
   * спор — янтарный; удержание без изменений — медленный дешёвый импульс, чтобы точку было видно издалека.
   */
  _updateWave(dt) {
    const c = this.config;
    // Волны идут ТОЛЬКО пока точку берут или оспаривают. Взятая точка (|value| = 1) — волны полностью стоят,
    // вместо них работает вращающееся кольцо-радар (см. _updateBoundary).
    const locked = this.owner !== 'neutral';
    const capturing = Math.abs(this.delta) > 1e-4 || this.contested;
    const on = !locked && capturing;
    if (on !== this.waveOn) {
      this.waveOn = on;
      if (on) this.waveTime = 0; // возобновили захват — волна снова стартует от мачты
    }
    const period = capturing ? c.wavePeriodActive : c.wavePeriodHold;
    // фаза: 0 — пояс у мачты, 1 — у границы зоны. Пока волна погашена, время стоит (никакого «доигрывания»).
    if (on) this.waveTime = (this.waveTime + dt) % period;
    const t = this.waveTime / period;

    // цвет: спорим — янтарь, иначе сторона того, кто двигает value
    const side = this.contested ? 0 : this.delta > 1e-4 ? 1 : this.delta < -1e-4 ? -1 : Math.sign(this.value);
    const target = side === 0 ? this._colWaveContested : side > 0 ? this._colWaveAlly : this._colWaveEnemy;
    this._waveMat.uniforms.uColor.value.lerp(target, Math.min(1, dt * 8));

    // яркость: разгорается при захвате и гаснет в ноль у взятой/нейтральной точки
    this.waveLevel = damp(this.waveLevel, on ? c.waveOpacityActive : 0, 7, dt);
    const fade = Math.sin(Math.PI * Math.min(1, t)) ** 0.7; // гаснет у мачты и у края зоны
    this._waveMat.uniforms.uOpacity.value = this.waveLevel * fade;
    this.wave.visible = this.waveLevel > 0.01;

    // позиции: три ребра вокруг мачты, высота — по рельефу
    const n = c.waveSegments;
    const band = c.waveBand;
    const rOut = c.waveRadius * t;
    const rad = [rOut, Math.max(0, rOut - band * 0.3), Math.max(0, rOut - band * 0.75), Math.max(0, rOut - band)];
    const { pos } = this._waveRing;
    const lift = c.waveLift;
    for (let i = 0; i <= n; i++) {
      const ang = (i / n) * Math.PI * 2;
      const cos = Math.cos(ang);
      const sin = Math.sin(ang);
      for (let k = 0; k < 4; k++) {
        const r = rad[k];
        const x = cos * r;
        const z = sin * r;
        const o = (i * 4 + k) * 3;
        pos[o] = x;
        pos[o + 1] = this.world.getGroundHeight(this.x + x, this.z + z) - this.baseY + lift;
        pos[o + 2] = z;
      }
    }
    this.wave.geometry.attributes.position.needsUpdate = true;
    this.wave.geometry.computeBoundingSphere();
  }

  // ───────────────────────────── визуал: мачта ─────────────────────────────

  _buildMast() {
    const c = this.config;
    const m = this._mats;
    const mast = new THREE.Group();
    mast.name = 'Mast';
    this.group.add(mast);

    // Бетонный блок: центр на уровне грунта, поэтому нижняя половина (embed = 0.5 м из 1 м) под землёй, а на уклоне
    // нижняя кромка всё равно ниже самой низкой точки земли под блоком — щели с подветренной стороны не будет.
    const [bw, bh, bd] = c.baseSize;
    const base = new THREE.Mesh(new THREE.BoxGeometry(bw, bh, bd), m.concrete);
    base.name = 'Base';
    base.position.y = bh / 2 - c.embed;
    mast.add(base);
    const baseTop = bh - c.embed; // верх блока над грунтом (0.5 м)

    // Стойка: от верха блока до poleTop
    const poleH = c.poleTop - baseTop;
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(c.poleRadius, c.poleRadius, poleH, 12), m.metal);
    pole.name = 'Pole';
    pole.position.y = baseTop + poleH / 2;
    mast.add(pole);

    // Ограничители хода флага: нижний сразу под нижним положением флага, верхний — над верхним
    const stopGeo = new THREE.BoxGeometry(0.24, 0.12, 0.24);
    const flagH = c.flagSize[1];
    const stopLow = new THREE.Mesh(stopGeo, m.metal);
    stopLow.name = 'StopLow';
    stopLow.position.y = c.flagMinY - flagH / 2 - 0.12;
    const stopHigh = new THREE.Mesh(stopGeo, m.metal);
    stopHigh.name = 'StopHigh';
    stopHigh.position.y = c.flagMaxY + flagH / 2 + 0.1;
    mast.add(stopLow, stopHigh);

    // Вершина: оголовок, кронштейн в сторону флага и шкив (диск, ось горизонтальная — вдоль Z)
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(c.poleRadius * 1.5, c.poleRadius * 1.5, 0.14, 12), m.metal);
    cap.name = 'PoleCap';
    cap.position.y = c.poleTop;
    const armLen = c.bracketLength;
    const arm = new THREE.Mesh(new THREE.BoxGeometry(armLen, 0.08, 0.08), m.metal);
    arm.name = 'PulleyBracket';
    arm.position.set(armLen / 2, c.pulleyY, 0);
    const pulley = new THREE.Mesh(new THREE.CylinderGeometry(c.pulleyRadius, c.pulleyRadius, 0.1, 20).rotateX(Math.PI / 2), m.metal);
    pulley.name = 'Pulley';
    pulley.position.set(armLen, c.pulleyY, 0);
    mast.add(cap, arm, pulley);

    // Флаг: левый край у стойки. Группа флага — то, что едет по Y; сам прямоугольник сдвинут так, чтобы начало
    // группы лежало на оси стойки в центре высоты полотна.
    this.flagGroup = new THREE.Group();
    this.flagGroup.name = 'FlagGroup';
    const [fw, fh] = c.flagSize;
    const flag = new THREE.Mesh(new THREE.PlaneGeometry(fw, fh), m.flag);
    flag.name = 'Flag';
    flag.position.x = c.poleRadius + 0.02 + fw / 2; // левый край — вплотную к стойке (зазор 2 см)
    this.flagGroup.add(flag);
    mast.add(this.flagGroup);
    this.flag = flag;
  }

  // ───────────────────────────── визуал: круговая граница зоны ─────────────────────────────

  /**
   * Круговая граница зоны: плоский пояс шириной ringWidth, ось — ровно на радиусе radius.
   * Вершины ЛЕЖАТ НА РЕЛЬЕФЕ (getGroundHeight + ringLift), поэтому линия повторяет холмы и не мерцает с грунтом.
   * Каждой вершине пишется угловое положение (aAngle) — по нему шейдер рисует бегущий пунктир без вращения меша
   * (поворот геометрии сломал бы привязку к рельефу).
   */
  _buildBoundary() {
    const c = this.config;
    const N = c.ringSegments;
    const R = c.radius;
    const half = c.ringWidth / 2;
    const pos = [];
    const ang = [];
    const idx = [];
    for (let i = 0; i <= N; i++) {
      const a = (i / N) * Math.PI * 2;
      const cos = Math.cos(a);
      const sin = Math.sin(a);
      for (const r of [R - half, R + half]) {
        const x = cos * r;
        const z = sin * r;
        pos.push(x, this.world.getGroundHeight(this.x + x, this.z + z) - this.baseY + c.ringLift, z);
        ang.push(a);
      }
    }
    for (let i = 0; i < N; i++) {
      const a0 = i * 2;
      const a1 = (i + 1) * 2;
      idx.push(a0, a1, a0 + 1, a0 + 1, a1, a1 + 1);
    }
    // Защита от «мусорного» рельефа: NaN-вершины заставили бы Three ругаться каждый кадр — тогда линии просто нет.
    for (const v of pos) {
      if (Number.isFinite(v)) continue;
      console.warn('[CapturePoint] граница зоны: getGroundHeight вернул не число — линия зоны пропущена');
      this.boundary = null;
      return;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('aAngle', new THREE.Float32BufferAttribute(ang, 1));
    geo.setIndex(idx);
    geo.computeBoundingSphere();

    this._ringMat = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color(c.colors.ringNeutral) },
        uOpacity: { value: 0.85 },
        uPhase: { value: 0 }, // смещение пунктира (бегущая волна сегментов)
        uDash: { value: 0 }, // 0 — сплошная линия, 1 — пунктир владельца
        uDashCount: { value: c.ringDashCount },
      },
      vertexShader: `
        attribute float aAngle;
        varying float vAngle;
        void main() {
          vAngle = aAngle;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 uColor;
        uniform float uOpacity;
        uniform float uPhase;
        uniform float uDash;
        uniform float uDashCount;
        varying float vAngle;
        void main() {
          float s = fract(vAngle / 6.2831853 * uDashCount - uPhase);
          float dash = smoothstep(0.0, 0.04, s) * smoothstep(0.58, 0.50, s); // сегмент с мягкими краями
          float a = uOpacity * mix(1.0, dash, uDash);
          if (a <= 0.004) discard;
          gl_FragColor = vec4(uColor, a);
        }
      `,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    this.boundary = new THREE.Mesh(geo, this._ringMat);
    this.boundary.name = 'ZoneBoundary';
    this.boundary.frustumCulled = false;
    this.boundary.renderOrder = 1;
    this.boundary.castShadow = false;
    this.boundary.receiveShadow = false;
    this.group.add(this.boundary);

    this._colRingNeutral = new THREE.Color(c.colors.ringNeutral);
    this._colRingAlly = new THREE.Color(c.colors.ringAlly);
    this._colRingEnemy = new THREE.Color(c.colors.ringEnemy);
  }

  /**
   * Кадр границы. Взятая точка (|value| = 1): линия красится в цвет владельца и превращается в бегущий пунктир —
   * ровный «радар», показывающий, что зона удерживается. Пока идёт захват или спор — линия белая и неподвижная.
   */
  _updateBoundary(dt) {
    if (!this.boundary) return;
    const c = this.config;
    const locked = this.owner !== 'neutral';
    const target = locked ? (this.owner === 'ally' ? this._colRingAlly : this._colRingEnemy) : this._colRingNeutral;
    const k = Math.min(1, dt * 7);
    this._ringMat.uniforms.uColor.value.lerp(target, k);
    this.ringDash = damp(this.ringDash, locked ? 1 : 0, 6, dt);
    this._ringMat.uniforms.uDash.value = this.ringDash;
    this._ringMat.uniforms.uOpacity.value = locked ? 0.95 : 0.85;
    if (locked) {
      this.ringPhase = (this.ringPhase + dt * c.ringSpinSpeed) % 1;
      this._ringMat.uniforms.uPhase.value = this.ringPhase;
    }
    // пока пунктира нет, фаза не важна; но при возврате в пунктир продолжаем с того же места — без рывка
  }
}
