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
//   Границу обозначает ТОНКАЯ КРУГОВАЯ ЛИНИЯ по рельефу: пояс 0.5 м из трёх рядов вершин (внутри / ось / снаружи),
//   высота = getGroundHeight + 0.10 м (без Z-fighting и без провалов на склонах), 256 сегментов. Линия ВСЕГДА сплошная
//   и сама показывает загрузку: залитая часть круга (от угла 0 до |value|) идёт цветом той стороны, что владеет
//   прогрессом, остаток — нейтральным; ведущий кончик ярче всех; у взятой точки кончик гаснет и разгорается бегущая
//   дуга, стартующая с того же угла 0.
//
// ЗАГРУЗКА НА ПОВЕРХНОСТИ — ТОЛЬКО КОНТУР (волны-импульса нет как класса). Контур идёт СЫРЫМ value:
//   uProgress = |value|, а value — интеграл delta, он и так гладкий. Второго сглаживателя нет, поэтому край заливки
//   стоит ровно там же, где цифры HUD: при 50 % кончик на 180°, при взятии круг полный в тот же кадр, когда value
//   дошло до 1, без догонялки. shownValue остался только флагу (его движение и цвет).
//   От импульса осталась одна величина — activity, энергия активности: 1 — точку активно берут, activityContested —
//   спор без перевеса, 0 — взята или пуста. Она сглажена (damp) и подсвечивает ведущий кончик контура.
//   lockBlend — переток кончик → бегущая дуга при взятии/отборе точки: кончик гаснет, дуга разгорается, стартуя
//   с угла 0 (фаза дуги по фронту взятия сбрасывается в 0 ровно тогда, когда она ещё невидима).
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
  poleTop: 13.9, // м над грунтом — верх стойки (чистая вершина, без шкива и кронштейна)

  // флаг
  flagSize: [2.2, 1.4], // м
  flagMinY: 1.8, // м — локальная Y центра флага при |value| = 0
  flagMaxY: 12.8, // м — при |value| = 1 (верхний край полотна = 13.5 м, ниже вершины стойки)
  flagSegments: [14, 6], // сегменты полотна по длине и высоте — по ним гуляет волна ткани
  flagWaveAmp: 0.2, // м — амплитуда волны у свободного края (у древка ноль)
  flagWaveLength: 3.2, // рад — набегание волны вдоль полотна
  flagWaveSpeed: 2.4, // рад/с — скорость бега волны
  flagSwayAmp: 0.05, // м — вертикальное покачивание свободного края
  flagSwaySpeed: 1.1, // рад/с — скорость покачивания
  flagSwayLength: 1.6, // рад — набегание покачивания вдоль полотна
  flagWaveYSkew: 0.6, // рад/м — сдвиг фазы волны по высоте полотна (ткань колышется не строем)
  flagTimeWrap: 1000, // с — до какого значения растёт время анимации (чтобы число не пухло в долгой сессии)
  flagHoistWrap: 0.22, // м — сколько полотна от древка загибается вокруг стойки (обмотка, зазора нет)
  flagHoistAngle: 100, // град — на сколько обмотка уходит назад по −Z от касательной точки (угол 0, +X)
  flagHoistBlend: 0.25, // м — на каком участке после обмотки волна ткани выходит на полную амплитуду

  // граница зоны: тонкое круговое кольцо, лежащее на рельефе (три ряда вершин: внутри / ось / снаружи)
  ringWidth: 0.5, // м — ширина пояса линии (ось — ровно на радиусе зоны, ряды через 0.25 м)
  ringSegments: 256, // сегментов по кругу (периметр 157 м → шаг ≈ 0.6 м): линия не рвётся на склонах
  ringLift: 0.10, // м — приподнято над грунтом, чтобы не мерцать с ним и не тонуть между вершинами
  ringGlowWidth: 0.07, // доля круга — ширина бегущей подсветки (≈25°); край мягкий, но это одна дуга, не черточки
  ringGlowBoost: 0.9, // сила подсветки: насколько дуга светлее основной линии
  ringGlowSpeed: 0.18, // об/с — скорость бегущей дуги у взятой точки
  ringSharpness: 7, // 1/с — сглаживание цвета/непрозрачности линии при смене состояния
  ringTipSpan: 0.008, // доля круга — длина ведущего кончика прогресса перед краем заливки (≈2.9°)
  ringTipGain: 0.35, // насколько кончик светлеет к белому (0.35 = чуть светлее основного цвета, без вспышки)
  ringFillEdge: 0.006, // доля круга — полуширина мягкой кромки прогресса (≈2.2°)
  ringBaseOpacity: 0.5, // прозрачность незалитого остатка круга (нейтральный цвет)
  ringFillOpacity: 0.97, // прозрачность залитой прогрессом части (цвет стороны)

  // энергия активности — единственное, что осталось от импульса: она держит ведущий кончик контура
  activitySharpness: 3.5, // 1/с — сглаживание энергии (без хлопков при смене режима)
  activityContested: 0.55, // уровень энергии при споре: перевеса нет, но точка «дышит» кончиком
  lockSharpness: 3.0, // 1/с — ОДНА резкость перетока кончик → бегущая дуга (lockBlend)

  colors: {
    concrete: 0x2a2c2b, // тёмный графит
    metal: 0x3a3d38, // тёмный металл
    flagEnemy: 0x8a4038, // приглушённый красный   (value = −1)
    flagNeutral: 0x6b6f5e, // серо-оливковый       (value = 0)
    flagAlly: 0x5a7a4a, // приглушённый зелёный    (value = +1)
    ringNeutral: 0xf4f6ef, // мягкий белый — нейтраль и процесс захвата
    ringAlly: 0x8fc95a, // круг захвачен союзниками
    ringEnemy: 0xd2503c, // круг захвачен противником
    ringContested: 0xe0b34a, // спор — янтарный (контур не показывает сторону, пока перевеса нет)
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
    this.ringGlowPhase = 0; // фаза бегущей дуги (0…1); при взятии точки стартует с угла 0 и идёт непрерывно
    this.ringGlow = 0; // сила бегущей дуги 0…1 (= lockBlend; прежнее имя поля сохранено для отчётов)
    this.lockBlend = 0; // 0…1 — переток энергии из кончика в бегущую дугу при взятии и отборе точки
    this.lockGlow = 0; // подъём дуги = lockBlend · ringGlowBoost (уходит в uGlowBoost)
    this.flagTime = 0; // время анимации ткани флага, с

    // ── энергия активности: единственная величина, которая пережила импульс (для кончика контура) ──
    this.activity = 0; // 0…1: 1 — точку активно берут, activityContested — спор, 0 — взята или пуста
    this._lockedPrev = false; // владелец в прошлом кадре: по фронту ставим фазу дуги в 0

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
    this._updatePulse(dt); // энергия активности и переток кончик → дуга (фаз, крутящихся сами по себе, нет)
    this._updateBoundary(dt);
    this._updateFlag(dt);
  }

  /**
   * Состояние анимации поверхности. Крутящихся фаз больше нет: контур показывает СЫРОЙ value и идёт вровень с HUD.
   * Здесь остались только энергия активности (яркость ведущего кончика) и переток кончик → бегущая дуга.
   */
  _updatePulse(dt) {
    const c = this.config;
    const locked = this.owner !== 'neutral';
    const active = Math.abs(this.delta) > 1e-4;
    const wasLocked = this._lockedPrev;
    this._lockedPrev = locked;

    // 1. Энергия активности: активный захват → 1, спор без перевеса → activityContested, взята/пуста → 0.
    const energyTarget = locked ? 0 : active ? 1 : this.contested ? c.activityContested : 0;
    this.activity = damp(this.activity, energyTarget, c.activitySharpness, dt);
    if (energyTarget === 0 && this.activity < 0.004) this.activity = 0;

    // 2. Переток кончик → дуга: одна резкость на оба конца перехода.
    this.lockBlend = damp(this.lockBlend, locked ? 1 : 0, c.lockSharpness, dt);
    if (!locked && this.lockBlend < 0.004) this.lockBlend = 0;
    this.ringGlow = this.lockBlend;

    // 3. Фаза дуги: по фронту взятия фиксируется в 0, пока дуга ещё невидима (lockBlend ≈ 0) — конец прогресса
    //    при 100 % стоит ровно на угле 0, и дуга стартует оттуда же. Дальше идёт непрерывно.
    if (locked && !wasLocked) this.ringGlowPhase = 0;
    if (locked || this.lockBlend > 0.001) this.ringGlowPhase = (this.ringGlowPhase + dt * c.ringGlowSpeed) % 1;
  }

  /** Записывает shownValue в высоту и цвет флага: высота = |value|, цвет — lerp красный ↔ серо-оливковый ↔ зелёный. */
  _applyVisual() {
    const c = this.config;
    const sv = clamp(this.shownValue, -1, 1);
    this.flagHeight = Math.abs(sv);
    this.flagGroup.position.y = c.flagMinY + (c.flagMaxY - c.flagMinY) * this.flagHeight;
    this._mats.flag.color.copy(this._colNeutral).lerp(sv >= 0 ? this._colAlly : this._colEnemy, this.flagHeight);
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

    // Вершина: только чистый оголовок стойки — шкива и кронштейна нет.
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(c.poleRadius * 1.5, c.poleRadius * 1.5, 0.14, 12), m.metal);
    cap.name = 'PoleCap';
    cap.position.y = c.poleTop;
    mast.add(cap);

    // Флаг: полотно с сеткой (flagSegments) — по ней гуляет волна ткани. Начало координат меша — ось стойки,
    // поэтому древко всегда остаётся на месте, как бы полотно ни полоскалось.
    this.flagGroup = new THREE.Group();
    this.flagGroup.name = 'FlagGroup';
    const [fw, fh] = c.flagSize;
    const [sx, sy] = c.flagSegments;
    const flagGeo = new THREE.PlaneGeometry(fw, fh, sx, sy);
    flagGeo.translate(fw / 2, 0, 0); // x = 0 — древко, x = fw — свободный край
    const flag = new THREE.Mesh(flagGeo, m.flag);
    flag.name = 'Flag';
    // flag.position.x не сдвигается: первые flagHoistWrap метров полотна сами обёрнуты вокруг стойки.
    this.flagGroup.add(flag);
    mast.add(this.flagGroup);
    this.flag = flag;

    // Базовые координаты полотна (уже с обмоткой древка), исходная дуговая координата каждого вертекса и буфер ткани.
    this._flagPos = flagGeo.attributes.position;
    this._flagArc = new Float32Array(this._flagPos.count); // x0: 0 у древка … fw у свободного края
    for (let i = 0; i < this._flagPos.count; i++) this._flagArc[i] = this._flagPos.getX(i);
    this._flagBase = this._wrapFlagBase(this._flagArc);
    this._flagPos.array.set(this._flagBase);
    this._flagPos.needsUpdate = true;
    this._flagGeo = flagGeo;
  }

  /**
   * Обмотка древка. Первые flagHoistWrap метров полотна (исходная abscissa x0 ∈ [0, wrapLen]) ложатся на цилиндр
   * радиуса poleRadius + 0.01: от касательной точки (угол 0, +X) назад по −Z на flagHoistAngle градусов. Остальное
   * полотно продолжает идти в +X, сдвинутое так, чтобы касание было непрерывным — зазора между полотном и стойкой
   * нет ни с одного ракурса, и в цилиндр обмотка не проваливается (радиус чуть больше стойки).
   */
  _wrapFlagBase(arcX) {
    const c = this.config;
    const wrapLen = c.flagHoistWrap;
    const R = c.poleRadius + 0.01;
    const sweep = (c.flagHoistAngle * Math.PI) / 180;
    const endX = R * Math.cos(-sweep);
    const endZ = R * Math.sin(-sweep);
    const base = Float32Array.from(this._flagPos.array);
    for (let i = 0; i < base.length; i += 3) {
      const x0 = arcX[i / 3];
      if (x0 <= wrapLen) {
        const th = -(x0 / wrapLen) * sweep; // 0 → −sweep: уходим назад по −Z
        base[i] = R * Math.cos(th);
        base[i + 2] = R * Math.sin(th);
      } else {
        base[i] = endX + (x0 - wrapLen); // дальше полотно идёт как раньше, в +X
        base[i + 2] = endZ;
      }
    }
    return base;
  }

  /**
   * Волна ткани: смещение по Z (вбок от плоскости полотна) + лёгкое покачивание по Y. Коэффициент амплитуды считается
   * по ИСХОДНОЙ дуговой координате x0 (_flagArc: 0 у древка, 1 у свободного края), фаза бежит вдоль полотна.
   * Z-смещение дополнительно умножается на smoothstep по выходу из обмотки (flagHoistWrap … + flagHoistBlend):
   * обмотка сидит на стойке мёртво, волна растёт только после неё — полотно не отходит от древка и не клиппит в цилиндр.
   */
  _updateFlag(dt) {
    const c = this.config;
    if (!this._flagPos) return;
    this.flagTime = (this.flagTime + dt) % c.flagTimeWrap;
    const [fw] = c.flagSize;
    const t = this.flagTime;
    const base = this._flagBase;
    const arc = this._flagArc;
    const arr = this._flagPos.array;
    const wrapLen = c.flagHoistWrap;
    const wrapEnd = wrapLen + c.flagHoistBlend;
    for (let i = 0, v = 0; i < arr.length; i += 3, v++) {
      const x0 = arc[v];
      const y = base[i + 1];
      const k = x0 / fw; // 0 у древка, 1 у свободного края
      const g = clamp((x0 - wrapLen) / (wrapEnd - wrapLen), 0, 1); // 0 в обмотке → 1 после неё
      const exit = g * g * (3 - 2 * g); // smoothstep: волна выходит плавно, без излома у стойки
      const wave = Math.sin(t * c.flagWaveSpeed - k * c.flagWaveLength + y * c.flagWaveYSkew);
      arr[i] = base[i];
      arr[i + 1] = base[i + 1] + c.flagSwayAmp * k * exit * Math.sin(t * c.flagSwaySpeed - k * c.flagSwayLength);
      arr[i + 2] = base[i + 2] + c.flagWaveAmp * k * wave * exit;
    }
    this._flagPos.needsUpdate = true;
    this._flagGeo.computeVertexNormals(); // без пересчёта нормалей полотно выглядело бы плоским при косом свете
  }

  // ───────────────────────────── визуал: круговая граница зоны ─────────────────────────────

  /**
   * Круговая граница зоны — контур загрузки. Пояс шириной ringWidth из ТРЁХ рядов вершин (внутренний / ось /
   * внешний), каждая вершина ЛЕЖИТ НА РЕЛЬЕФЕ (getGroundHeight + ringLift): на косом склоне линия не проваливается
   * между рядами и не тонет в грунте. Каждой вершине пишется угловое положение aAngle — по нему шейдер рисует
   * прогресс без вращения меша (поворот сломал бы привязку к рельефу). Шов круга дублируется геометрией: последний
   * столбец вершин повторяет нулевой, поэтому на стыке нет ниточек.
   */
  _buildBoundary() {
    const c = this.config;
    const N = c.ringSegments;
    const R = c.radius;
    const half = c.ringWidth / 2;
    const rows = [R - half, R, R + half]; // три ряда: внутри / ось / снаружи
    const pos = [];
    const ang = [];
    const idx = [];
    for (let i = 0; i <= N; i++) {
      const a = (i / N) * Math.PI * 2;
      const cos = Math.cos(a);
      const sin = Math.sin(a);
      for (const r of rows) {
        const x = cos * r;
        const z = sin * r;
        pos.push(x, this.world.getGroundHeight(this.x + x, this.z + z) - this.baseY + c.ringLift, z);
        ang.push(a);
      }
    }
    for (let i = 0; i < N; i++) {
      for (let r = 0; r < rows.length - 1; r++) {
        const a0 = i * rows.length + r;
        const a1 = (i + 1) * rows.length + r;
        idx.push(a0, a1, a0 + 1, a0 + 1, a1, a1 + 1);
      }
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
        uColor: { value: new THREE.Color(c.colors.ringNeutral) }, // цвет залитой части (сторона прогресса)
        uNeutral: { value: new THREE.Color(c.colors.ringNeutral) }, // цвет незалитого остатка круга
        uProgress: { value: 0 }, // p = |value| (сырой, как цифры HUD) — доля круга от угла 0, залитая прогрессом
        uEdge: { value: c.ringFillEdge }, // полуширина мягкой кромки прогресса (доля круга)
        uTip: { value: 0 }, // tipStrength = activity · (1 − lockBlend)
        uTipSpan: { value: c.ringTipSpan }, // длина ведущего кончика (доля круга)
        uTipGain: { value: c.ringTipGain }, // насколько кончик светлеет к белому
        uOpacityOff: { value: c.ringBaseOpacity }, // прозрачность незалитой части
        uOpacityOn: { value: c.ringFillOpacity }, // прозрачность залитой части
        uGlowAngle: { value: 0 }, // положение бегущей дуги по кругу, 0…1
        uGlowWidth: { value: c.ringGlowWidth }, // ширина дуги (доля круга)
        uGlowBoost: { value: 0 }, // сила дуги: 0 — дуги нет (идёт захват), ringGlowBoost — точка взята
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
        uniform vec3 uNeutral;
        uniform float uProgress;
        uniform float uEdge;
        uniform float uTip;
        uniform float uTipSpan;
        uniform float uTipGain;
        uniform float uOpacityOff;
        uniform float uOpacityOn;
        uniform float uGlowAngle;
        uniform float uGlowWidth;
        uniform float uGlowBoost;
        varying float vAngle;
        void main() {
          float a01 = clamp(vAngle / 6.2831853, 0.0, 1.0); // положение по кругу 0…1 от угла 0
          float p = clamp(uProgress, 0.0, 1.0);

          // Залитая часть: от угла 0 до p, кромка мягкая по обе стороны от p.
          float lo = max(p - uEdge, 0.0);
          float hi = min(p + uEdge, 1.0);
          float filled = 1.0 - smoothstep(lo, max(hi, lo + 0.0001), a01);
          if (p >= 0.999) filled = 1.0;              // полный круг: шва нет ни при каком ракурсе
          filled *= clamp(p / 0.01, 0.0, 1.0);       // при p = 0 у угла 0 нет даже точки

          vec3 col = mix(uNeutral, uColor, filled);  // незалитое — нейтральное, залитое — цветом стороны
          float a = mix(uOpacityOff, uOpacityOn, filled);

          // Ведущий кончик: полоса uTipSpan перед краем прогресса светлеет к белому (сила — tipStrength).
          float d = p - a01;                         // > 0 — внутри залитой части
          float tip = smoothstep(-0.004, 0.002, d) * (1.0 - smoothstep(uTipSpan * 0.7, uTipSpan, d));
          tip *= uTip * step(0.001, p) * (1.0 - step(0.999, p)); // на обоих концах прогресса кончика нет
          col = mix(col, vec3(1.0), tip * uTipGain);
          a = min(1.0, a + tip * 0.2);

          // Бегущая дуга у взятой точки: стартует от угла 0, куда приходит конец прогресса при 100 %.
          float dist = abs(fract(a01 - uGlowAngle + 0.5) - 0.5);
          float arc = (1.0 - smoothstep(0.0, uGlowWidth, dist)) * uGlowBoost;
          col = mix(col, vec3(1.0), arc * 0.9);
          a = min(1.0, a + arc * 0.2);

          if (a <= 0.004) discard;
          gl_FragColor = vec4(col, a);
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
    this._colRingContested = new THREE.Color(c.colors.ringContested); // спор: перенесён из удалённой волны
  }

  /**
   * Кадр границы. Линия ВСЕГДА сплошная — ни черточек, ни делений ни в каком состоянии.
   * Кольцо само показывает загрузку и берёт её из СЫРОГО value — ровно того числа, что стоит в HUD, поэтому край
   * заливки не отстаёт от плашки и не дорисовывается после «ЗАХВАЧЕНА». Залитая часть круга (от угла 0 до |value|)
   * идёт цветом владеющей стороны, остаток — нейтральный; ведущий кончик ярче всех и живёт от энергии активности.
   * При взятии точки кончик гаснет, а с той же скоростью разгорается бегущая дуга (один lockBlend), стартующая
   * ровно с угла 0. shownValue сюда не заходит: он остался флагу.
   */
  _updateBoundary(dt) {
    if (!this.boundary) return;
    const c = this.config;
    const u = this._ringMat.uniforms;
    const locked = this.owner !== 'neutral';
    const v = clamp(this.value, -1, 1); // СЫРОЙ value: тот же, что в цифрах HUD

    // Цвет: сторона, владеющая прогрессом (знак value), спор — янтарный, около нуля — нейтральный белый.
    let target;
    if (locked) target = this.owner === 'ally' ? this._colRingAlly : this._colRingEnemy;
    else if (Math.abs(v) < 0.02) target = this._colRingNeutral;
    else if (this.contested) target = this._colRingContested;
    else target = v > 0 ? this._colRingAlly : this._colRingEnemy;
    u.uColor.value.lerp(target, Math.min(1, dt * c.ringSharpness));

    u.uProgress.value = Math.abs(v);

    // Переток: кончик от энергии активности, дуга — от того же lockBlend (резкость общая, см. _updatePulse).
    this.lockGlow = this.lockBlend * c.ringGlowBoost;
    this.ringGlow = this.lockBlend;
    u.uTip.value = this.activity * (1 - this.lockBlend);
    u.uGlowBoost.value = this.lockGlow;
    u.uGlowAngle.value = this.ringGlowPhase;
  }
}
