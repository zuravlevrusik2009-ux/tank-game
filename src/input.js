// input.js — клавиатура и мышь. Больше никто в проекте не слушает события браузера.
// Наружу отдаются только «намерения» игрока: газ, руль, огонь, переключение прицела, смещение мыши.
// В Godot это заменится на InputMap + Input.get_axis("back","forward") и InputEventMouseMotion.
//
// Используем event.code (физическая клавиша), поэтому WASD работает и в русской раскладке.
//
// Мышь:
//   • Первый клик по сцене захватывает мышь (Pointer Lock) — этот клик НЕ стреляет.
//   • Когда мышь захвачена: движение — поворот башни/камеры, ЛКМ — выстрел,
//     ПКМ (нажатие) — переключение снайперского прицела (обычный вид ⇄ прицел).
//   • Запасной режим (браузер не даёт захватить мышь, например в iframe):
//       ЛКМ — выстрел;
//       ПКМ: короткий клик без движения — переключение прицела; ПКМ зажата + движение — поворот башни/камеры.
//   • Стандартное контекстное меню браузера заблокировано на всём окне (contextmenu → preventDefault),
//     иначе оно появлялось бы поверх игры при каждом клике ПКМ.

const KEY_FORWARD = 'KeyW';
const KEY_BACK = 'KeyS';
const KEY_LEFT = 'KeyA';
const KEY_RIGHT = 'KeyD';

/** Сколько пикселей можно «протащить» мышь при зажатой ПКМ, чтобы это всё ещё считалось кликом (запасной режим). */
const CLICK_TRAVEL_PX = 6;

export class Input {
  /** @param {HTMLElement} element — элемент, по клику на который захватывается мышь */
  constructor(element) {
    this.element = element;
    this.keys = new Set();
    this.mouseDX = 0;
    this.mouseDY = 0;
    this.lmbDown = false; // левая кнопка зажата
    this.rmbDown = false; // правая кнопка зажата (учитывается только в запасном режиме, без захвата мыши)
    this.rmbTravel = 0; // сколько пикселей мышь прошла за время удержания ПКМ (отличаем клик от «перетаскивания»)
    this.sniperToggles = 0; // накопленные с прошлого кадра нажатия «переключить прицел»
    this.locked = false;
    this.lockUnavailable = false; // захват мыши не удался — работаем в запасном режиме
    /** вызывается при смене состояния захвата мыши */
    this.onLockChange = null;

    window.addEventListener('keydown', (e) => {
      this.keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });
    // Потеряли фокус — отпускаем все клавиши и кнопки, иначе танк «залипнет» (и будет стрелять).
    window.addEventListener('blur', () => {
      this.keys.clear();
      this.lmbDown = false;
      this.rmbDown = false;
    });

    element.addEventListener('click', () => {
      if (!this.locked && element.requestPointerLock) {
        const p = element.requestPointerLock();
        // В некоторых окружениях (iframe, повторный клик сразу после Esc) захват может быть отклонён.
        if (p && p.catch) p.catch(() => { this.lockUnavailable = true; });
      }
    });

    element.addEventListener('mousedown', (e) => {
      if (e.button === 0) this.lmbDown = true;
      if (e.button === 2) {
        if (this.locked) {
          this.sniperToggles++; // с захваченной мышью ПКМ переключает прицел сразу, без задержки
        } else {
          this.rmbDown = true; // без захвата: ждём отпускания, чтобы отличить клик от поворота
          this.rmbTravel = 0;
        }
      }
    });

    window.addEventListener('mouseup', (e) => {
      if (e.button === 0) this.lmbDown = false;
      if (e.button === 2) {
        // Короткий клик ПКМ в запасном режиме = переключение прицела. До первого клика по сцене (когда игра
        // «не в фокусе», lockUnavailable ещё false) ПКМ ничего не делает — так же, как и ЛКМ-выстрел.
        if (this.rmbDown && !this.locked && this.lockUnavailable && this.rmbTravel < CLICK_TRAVEL_PX) {
          this.sniperToggles++;
        }
        this.rmbDown = false;
      }
    });

    // Контекстное меню браузера не должно появляться ни на сцене, ни поверх HUD.
    const blockMenu = (e) => e.preventDefault();
    element.addEventListener('contextmenu', blockMenu);
    window.addEventListener('contextmenu', blockMenu);

    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === element;
      if (this.locked) this.lockUnavailable = false;
      else this.lmbDown = false;
      if (this.onLockChange) this.onLockChange(this.locked);
    });
    document.addEventListener('pointerlockerror', () => {
      this.lockUnavailable = true;
      if (this.onLockChange) this.onLockChange(false);
    });

    window.addEventListener('mousemove', (e) => {
      if (!this.locked && !this.rmbDown) return;
      // У Chrome бывают редкие «выбросы» movementX при захвате — отсекаем.
      const dx = Math.max(-250, Math.min(250, e.movementX || 0));
      const dy = Math.max(-250, Math.min(250, e.movementY || 0));
      if (this.rmbDown) this.rmbTravel += Math.abs(dx) + Math.abs(dy);
      this.mouseDX += dx;
      this.mouseDY += dy;
    });
  }

  /** Газ: +1 вперёд (W), -1 назад (S). */
  get throttle() {
    return (this.keys.has(KEY_FORWARD) ? 1 : 0) - (this.keys.has(KEY_BACK) ? 1 : 0);
  }

  /** Руль: +1 влево (A), -1 вправо (D). Положительный = против часовой стрелки сверху. */
  get steer() {
    return (this.keys.has(KEY_LEFT) ? 1 : 0) - (this.keys.has(KEY_RIGHT) ? 1 : 0);
  }

  /**
   * Огонь: ЛКМ зажата, и мышь «в игре» (захвачена либо работает запасной режим).
   * Пока зажата — танк выстрелит сам, как только закончится перезарядка.
   */
  get fireHeld() {
    return this.lmbDown && (this.locked || this.lockUnavailable);
  }

  /**
   * Нужно ли переключить снайперский прицел. Возвращает true один раз на каждое нажатие ПКМ
   * (если за кадр было два нажатия — они гасят друг друга и вернётся false).
   */
  consumeSniperToggle() {
    const odd = (this.sniperToggles & 1) === 1;
    this.sniperToggles = 0;
    return odd;
  }

  /** Возвращает накопленное с прошлого кадра смещение мыши (в пикселях) и обнуляет его. */
  consumeMouseDelta() {
    const out = { dx: this.mouseDX, dy: this.mouseDY };
    this.mouseDX = 0;
    this.mouseDY = 0;
    return out;
  }
}
