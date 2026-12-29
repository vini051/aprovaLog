import { useEffect, useRef, type ReactNode } from 'react';

interface ModalStackEntry {
  id: symbol;
  onClose: () => void;
}

/**
 * Module-level stack of currently mounted modals so pressing `Escape`
 * closes strictly the topmost modal when dialogs are stacked.
 */
const openModalStack: ModalStackEntry[] = [];

function handleGlobalKeyDown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return;
  const top = openModalStack[openModalStack.length - 1];
  if (!top) return;
  event.preventDefault();
  event.stopPropagation();
  top.onClose();
}

function registerModal(entry: ModalStackEntry): () => void {
  const wasEmpty = openModalStack.length === 0;
  openModalStack.push(entry);
  if (wasEmpty && typeof window !== 'undefined') {
    window.addEventListener('keydown', handleGlobalKeyDown);
  }

  return () => {
    const idx = openModalStack.findIndex((item) => item.id === entry.id);
    if (idx !== -1) {
      openModalStack.splice(idx, 1);
    }
    if (openModalStack.length === 0 && typeof window !== 'undefined') {
      window.removeEventListener('keydown', handleGlobalKeyDown);
    }
  };
}

export interface ModalBackdropProps {
  onClose: () => void;
  ariaLabelledBy?: string;
  ariaLabel?: string;
  className?: string;
  children: ReactNode;
}

/**
 * Reusable modal overlay that:
 * 1. Closes on backdrop click ONLY if pointerdown ALSO started directly on the backdrop
 *    (prevents accidental close when dragging text selection from inside an input to outside).
 * 2. Closes the topmost modal on `Escape` and cleans up its global listener on unmount.
 */
export function ModalBackdrop({
  onClose,
  ariaLabelledBy,
  ariaLabel,
  className = 'fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm',
  children,
}: ModalBackdropProps) {
  const onCloseRef = useRef(onClose);
  const pointerDownOnBackdropRef = useRef(false);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const id = Symbol('modal');
    return registerModal({
      id,
      onClose: () => onCloseRef.current(),
    });
  }, []);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={ariaLabelledBy}
      aria-label={ariaLabel}
      className={className}
      onPointerDown={(e) => {
        pointerDownOnBackdropRef.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        const startedOnBackdrop = pointerDownOnBackdropRef.current;
        pointerDownOnBackdropRef.current = false;
        if (startedOnBackdrop && e.target === e.currentTarget) {
          onCloseRef.current();
        }
      }}
    >
      {children}
    </div>
  );
}
