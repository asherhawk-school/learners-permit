/** Keyboard state with edge-triggered presses. */
export class Input {
  private down = new Set<string>();
  private pressed = new Set<string>();
  enabled = true;

  constructor(target: Window = window) {
    target.addEventListener('keydown', (e) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT' || (e.target as HTMLElement)?.tagName === 'SELECT') return;
      const k = e.code;
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'Tab'].includes(k)) e.preventDefault();
      if (!this.down.has(k)) this.pressed.add(k);
      this.down.add(k);
    });
    target.addEventListener('keyup', (e) => this.down.delete(e.code));
    target.addEventListener('blur', () => this.down.clear());
  }

  isDown(...codes: string[]) { return this.enabled && codes.some((c) => this.down.has(c)); }
  /** True once per physical press; consumed by the call. */
  hit(...codes: string[]) {
    if (!this.enabled) return false;
    for (const c of codes) if (this.pressed.has(c)) { this.pressed.delete(c); return true; }
    return false;
  }
  clearPresses() { this.pressed.clear(); }

  get throttle() { return this.isDown('KeyW', 'ArrowUp') ? 1 : 0; }
  get brake() { return this.isDown('KeyS', 'ArrowDown') ? 1 : 0; }
  get steer() { return (this.isDown('KeyD', 'ArrowRight') ? 1 : 0) - (this.isDown('KeyA', 'ArrowLeft') ? 1 : 0); }
}
