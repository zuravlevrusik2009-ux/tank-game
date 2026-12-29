// gameMode.js — режим «Захват точки»: реестр юнитов, тестовые манекены, состояние матча (тикеты, таймер).
//
// Разделение для переноса в Godot 4:
//   • СОСТОЯНИЕ МАТЧА — числа (allyScore, enemyScore, timeLeft, finished, winner); логика — GameMode.update(dt).
//   • Юниты — любые объекты {position:{x,y,z}, team:'ally'|'enemy', alive:boolean}: так CapturePoint не знает ни про
//     танки, ни про манекены. Игрок подключается через PlayerUnit (адаптер: position берётся из tank.x / tank.z).
//   • HUD получает только getState() — готовый срез состояния, без ссылок на объекты игры.
//   • Манекены (DummyTank) — ЧИСТО ВИРТУАЛЬНЫЕ юниты: только данные (position / team / alive), в сцену не добавляется ни одного меша.
//
// Сейчас в режиме одна точка. Тикеты: за каждую точку во владении её сторона получает +pointScorePerSec очков в секунду.
// Конец матча: счёт стороны ≥ scoreMax или время вышло → console.log('[MODE] Victory: …') и ВСЁ замораживается
// (экран победы — следующий шаг).

import { CapturePoint } from './capturePoint.js';

export const GAME_MODE_CONFIG = {
  scoreMax: 300, // очков для победы (у каждой стороны)
  matchTime: 600, // с — длительность матча
  pointScorePerSec: 1, // очков в секунду за одну точку во владении

  // Места манекенов. Ally 1 / Enemy / Ally 2. «Снаружи» — ВНЕ квадрата зоны (|x| и |z| > 25), на открытой земле между
  // препятствиями; «в зоне» — внутри квадрата, в стороне от мачты в центре.
  dummies: [
    { id: 'ally1', team: 'ally', outside: [-36, 8], inZone: [-10, 8] },
    { id: 'enemy', team: 'enemy', outside: [36, -8], inZone: [10, -8] },
    { id: 'ally2', team: 'ally', outside: [8, 40], inZone: [-8, -10] },
  ],
};

/** Игрок как юнит режима: position следует за танком (tank.x / tank.z), всегда жив, команда союзников. */
class PlayerUnit {
  constructor(tank) {
    this.tank = tank;
    this.team = 'ally';
    this.alive = true;
    this.position = { x: tank.x, y: tank.y ?? 0, z: tank.z }; // координаты юнита — всегда валидные {x, y, z}
  }

  sync() {
    this.position.x = this.tank.x;
    this.position.y = this.tank.y ?? this.position.y; // y — высота рельефа под танком (её считает tank.js)
    this.position.z = this.tank.z;
  }
}

/**
 * Тестовый манекен: ЧИСТО ВИРТУАЛЬНЫЙ юнит для проверки режима — статичный, без физики и ИИ и БЕЗ какой-либо геометрии:
 * в сцену ничего не добавляется, на карте его не видно. Реестр юнитов и CapturePoint видят только position / team / alive.
 * Высота position.y всегда = world.getGroundHeight(x, z) (нужна, когда юнит снова получит модель).
 */
export class DummyTank {
  /**
   * @param {import('./world.js').World} world
   * @param {{team:'ally'|'enemy', x:number, z:number}} opts
   */
  constructor(world, { team, x, z }) {
    this.world = world;
    this.team = team;
    this.alive = true;
    this.position = { x, y: 0, z };
    this.setPosition(x, z);
  }

  /** Ставит манекен в (x, z) на рельеф: y = world.getGroundHeight(x, z). */
  setPosition(x, z) {
    this.position.x = x;
    this.position.z = z;
    this.position.y = this.world.getGroundHeight(x, z);
  }
}

export class GameMode {
  /**
   * @param {THREE.Scene} scene
   * @param {import('./world.js').World} world
   * @param {{x:number, z:number}} playerTank — танк игрока (читаются x, z)
   */
  constructor(scene, world, playerTank) {
    const c = GAME_MODE_CONFIG;
    this.scene = scene;
    this.world = world;
    this.config = c;

    this.capturePoint = new CapturePoint(scene, world);

    // реестр юнитов: игрок (ally) + манекены
    this.player = new PlayerUnit(playerTank);
    this.dummies = c.dummies.map((d) => ({
      id: d.id,
      unit: new DummyTank(world, { team: d.team, x: d.outside[0], z: d.outside[1] }),
    }));
    this.units = [this.player, ...this.dummies.map((d) => d.unit)];

    // состояние матча
    this.allyScore = 0;
    this.enemyScore = 0;
    this.timeLeft = c.matchTime;
    this.finished = false;
    this.winner = null; // 'ally' | 'enemy' | 'draw' после окончания

    // срез для HUD: один и тот же объект перезаписывается каждый вызов (без мусора каждый кадр)
    this._point = { label: 'A', value: 0, owner: 'neutral', contested: false, playerInZone: false };
    this._state = {
      timeLeft: c.matchTime, allyScore: 0, enemyScore: 0, allyMax: c.scoreMax, enemyMax: c.scoreMax,
      finished: false, winner: null, point: this._point, points: [this._point],
    };
  }

