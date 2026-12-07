'use client';

import { useRef, type HTMLAttributes, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';

interface ModalBackdropProps extends HTMLAttributes<HTMLDivElement> {
  onClose: () => void;
}

/**
 * Overlay backdrop that closes only when a primary click both starts and ends
 * directly on the backdrop element, preventing accidental dismissal when
 * dragging a text selection outside the modal bounds.
 */
export function ModalBackdrop({
  onClose,
  onMouseDownCapture,
  onMouseUpCapture,
  onClick,
  className,
  children,
  ...rest
}: ModalBackdropProps) {
  const startedOnBackdropRef = useRef(false);
  const endedOnBackdropRef = useRef(false);

  const handleMouseDownCapture = (e: MouseEvent<HTMLDivElement>) => {
    startedOnBackdropRef.current = e.button === 0 && e.target === e.currentTarget;
    endedOnBackdropRef.current = false;
    onMouseDownCapture?.(e);
  };

  const handleMouseUpCapture = (e: MouseEvent<HTMLDivElement>) => {
    endedOnBackdropRef.current = e.button === 0 && e.target === e.currentTarget;
    onMouseUpCapture?.(e);
  };

  const handleClick = (e: MouseEvent<HTMLDivElement>) => {
    const shouldClose =
      startedOnBackdropRef.current &&
      endedOnBackdropRef.current &&
      e.target === e.currentTarget;
    startedOnBackdropRef.current = false;
    endedOnBackdropRef.current = false;
    onClick?.(e);
    if (!e.defaultPrevented && shouldClose) {
      onClose();
    }
  };

  const backdrop = (
    <div
      {...rest}
      className={`modal-panel ${className ?? ''}`.trim()}
      onMouseDownCapture={handleMouseDownCapture}
      onMouseUpCapture={handleMouseUpCapture}
      onClick={handleClick}
    >
      {children}
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(backdrop, document.body) : backdrop;
}
