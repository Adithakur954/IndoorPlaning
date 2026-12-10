import { createContext, useContext } from "react";

export const WindowTitlebarContext = createContext(null);

export function useWindowTitlebar() {
  const context = useContext(WindowTitlebarContext);
  if (!context) throw new Error("Window title bar context is unavailable");
  return context;
}
