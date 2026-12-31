import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { CodeOutlined, FolderOpenOutlined, HomeOutlined } from '@ant-design/icons';
import { AppNavigation } from './AppNavigation';
import { SplitDivider } from '../components/SplitDivider';
import { usePanePeek } from '../components/usePanePeek';
import { readOptionalPreference, writeOptionalPreference } from '../lib/optional-preferences';
import {
  CINDY_COMPACT_NAV_MAX_WIDTH,
  CINDY_SLIM_PINNED_NAV_MAX_WIDTH,
  CINDY_TRANSIENT_NAV_MAX_WIDTH,
  resolvePrimaryNavigationLayout,
  type PrimaryNavigationLayout,
} from './primary-navigation-layout';
import './primary-navigation.css';

type Area = 'workbench' | 'workspace' | 'code';
type Props = {
  area: Area;
  workspaceId: string;
  sidebarWidth: number;
  onSidebarResize(width: number): void;
  cindyEmbed?: boolean;
};
const labels: Record<Area, string> = { workbench: '工作台', workspace: '工作空间', code: '代码' };
const icons = { workbench: <HomeOutlined aria-hidden />, workspace: <FolderOpenOutlined aria-hidden />, code: <CodeOutlined aria-hidden /> };
const clampWidth = (value: number) => Math.min(256, Math.max(150, value));

function readPrimaryNavigationLayout(cindyEmbed: boolean): PrimaryNavigationLayout {
  if (!cindyEmbed || typeof window === 'undefined') return 'wide';
  if (typeof window.matchMedia !== 'function') return resolvePrimaryNavigationLayout(window.innerWidth, cindyEmbed);
  if (window.matchMedia(`(max-width: ${CINDY_COMPACT_NAV_MAX_WIDTH}px)`).matches) return 'compact';
  if (window.matchMedia(`(max-width: ${CINDY_TRANSIENT_NAV_MAX_WIDTH}px)`).matches) return 'transient-rail';
  if (window.matchMedia(`(max-width: ${CINDY_SLIM_PINNED_NAV_MAX_WIDTH}px)`).matches) return 'slim-pinned';
  return 'wide';
}

