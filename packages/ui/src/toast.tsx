import { AnimatePresence, motion } from "motion/react";
import { createContext, type ReactNode, useCallback, useContext, useRef, useState } from "react";

type ToastAction = { label: string; onClick: () => void };
type Toast = { id: number; text: string; tone: "success" | "error"; action?: ToastAction };
export type Notify = (text: string, options?: { tone?: Toast["tone"]; action?: ToastAction }) => void;

const ToastContext = createContext<Notify>(() => {});

/** Confirmations like "Link copied". One at a time, a dark chip at the bottom right, announced to screen readers. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<Toast | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const counter = useRef(0);

  const notify = useCallback<Notify>((text, options = {}) => {
    const tone = options.tone ?? "success";
    counter.current += 1;
    setToast({ id: counter.current, text, tone, action: options.action });
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(null), tone === "error" || options.action ? 6000 : 3200);
  }, []);

  return (
    <ToastContext.Provider value={notify}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed right-4 bottom-4 z-[60] sm:right-6 sm:bottom-6">
        <AnimatePresence>
          {toast && (
            <motion.div
              key={toast.id}
              initial={{ opacity: 0, y: 8, filter: "blur(4px)" }}
              animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
              exit={{ opacity: 0, y: 4 }}
              transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
              role={toast.tone === "error" ? "alert" : "status"}
              className="pointer-events-auto flex h-11 items-center gap-3 rounded-[14px] bg-toast pr-2 pl-4 text-[13.5px] leading-[18px] tracking-ui text-white shadow-chip"
            >
              <span className="max-w-[60vw] truncate">{toast.text}</span>
              {toast.action ? (
                <button
                  type="button"
                  onClick={() => {
                    toast.action?.onClick();
                    setToast(null);
                  }}
                  className="h-[30px] cursor-pointer rounded-[8px] bg-white/10 px-2.5 text-[13px] leading-4 font-semibold tracking-normal hover:bg-white/15"
                >
                  {toast.action.label}
                </button>
              ) : (
                <button
                  type="button"
                  aria-label="Dismiss"
                  onClick={() => setToast(null)}
                  className="grid size-[30px] cursor-pointer place-items-center rounded-[8px] text-white/60 hover:text-white"
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden>
                    <path d="M6 6l12 12M18 6 6 18" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                  </svg>
                </button>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </ToastContext.Provider>
  );
}

export const useToast = () => useContext(ToastContext);
