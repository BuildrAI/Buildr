import { useEffect, useId, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { SplitDivider } from './SplitDivider';
import './resizable-panels.css';

export type ResizablePanelsProps = {
  first: ReactNode;
  second: ReactNode;
  direction?: 'horizontal' | 'vertical';
  /** Size against the live flex container during external layout transitions. */
  fluid?: boolean;
  initialRatio?: number;
  initialSize?: number;
  ratio?: number;
  minFirst?: number;
  minSecond?: number;
  firstHidden?: boolean;
  secondHidden?: boolean;
  reverseHorizontal?: boolean;
  className?: string;
  separatorLabel?: string;
  storageKey?: string;
  onRatioChange?(ratio: number, commit: boolean): void;
  onAxisSizeChange?(size: number): void;
  onDragChange?(dragging: boolean): void;
};
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const validMinimum = (value: number) => Number.isFinite(value) ? Math.max(0, value) : 0;
function storedRatio(key?: string): number | null {
  if (!key) return null;
  try {
    const raw = localStorage.getItem(key);
    if (raw === null || !raw.trim()) return null;
    const value = Number(raw);
    return Number.isFinite(value) && value >= 0 && value <= 1 ? value : null;
  } catch { return null; }
}
function saveStoredRatio(key: string | undefined, value: number) {
  if (key) try { localStorage.setItem(key, String(value)); } catch { /* Preferences cannot block reading. */ }
}
function ratioBounds(available: number, minFirst: number, minSecond: number) {
  if (available <= 0) return { min: 0, max: 1 };
  const totalMinimum = minFirst + minSecond;
  // Shrink impossible minimums proportionally so that both regions remain accessible.
  const scale = totalMinimum > available ? available / totalMinimum : 1;
  return { min: minFirst * scale / available, max: 1 - minSecond * scale / available };
}

// Same bounds as ratioBounds, evaluated during layout instead of a render after
// ResizeObserver fires. Below the sum of both minimums they meet at the same share.
function fluidBasis(ratio: number, first: number, second: number) {
  const desired = `${ratio * 100}%`;
  if (!first && !second) return desired;
  const share = `${first / (first + second) * 100}%`;
  return `clamp(min(${first}px, ${share}), ${desired}, max(100% - ${second}px, ${share}))`;
}

/** One axis-aware layout for independently scrolling regions; hiding retains the first region's state. */
export function ResizablePanels({ first, second, fluid = false, direction = 'horizontal', initialRatio = 0.38, initialSize, ratio: controlledRatio, minFirst = 120, minSecond = 180, firstHidden = false, secondHidden = false, reverseHorizontal = false, className = '', separatorLabel = '调整区域大小', storageKey, onRatioChange, onAxisSizeChange, onDragChange }: ResizablePanelsProps) {
  const horizontal = direction === 'horizontal';
  const reversed = horizontal && reverseHorizontal;
  const isControlled = controlledRatio !== undefined;
  const anyHidden = firstHidden || secondHidden;
  const defaultRatio = Number.isFinite(initialRatio) ? clamp(initialRatio, 0, 1) : 0.38;
  const pixelDefault = initialSize !== undefined && Number.isFinite(initialSize) ? Math.max(0, initialSize) : null;
  const [initialPreference] = useState(() => storedRatio(storageKey));
  const [internalRatio, setInternalRatio] = useState(initialPreference ?? defaultRatio);
  const ratio = isControlled ? clamp(controlledRatio, 0, 1) : internalRatio;
  const latestRatio = useRef(ratio), preferenceKey = useRef(storageKey);
  const onRatioChangeRef = useRef(onRatioChange);
  onRatioChangeRef.current = onRatioChange;
  const onAxisSizeChangeRef = useRef(onAxisSizeChange);
  onAxisSizeChangeRef.current = onAxisSizeChange;
  const onDragChangeRef = useRef(onDragChange);
  onDragChangeRef.current = onDragChange;
  const [axisSize, setAxisSize] = useState(0);
  const [dragging, setDragging] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const initialSizeApplied = useRef(initialPreference !== null);
  const origin = useRef<{ position: number; firstSize: number; available: number; pointerId: number; element: HTMLButtonElement; storageKey?: string; moved: boolean } | null>(null);
  const id = useId();
  const available = Math.max(0, axisSize);
  const bounds = ratioBounds(available, validMinimum(minFirst), validMinimum(minSecond));
  const effectiveRatio = clamp(ratio, bounds.min, bounds.max);
  if (!origin.current) latestRatio.current = effectiveRatio;
  const firstSize = available * effectiveRatio;
  const basis = fluid && pixelDefault === null ? fluidBasis(ratio, validMinimum(minFirst), validMinimum(minSecond))
    : axisSize ? firstSize : pixelDefault ?? defaultRatio * 100 + '%';
  const saveRatio = (value: number) => {
    saveStoredRatio(storageKey, value);
  };
  const updateRatio = (value: number, save = false) => {
    latestRatio.current = value;
    if (!isControlled) setInternalRatio(value);
    if (save && !isControlled) saveRatio(value);
    onRatioChangeRef.current?.(value, save);
  };

  useEffect(() => {
    if (preferenceKey.current === storageKey) return;
    const draggingOrigin = origin.current;
    if (draggingOrigin) {
      origin.current = null;
      if (draggingOrigin.moved) {
        if (!isControlled) saveStoredRatio(draggingOrigin.storageKey, latestRatio.current);
        onRatioChangeRef.current?.(latestRatio.current, true);
      }
      if (draggingOrigin.element.hasPointerCapture(draggingOrigin.pointerId)) draggingOrigin.element.releasePointerCapture(draggingOrigin.pointerId);
      setDragging(false);
      onDragChangeRef.current?.(false);
    }
    preferenceKey.current = storageKey;
    const preference = storedRatio(storageKey);
    initialSizeApplied.current = preference !== null;
    if (!isControlled) updateRatio(preference ?? defaultRatio);
  }, [storageKey, defaultRatio, isControlled]);

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const measure = () => {
      const rectangle = element.getBoundingClientRect();
      const next = horizontal ? rectangle.width : rectangle.height;
      setAxisSize(next);
      onAxisSizeChangeRef.current?.(next);
    };
    measure();
    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(measure);
      observer.observe(element);
      return () => observer.disconnect();
    }
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [horizontal]);

  useEffect(() => {
    if (isControlled || initialSizeApplied.current || anyHidden || available <= 0) return;
    if (pixelDefault !== null) updateRatio(clamp(pixelDefault / available, 0, 1));
    initialSizeApplied.current = true;
  }, [isControlled, available, pixelDefault, anyHidden, storageKey]);

  useEffect(() => {
    if (!anyHidden || !origin.current) return;
    const start = origin.current;
    origin.current = null;
    if (start.moved) {
      if (!isControlled) saveStoredRatio(start.storageKey, latestRatio.current);
      onRatioChangeRef.current?.(latestRatio.current, true);
    }
    if (start.element.hasPointerCapture(start.pointerId)) start.element.releasePointerCapture(start.pointerId);
    setDragging(false);
    onDragChangeRef.current?.(false);
  }, [anyHidden, isControlled]);

  const stopDragging = (event: PointerEvent<HTMLButtonElement>) => {
    if (!origin.current || origin.current.pointerId !== event.pointerId) return;
    const start = origin.current;
    origin.current = null;
    if (start.moved) {
      if (!isControlled) saveStoredRatio(start.storageKey, latestRatio.current);
      onRatioChangeRef.current?.(latestRatio.current, true);
    }
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    setDragging(false);
    onDragChangeRef.current?.(false);
  };
  const reset = () => updateRatio(pixelDefault !== null && available > 0 ? clamp(pixelDefault / available, bounds.min, bounds.max) : clamp(defaultRatio, bounds.min, bounds.max), true);
  const decreaseKey = horizontal ? 'ArrowLeft' : 'ArrowUp', increaseKey = horizontal ? 'ArrowRight' : 'ArrowDown';
  const valueText = horizontal
    ? `左侧区域 ${Math.round((reversed ? 1 - effectiveRatio : effectiveRatio) * 100)}%，右侧区域 ${Math.round((reversed ? effectiveRatio : 1 - effectiveRatio) * 100)}%`
    : `上方区域 ${Math.round(effectiveRatio * 100)}%，下方区域 ${Math.round((1 - effectiveRatio) * 100)}%`;

  return <div ref={host} className={`resizable-panels direction-${direction}${dragging ? ' is-resizing' : ''}${firstHidden ? ' first-hidden' : ''}${secondHidden ? ' second-hidden' : ''}${reversed ? ' is-reversed' : ''}${className ? ' ' + className : ''}`}>
    <div id={id + '-first'} hidden={firstHidden} className="resizable-panels-pane resizable-panels-first" style={secondHidden ? undefined : { flexBasis: basis }}>{first}</div>
    <SplitDivider hidden={anyHidden} orientation={horizontal ? 'vertical' : 'horizontal'} className="resizable-panels-divider" aria-label={separatorLabel}
      aria-controls={id + '-first ' + id + '-second'} aria-valuemin={Math.round(bounds.min * 100)} aria-valuemax={Math.round(bounds.max * 100)}
      aria-valuenow={Math.round(effectiveRatio * 100)} aria-valuetext={valueText} title="拖动调整大小；方向键微调，双击恢复"
      onPointerDown={event => {
        if (event.button !== 0 || anyHidden || !available) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        origin.current = { position: horizontal ? event.clientX : event.clientY, firstSize, available, pointerId: event.pointerId, element: event.currentTarget, storageKey, moved: false };
        setDragging(true);
        onDragChangeRef.current?.(true);
      }}
      onPointerMove={event => {
        const start = origin.current;
        if (!start || start.pointerId !== event.pointerId || start.available <= 0) return;
        start.moved = true;
        const position = horizontal ? event.clientX : event.clientY;
        const limits = ratioBounds(start.available, validMinimum(minFirst), validMinimum(minSecond));
        updateRatio(clamp((start.firstSize + (position - start.position) * (reversed ? -1 : 1)) / start.available, limits.min, limits.max));
      }}
      onPointerUp={stopDragging} onPointerCancel={stopDragging} onLostPointerCapture={stopDragging}
      onKeyDown={event => {
        if (![decreaseKey, increaseKey, 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const step = available > 0 ? (event.shiftKey ? 32 : 16) / available : 0.05;
        const next = event.key === 'Home' ? bounds.min : event.key === 'End' ? bounds.max : effectiveRatio + (event.key === increaseKey ? step : -step) * (reversed ? -1 : 1);
        updateRatio(clamp(next, bounds.min, bounds.max), true);
      }}
      onDoubleClick={reset} />
    <div id={id + '-second'} hidden={secondHidden} className="resizable-panels-pane resizable-panels-second">{second}</div>
  </div>;
}
