/**
 * Phase 11 (CPU use with the screen off): what still goes to the server while the app is in the background and no
 * tracking upload is due — only work that waits on the phone, tried again after 1, 2, 4, 8 and then every 15 minutes.
 * With nothing waiting there is no timer at all. Android runs JavaScript timers behind the screen only while it hands
 * over a position, so there a due try goes with the next position (as the minute timer did before).
 */
export const SEND_AGAIN_MS: readonly number[] = [1, 2, 4, 8, 15].map((m) => m * 60_000);

export type BackgroundSendDeps = {
  /** Signed in, online and not stopped by a forced update: sending can work now. */
  ready: () => boolean;
  waiting: () => Promise<boolean>;
  /** Sends what waits, reads nothing. */
  send: () => Promise<unknown>;
};

export class BackgroundSend {
  private on = false;
  private step = 0;
  private busy = false;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly deps: BackgroundSendDeps) {}

  /** The app went to the background (or the network came back there): the intervals start again. */
  enter(): void {
    this.leave();
    this.on = true;
    void this.check();
  }

  leave(): void {
    this.on = false;
    this.step = 0;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** After any try to send: something still waits → one more try later. */
  async check(): Promise<void> {
    if (!this.free() || !(await this.waits()) || !this.free()) return;
    this.timer = setTimeout(() => void this.run(), SEND_AGAIN_MS[Math.min(this.step, SEND_AGAIN_MS.length - 1)]);
  }

  private free(): boolean {
    return this.on && !this.busy && !this.timer && this.deps.ready();
  }

  /** What cannot be read counts as waiting (never forgotten). */
  private waits(): Promise<boolean> {
    return this.deps.waiting().catch(() => true);
  }

  private async run(): Promise<void> {
    this.timer = null;
    if (!this.on) return;
    this.step += 1;
    this.busy = true;
    try {
      if (this.deps.ready() && (await this.waits())) await this.deps.send();
    } catch {
      // tried again after the next interval
    } finally {
      this.busy = false;
    }
    await this.check();
  }
}
