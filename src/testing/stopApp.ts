/**
 * End of a suite that ran `actions.start()`: signs out and stops the app's timers, so the Jest worker exits by itself.
 * Both clear the timer of the next tracking window (`scheduleWindowCheck` in core/app.ts, hours ahead); the sign-out
 * comes first, so a tracking decision still under way finds no session and does not set it again.
 */
import { actions, useApp } from '../core/app';

export async function stopApp(): Promise<void> {
  jest.restoreAllMocks();
  useApp.setState({ online: false });
  // what a late start() left running in the background (tracking, push) settles first, else it starts a timer again
  await new Promise((r) => setTimeout(r, 50));
  await actions.logout();
  actions.dispose();
}