  /** Раз в кадр. После окончания матча счёт и таймер заморожены (флаг только доезжает до своего положения). */
  update(dt) {
    if (!(dt > 0)) return;
    this.player.sync();
    if (this.finished) {
      this.capturePoint.update(dt, this.units, true);
      return;
    }
    const c = this.config;
    this.capturePoint.update(dt, this.units);

    // тикеты: точка во владении приносит очки её стороне
    const owner = this.capturePoint.owner;
    if (owner === 'ally') this.allyScore = Math.min(c.scoreMax, this.allyScore + c.pointScorePerSec * dt);
    else if (owner === 'enemy') this.enemyScore = Math.min(c.scoreMax, this.enemyScore + c.pointScorePerSec * dt);
    this.timeLeft = Math.max(0, this.timeLeft - dt);

    if (this.allyScore >= c.scoreMax) this._finish('ally', 'очки');
    else if (this.enemyScore >= c.scoreMax) this._finish('enemy', 'очки');
    else if (this.timeLeft <= 0) {
      this._finish(this.allyScore > this.enemyScore ? 'ally' : this.enemyScore > this.allyScore ? 'enemy' : 'draw', 'время');
    }
  }

  _finish(winner, reason) {
    this.finished = true;
    this.winner = winner;
    console.log(
      `[MODE] Victory: ${winner}${winner === 'draw' ? ' (ничья)' : ''} — ${reason}; счёт союзники ${this.allyScore.toFixed(0)} : ` +
      `${this.enemyScore.toFixed(0)} враг, осталось ${this.timeLeft.toFixed(0)} с`
    );
  }

  /** Срез состояния для HUD: {timeLeft, allyScore, enemyScore, allyMax, enemyMax, point: {value, owner, contested, playerInZone}}. */
  getState() {
    this.player.sync(); // срез актуален сам по себе, даже если update() в этом кадре ещё не вызывали
    const cp = this.capturePoint;
    const p = this._point;
    p.value = cp.value;
    p.owner = cp.owner;
    p.contested = cp.contested;
    p.playerInZone = this.player.alive && cp.contains(this.player.position.x, this.player.position.z);
    const s = this._state;
    s.timeLeft = this.timeLeft;
    s.allyScore = this.allyScore;
    s.enemyScore = this.enemyScore;
    s.finished = this.finished;
    s.winner = this.winner;
    return s;
  }

  // ───────────── консольные хелперы (window.__mode) ─────────────

  _dummy(id) {
    return this.dummies.find((d) => d.id === id).unit;
  }

  _allOutside() {
    for (const d of this.config.dummies) this._dummy(d.id).setPosition(d.outside[0], d.outside[1]);
  }

  _intoZone(...ids) {
    for (const id of ids) {
      const d = this.config.dummies.find((q) => q.id === id);
      this._dummy(id).setPosition(d.inZone[0], d.inZone[1]);
    }
  }

  /**
   * Тестовый сценарий. Манекены ставятся на рельеф через getGroundHeight. Значение value НЕ сбрасывается
   * (кроме 'enemyOwned'): перед сценарием вызовите __mode.reset(), если нужен чистый старт.
   *   '1v0'        — один союзник-манекен в зоне, остальные снаружи
   *   '1v1'        — союзник и враг в зоне
   *   '2v1'        — два союзника против одного врага в зоне (если игрок тоже в зоне, он добавляется к союзникам)
   *   'enemyOwned' — value = −1 (точка у врага), манекены снаружи
   * @returns {boolean} false, если сценарий неизвестен
   */
  test(name) {
    this._allOutside();
    switch (name) {
      case '1v0':
        this._intoZone('ally1');
        break;
      case '1v1':
        this._intoZone('ally1', 'enemy');
        break;
      case '2v1':
        this._intoZone('ally1', 'ally2', 'enemy');
        break;
      case 'enemyOwned':
        this.capturePoint.setValue(-1);
        break;
      default:
        console.warn(`[MODE] неизвестный сценарий «${name}». Доступно: '1v0', '1v1', '2v1', 'enemyOwned'`);
        return false;
    }
    this.capturePoint.countUnits(this.units);
    console.log(`[MODE] test ${name}: в зоне союзников ${this.capturePoint.allyCount}, врагов ${this.capturePoint.enemyCount}; value = ${this.capturePoint.value.toFixed(2)}`);
    return true;
  }

  /** Полный сброс: value = 0 (флаг и цвет — сразу), счёт 0, время 600 с, матч снова идёт, манекены снаружи. */
  reset() {
    this.capturePoint.setValue(0, true);
    this.capturePoint.delta = 0;
    this.capturePoint.contested = false;
    this.allyScore = 0;
    this.enemyScore = 0;
    this.timeLeft = this.config.matchTime;
    this.finished = false;
    this.winner = null;
    this._allOutside();
    this.capturePoint.countUnits(this.units);
    console.log('[MODE] reset: value = 0, счёт 0 : 0, время 600 с, манекены снаружи');
  }

  /** Краткий срез для консоли: {value, owner, allyCount, enemyCount, contested, delta, …}. */
  status() {
    const cp = this.capturePoint;
    return {
      value: +cp.value.toFixed(3), owner: cp.owner, allyCount: cp.allyCount, enemyCount: cp.enemyCount,
      contested: cp.contested, perSecond: +cp.delta.toFixed(3), allyScore: +this.allyScore.toFixed(1),
      enemyScore: +this.enemyScore.toFixed(1), timeLeft: +this.timeLeft.toFixed(1), finished: this.finished,
    };
  }
}
