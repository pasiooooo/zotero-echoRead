// SPDX-License-Identifier: AGPL-3.0-only
type Handlers = { [K in keyof WindowEventMap]?: (event: WindowEventMap[K]) => void };

/** A split PDF frame must lose exactly the listeners it acquired, including capture flags. */
export class WindowBindings {
  private windows = new Set<Window>();
  private handlers: [string, EventListener, boolean][];
  constructor(capture: Handlers, bubble: Handlers = {}) {
    this.handlers = [capture, bubble].flatMap((group, index) =>
      Object.entries(group).map(([type, fn]): [string, EventListener, boolean] => [type, fn as EventListener, !index]));
  }
  has(win: Window): boolean { return this.windows.has(win); }
  sync(next: Set<Window>, removed?: (win: Window) => void): void {
    for (const win of this.windows) if (!next.has(win)) {
      for (const args of this.handlers) win.removeEventListener(...args);
      removed?.(win);
    }
    for (const win of next) if (!this.windows.has(win)) {
      for (const args of this.handlers) win.addEventListener(...args);
    }
    this.windows = next;
  }
  clear(): void { this.sync(new Set()); }
}
