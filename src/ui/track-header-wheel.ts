/** One notch = one adjacent move. Shift converts deltaY to deltaX on
 * Chromium/Windows. Keep the first row under the pointer through a burst:
 * after the first move its neighbour is now under the stationary cursor. */
export class TrackHeaderWheel {
  private burst?: { id: string; x: number; y: number; at: number; sum: number; last: number };
  reset() { this.burst = undefined; }
  next(id: string, event: Pick<WheelEvent, 'clientX'|'clientY'|'timeStamp'|'deltaX'|'deltaY'|'deltaMode'>) {
    const {clientX: x, clientY: y, timeStamp: at} = event;
    const delta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
    if (!Number.isFinite(delta) || !delta) return;
    if (!this.burst || at - this.burst.at > 380 || at < this.burst.at || Math.hypot(x - this.burst.x, y - this.burst.y) > 5) {
      this.burst = {id, x, y, at, sum: 0, last: -Infinity};
    }
    const b = this.burst;
    b.at = at;
    if (Math.sign(delta) !== Math.sign(b.sum)) b.sum = 0;
    b.sum += event.deltaMode ? Math.sign(delta) * 48 : delta;
    if (Math.abs(b.sum) < 48 || at - b.last < 65) return;
    b.last = at; b.sum = 0;
    return { id: b.id, direction: delta > 0 ? 1 as const : -1 as const };
  }
}
