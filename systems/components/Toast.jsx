import { createContext, useCallback, useEffect, useContext, useRef, useState } from "react";

const ToastCtx = createContext(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }) {
  const [msg, setMsg] = useState("");
  const timer = useRef();

  useEffect(() => () => clearTimeout(timer.current), []);
  const toast = useCallback((m) => {
    setMsg(m);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setMsg(""), 2500);
  }, []);

  return (
    <ToastCtx.Provider value={toast}>
      {children}
      {msg && <div role="status" className="toast">{msg}</div>}
    </ToastCtx.Provider>
  );
}
