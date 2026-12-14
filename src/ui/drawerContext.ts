import { createContext, useContext } from 'react';

/** Opens the app drawer (Profile, Attendance, Language, security, updates, About, Dev tools, Log out). */
export type DrawerApi = { open: () => void; close: () => void; isOpen: boolean };

export const DrawerContext = createContext<DrawerApi | null>(null);

/** null outside the signed-in tab area (no drawer there): callers hide their menu button. */
export function useDrawer(): DrawerApi | null {
  return useContext(DrawerContext);
}