/** The existing page panes remain siblings; only secondary navigation is transient. */
export function AppPrimaryNavigation(props: Props) {
  const panelId = useId();
  const fixedPanelId = panelId + '-fixed';
  const [pinned, setPinned] = useState(() => readOptionalPreference('buildr.primary-navigation-pinned') === 'true');
  const [layout, setLayout] = useState<PrimaryNavigationLayout>(() => readPrimaryNavigationLayout(Boolean(props.cindyEmbed)));
  const [compactArea, setCompactArea] = useState(props.area);
  useEffect(() => setCompactArea(props.area), [props.area]);
  useEffect(() => {
    const cindyEmbed = Boolean(props.cindyEmbed);
    if (!cindyEmbed || typeof window.matchMedia !== 'function') {
      setLayout(readPrimaryNavigationLayout(cindyEmbed));
      return;
    }
    const queries = [
      window.matchMedia(`(max-width: ${CINDY_COMPACT_NAV_MAX_WIDTH}px)`),
      window.matchMedia(`(max-width: ${CINDY_TRANSIENT_NAV_MAX_WIDTH}px)`),
      window.matchMedia(`(max-width: ${CINDY_SLIM_PINNED_NAV_MAX_WIDTH}px)`),
    ];
    const update = () => setLayout(readPrimaryNavigationLayout(true));
    update();
    for (const media of queries) media.addEventListener('change', update);
    return () => {
      for (const media of queries) media.removeEventListener('change', update);
    };
  }, [props.cindyEmbed]);
  const compact = layout === 'compact';
  const transientRail = layout === 'transient-rail';
  const slimPinned = layout === 'slim-pinned';
  const effectivePinned = pinned && !compact && !transientRail;
  const [preview, setPreview] = useState<Area>(props.area);
  const [fixedArea, setFixedArea] = useState<Area>(() => {
    const saved = readOptionalPreference('buildr.primary-navigation-area');
    return saved === 'workbench' || saved === 'workspace' || saved === 'code' ? saved : props.area;
  });
  const [floatingOpen, setFloatingOpen] = useState(false);
  const [resizing, setResizing] = useState(false);
  const rail = useRef<HTMLElement>(null), panel = useRef<HTMLDivElement>(null);
  const fixedPanel = useRef<HTMLDivElement>(null);
  const focusAfterOpen = useRef(false), focusAfterPin = useRef(false);
  const drag = useRef<{ pointerId: number; x: number; width: number } | null>(null);
  const peek = usePanePeek({ enabled: !effectivePinned && !compact, paneRef: panel, railRef: rail, control: {open: floatingOpen, onChange: setFloatingOpen} });
  const shown = !effectivePinned && !compact && peek.open;
  const highlightedArea = shown ? preview : effectivePinned ? fixedArea : undefined;
  const width = clampWidth(props.sidebarWidth);
  useLayoutEffect(() => {
    if ((shown || effectivePinned) && focusAfterOpen.current) {
      focusAfterOpen.current = false;
      (effectivePinned ? fixedPanel : panel).current?.querySelector<HTMLAnchorElement>('.shell-nav-item')?.focus({preventScroll: true});
    }
    if (effectivePinned && focusAfterPin.current) {
      focusAfterPin.current = false;
      rail.current?.querySelector<HTMLButtonElement>(`[data-nav="${fixedArea}"]`)?.focus({preventScroll:true});
    }
  }, [shown, preview, effectivePinned, fixedArea]);
  const setFixed = (value: boolean, area = fixedArea) => {
    focusAfterOpen.current = false;
    if (value) {
      setFixedArea(area);
      writeOptionalPreference('buildr.primary-navigation-area', area);
      focusAfterPin.current = false;
    }
    setPinned(value);
    writeOptionalPreference('buildr.primary-navigation-pinned', String(value));
    peek.close();
    if (!value) rail.current?.querySelector<HTMLButtonElement>(`[data-nav="${area}"]`)?.focus({ preventScroll: true });
  };
  const stopResizing = () => { drag.current = null; setResizing(false); };
  const closePreview = () => {
    if (panel.current?.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
    peek.close();
  };
  const openExplicit = (area: Area, keyboard: boolean, trigger?: HTMLElement) => {
    if (transientRail) {
      if (peek.pinned && shown && preview === area) {
        closePreview();
        return;
      }
      focusAfterOpen.current = keyboard;
      setPreview(area);
      peek.pin(trigger);
      return;
    }
    if (pinned) {
      peek.close();
      if (area === fixedArea) {
        setFixed(false);
        return;
      }
      focusAfterOpen.current = keyboard;
      setFixedArea(area);
      writeOptionalPreference('buildr.primary-navigation-area', area);
      return;
    }
    setPreview(area);
    setFixed(true,area);
  };
  return <aside className={'primary-navigation' + (compact ? ' is-compact' : '') + (transientRail ? ' is-transient-rail' : '') + (slimPinned ? ' is-slim-pinned' : '') + (effectivePinned ? ' is-pinned' : '') + (resizing ? ' is-resizing' : '')} aria-label="工作导航" data-primary-navigation="rail" data-navigation-layout={layout} data-fixed-area={effectivePinned ? fixedArea : undefined} style={{ '--primary-secondary-width': `${width}px` } as CSSProperties}>
    <nav ref={rail} className="primary-navigation-rail" aria-label="一级导航">
      {(Object.keys(labels) as Area[]).map(item => <div key={item} onPointerEnter={event => {
        if (effectivePinned || compact || event.pointerType === 'touch') return;
        focusAfterOpen.current = false;
        setPreview(item);
        if (event.pointerType === 'mouse' && rail.current?.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
        peek.enter('rail', event.pointerType, event.currentTarget.querySelector('button') || undefined);
      }} onPointerLeave={event => peek.exit('rail', event.pointerType)}>
        <button type="button" className="shell-nav-item primary-navigation-trigger" data-nav={item} data-current={(compact ? compactArea : props.area) === item || undefined} data-fixed={effectivePinned && fixedArea === item || undefined} data-highlighted={highlightedArea === item || undefined} title={labels[item]} aria-label={labels[item] + '导航'} aria-expanded={effectivePinned && fixedArea === item || shown && preview === item} aria-controls={`${fixedPanelId} ${panelId}`}
          onPointerDown={event => { if (event.pointerType === 'mouse' && event.button === 0) event.preventDefault(); }}
          onClick={event => { if (compact) { setCompactArea(item); event.currentTarget.blur(); return; } openExplicit(item,event.detail===0,event.currentTarget);if(event.detail>0)event.currentTarget.blur();}}
          onKeyDown={event => { if (event.key === 'ArrowRight') { event.preventDefault(); openExplicit(item, true, event.currentTarget); } }}>
          {icons[item]}<span>{labels[item]}</span>
        </button>
      </div>)}
    </nav>
    {compact ? <nav className="primary-navigation-compact" aria-label={labels[compactArea] + '内容'}>
      <AppNavigation key={props.workspaceId + ':compact:' + compactArea} area={compactArea} />
    </nav> : null}
    <div id={fixedPanelId} ref={fixedPanel} className="primary-secondary-navigation is-fixed" data-navigation-mode="fixed" data-navigation-area={fixedArea} hidden={compact || !effectivePinned} aria-label={labels[fixedArea] + '固定二级导航'}>
      <header><strong>{labels[fixedArea]}</strong></header>
      {effectivePinned ? <AppNavigation key={props.workspaceId + ':' + fixedArea} area={fixedArea} /> : null}
    </div>
    <div id={panelId} ref={panel} className="primary-secondary-navigation is-floating" data-navigation-mode="preview" data-navigation-area={preview} hidden={compact || !shown} aria-label={labels[preview] + '二级导航'} onPointerEnter={event => peek.enter('pane', event.pointerType)} onPointerLeave={event => { if (event.pointerType === 'mouse' && panel.current?.contains(document.activeElement)) (document.activeElement as HTMLElement).blur(); peek.exit('pane', event.pointerType); }}>
      <header><strong>{labels[preview]}</strong></header>
      {shown ? <AppNavigation key={props.workspaceId + ':' + preview} area={preview} onNavigate={closePreview} /> : null}
    </div>
    {effectivePinned ? <SplitDivider className="sidebar-resize primary-navigation-resize" aria-label="拖拽调整菜单宽度" aria-controls={fixedPanelId} aria-valuemin={150} aria-valuemax={256} aria-valuenow={Math.round(width)} aria-valuetext={`${Math.round(width)} 像素`} title="拖拽调整菜单宽度（150–256px）；方向键微调，双击恢复"
      onPointerDown={event => {
        if (event.button !== 0 || drag.current) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { pointerId: event.pointerId, x: event.clientX, width };
        setResizing(true);
      }}
      onPointerMove={event => {
        const start = drag.current;
        if (start?.pointerId === event.pointerId) props.onSidebarResize(clampWidth(start.width + event.clientX - start.x));
      }}
      onPointerUp={event => { if (drag.current?.pointerId === event.pointerId) { stopResizing(); if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); } }}
      onPointerCancel={event => { if (drag.current?.pointerId === event.pointerId) stopResizing(); }} onLostPointerCapture={event => { if (drag.current?.pointerId === event.pointerId) stopResizing(); }}
      onKeyDown={event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        props.onSidebarResize(event.key === 'Home' ? 150 : event.key === 'End' ? 256 : clampWidth(width + (event.key === 'ArrowRight' ? 1 : -1) * (event.shiftKey ? 32 : 16)));
      }}
      onDoubleClick={() => props.onSidebarResize(256)}><span className="split-divider-header-marker" aria-hidden="true" /></SplitDivider> : null}
  </aside>;
}
