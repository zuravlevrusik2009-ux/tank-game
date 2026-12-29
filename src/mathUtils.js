// mathUtils.js — маленькие математические помощники без зависимостей от Three.js.
// В Godot почти всё это есть «из коробки» (clamp, wrapf, move_toward, lerp_angle),
// поэтому перенос сводится к замене вызовов.

export const DEG = Math.PI / 180;

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** Приводит угол к диапазону [-PI, PI). */
export function wrapAngle(a) {
  a = (a + Math.PI) % (2 * Math.PI);
  if (a < 0) a += 2 * Math.PI;
  return a - Math.PI;
}

/** Двигает значение к цели не более чем на maxDelta (аналог move_toward в Godot). */
export function approach(current, target, maxDelta) {
  if (Math.abs(target - current) <= maxDelta) return target;
  return current + Math.sign(target - current) * maxDelta;
}

/** Экспоненциальное сглаживание, не зависящее от частоты кадров. */
export function damp(current, target, sharpness, dt) {
  return current + (target - current) * (1 - Math.exp(-sharpness * dt));
}

/** Детерминированный генератор псевдослучайных чисел (чтобы карта была всегда одинаковой). */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Slewer — плавное наведение угла на цель с ОГРАНИЧЕНИЕМ СКОРОСТИ и УСКОРЕНИЯ.
 * Используется для башни (yaw) и ствола (pitch).
 *  - maxRate: максимальная угловая скорость, рад/с
 *  - accel:   угловое ускорение/торможение, рад/с²
 *  - wrap:    true для углов-окружностей (yaw), false для ограниченных (pitch)
 *  - min/max: пределы значения (только если wrap = false)
 * Скорость подбирается по «профилю торможения», поэтому цель не перелетается.
 */
export class Slewer {
  constructor({ maxRate, accel, wrap = false, min = -Infinity, max = Infinity, value = 0 }) {
    this.maxRate = maxRate;
    this.accel = accel;
    this.wrap = wrap;
    this.min = min;
    this.max = max;
    this.value = value;
    this.rate = 0;
  }

  update(target, dt) {
    if (!this.wrap) target = clamp(target, this.min, this.max);
    const err = this.wrap ? wrapAngle(target - this.value) : target - this.value;
    const absErr = Math.abs(err);

    // Желаемая скорость: не быстрее максимума, не быстрее, чем можно успеть затормозить,
    // и не больше, чем нужно, чтобы дойти до цели за этот кадр.
    const stopRate = Math.sqrt(2 * this.accel * absErr);
    const desired = Math.sign(err) * Math.min(this.maxRate, stopRate, absErr / dt);

    this.rate = approach(this.rate, desired, this.accel * dt);

    const step = this.rate * dt;
    if (absErr > 0 && Math.sign(step) === Math.sign(err) && Math.abs(step) >= absErr) {
      this.value += err; // дошли до цели
      this.rate = 0;
    } else {
      this.value += step;
    }

    if (this.wrap) {
      this.value = wrapAngle(this.value);
    } else if (this.value <= this.min || this.value >= this.max) {
      this.value = clamp(this.value, this.min, this.max);
      this.rate = 0;
    }
  }
}
