import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { DndContext, DragOverlay, KeyboardSensor, MouseSensor, TouchSensor, closestCenter, useSensor, useSensors, type DndContextProps, type DragEndEvent, type Modifier } from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import './dashboard-editor.css';

type Metric = { nome: string; ajuda: string };
type Preferences = {
  version: number;
  order: string[];
  visible: Record<string, boolean>;
};

declare global {
  interface Window {
    LoopMyDashboard: {
      rotulos: Record<string, Metric>;
      getConfig(): Preferences;
      conta(): string | null;
      salvarPainel(preferencias: Preferences, conta: string | null): boolean;
    };
  }
}

const iconPaths: Record<string, string[]> = {
  hrv: ['M2 12h4l2.7-6.5 3.7 13L15.6 9l2.1 4.5H22'],
  eficiencia: ['M20.7 14.1A8.8 8.8 0 0 1 9.9 3.3a9 9 0 1 0 10.8 10.8Z'],
  regularidade: ['M15.2 4.1a8.3 8.3 0 1 0 0 15.8 8.8 8.8 0 0 1 0-15.8Z', 'M20.9 6.4a6 6 0 0 0 0 11.2'],
  horas: ['M18.7 5.3a9.2 9.2 0 1 0 2.1 10.2', 'M12 6.7V12l3.5 2.2'],
  fcRepouso: ['M20.5 4.9a5.3 5.3 0 0 0-7.5 0L12 6l-1.1-1.1a5.3 5.3 0 0 0-7.5 7.5L12 21l8.5-8.6a5.3 5.3 0 0 0 0-7.5Z'],
  passos: ['M7 3.5c1.8-.7 3.3 1.5 3.5 3.7s-.2 4-2 4.5c-1.6.5-3-.8-3.5-2.7S4.6 4.4 7 3.5Z', 'm6.9 14.2 3.5-1c.7 1.8.6 3.3-.9 3.7s-2.1-.9-2.6-2.7Z', 'M17.4 7.9c2 .1 2.7 2.9 2.3 4.9s-1.3 3.7-3.2 3.6c-1.7-.1-2.4-1.8-2.2-3.7s.7-4.9 3.1-4.8Z', 'm14.6 18.3 3.6.4c-.1 1.9-.8 3.1-2.3 2.9s-1.5-1.7-1.3-3.3Z'],
  calorias: ['M13.6 2.2c1.4 4.5-3.4 6.1-2.3 10.3 1.7-.9 2.5-2.4 2.9-4.4 3.5 2.7 5.6 5.6 4.7 9.4a7.2 7.2 0 0 1-14-1c-.4-3.9 2.5-7.3 5.2-9-.3 1.6-.1 2.7.4 3.6.1-3.4 2.6-5.6 3.1-8.9Z'],
  sonoReparador: ['M19.2 6.6A9 9 0 1 0 21 14.4', 'M16.8 15.6a5.2 5.2 0 0 1-5.5-7.8 5.8 5.8 0 1 0 5.5 7.8Z'],
};

function MetricIcon({ id }: { id: string }) {
  return <svg className="mdp-metric-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {(iconPaths[id] || iconPaths.hrv).map(path => <path key={path} d={path} />)}
  </svg>;
}

function MetricCaption({ id, metric }: { id: string; metric: Metric }) {
  return <><MetricIcon id={id} /><span className="mdp-name">{id === 'hrv' ? 'Variabilidade da FC' : metric.nome}</span></>;
}

function Grip() {
  return <svg className="mdp-grip" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="3" aria-hidden="true">
    <path d="M9 5h.01M15 5h.01M9 12h.01M15 12h.01M9 19h.01M15 19h.01" />
  </svg>;
}

type VisibilityHandler = (id: string, selected: boolean, restoreFocus: boolean) => void;

function VisibilityChoice({ id, metric, selected, onVisibility }: { id: string; metric: Metric; selected: boolean; onVisibility: VisibilityHandler }) {
  return <label className={`mdp-choice${selected ? ' mdp-choice-compact' : ''}`} title={selected ? `Remover ${metric.nome} do painel` : metric.ajuda}>
    <input id={`mdp-visible-${id}`} className="sr-only" type="checkbox" data-mdash-visible={id} checked={selected} aria-label={`Mostrar ${metric.nome}`} aria-describedby={`mdp-help-${id}`} onChange={event => onVisibility(id, event.currentTarget.checked, event.currentTarget.matches(':focus-visible'))} />
    {!selected && <MetricCaption id={id} metric={metric} />}
    <span id={`mdp-help-${id}`} className="sr-only">{metric.ajuda}</span>
    <svg className="mdp-choice-mark" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path className="mdp-add" d="M12 4v16M4 12h16" />
      <path className="mdp-check" d="m4.5 12 5 5 10-11" />
    </svg>
  </label>;
}

function SelectedMetric({ id, metric, canReorder, onVisibility }: { id: string; metric: Metric; canReorder: boolean; onVisibility: VisibilityHandler }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id, disabled: !canReorder });
  return <li className="mdp-row" id={`mdp-option-${id}`} data-indicator={id} data-dragging={isDragging ? '' : undefined} ref={setNodeRef} style={{ transform: CSS.Translate.toString(transform), transition }}>
    {canReorder ? <button type="button" className="mdp-drag" ref={setActivatorNodeRef} {...attributes} {...listeners}
      aria-roledescription="indicador reordenável" aria-label={`Reordenar ${metric.nome}`} onContextMenu={event => event.preventDefault()}>
      <MetricCaption id={id} metric={metric} /><Grip />
    </button> : <div className="mdp-row-caption"><MetricCaption id={id} metric={metric} /></div>}
    <VisibilityChoice id={id} metric={metric} selected onVisibility={onVisibility} />
  </li>;
}

const verticalOnly: Modifier = ({ transform }) => ({ ...transform, x: 0 });

export default function App() {
  const store = window.LoopMyDashboard;
  const [draft, setDraft] = useState<Preferences | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const scope = useRef<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const choiceFocus = useRef<string | null>(null);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 275, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const open = draft !== null;
  const selected = draft?.order.filter(id => draft.visible[id]) ?? [];
  const available = draft?.order.filter(id => !draft.visible[id]) ?? [];
  const accessibility: DndContextProps['accessibility'] = {
    screenReaderInstructions: { draggable: 'Para reordenar, pressione Espaço ou Enter. Use as setas para cima e para baixo. Pressione Espaço ou Enter para soltar, ou Escape para cancelar.' },
    announcements: {
      onDragStart: ({ active }) => `${store.rotulos[active.id].nome} selecionado para mover.`,
      onDragOver: ({ over }) => over ? `Posição ${selected.indexOf(String(over.id)) + 1} de ${selected.length}.` : undefined,
      onDragEnd: ({ over }) => over ? 'Ordem atualizada.' : 'Ordem mantida.',
      onDragCancel: () => 'Reordenação cancelada.',
    },
  };

  function startEditing() {
    scope.current = store.conta();
    setDraft(store.getConfig());
    setError('');
  }

  function dismiss() { dialog.current?.close(); }

  useLayoutEffect(() => {
    const screen = dialog.current;
    if (!open || !screen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    screen.showModal();
    heading.current?.focus({ preventScroll: true });
    window.addEventListener('hashchange', dismiss);
    return () => {
      window.removeEventListener('hashchange', dismiss);
      if (screen.open) screen.close();
      document.body.style.overflow = previousOverflow;
      trigger.current?.focus({ preventScroll: true });
    };
  }, [open]);

  function changeVisibility(id: string, visible: boolean, restoreFocus: boolean) {
    if (activeId !== null) return;
    if (restoreFocus) choiceFocus.current = id;
    setDraft(current => current && {
      ...current,
      order: [...current.order.filter(key => key !== id), id],
      visible: { ...current.visible, [id]: visible },
    });
  }

  useLayoutEffect(() => {
    const id = choiceFocus.current;
    if (id !== null) {
      choiceFocus.current = null;
      document.getElementById(`mdp-visible-${id}`)?.focus();
    }
  }, [draft?.visible]);

  function finishDrag({ active, over }: DragEndEvent) {
    setActiveId(null);
    if (!over || active.id === over.id) return;
    setDraft(current => {
      if (!current) return current;
      const order = current.order.filter(id => current.visible[id]);
      const from = order.indexOf(String(active.id)), to = order.indexOf(String(over.id));
      if (from < 0 || to < 0) return current;
      return { ...current, order: [...arrayMove(order, from, to), ...current.order.filter(id => !current.visible[id])] };
    });
  }

  function save() {
    if (draft && store.salvarPainel(draft, scope.current)) dismiss();
    else setError('Não foi possível salvar as preferências neste dispositivo.');
  }

  return <>
    <button id="mdash-customize-trigger" type="button" className="mdash-customize" ref={trigger} onClick={startEditing} aria-haspopup="dialog" aria-expanded={open}>
      Personalizar
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4Z"/></svg>
    </button>
    {draft && createPortal(
      <dialog id="mdash-editor" className="mdp-editor" ref={dialog} aria-labelledby="mdash-editor-title" aria-describedby="mdash-editor-help" onClose={() => { setDraft(null); setActiveId(null); }} onCancel={event => { if (activeId !== null) event.preventDefault(); }}>
        <div className="mdp-shell">
          <header className="mdp-header">
            <h2 id="mdash-editor-title" ref={heading} tabIndex={-1}>Personalizar painel</h2>
            <button id="mdash-editor-cancel" type="button" className="mdp-close" onClick={dismiss} aria-label="Cancelar e fechar"
              onPointerEnter={event => event.currentTarget.toggleAttribute('data-mouse-hover', event.pointerType === 'mouse')}
              onPointerLeave={event => event.currentTarget.removeAttribute('data-mouse-hover')}
              onPointerDown={event => { if (event.pointerType !== 'mouse') event.currentTarget.removeAttribute('data-mouse-hover'); }}>
              <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="m5 5 14 14M19 5 5 19"/></svg>
            </button>
          </header>
          <p id="mdash-editor-help" className="sr-only">Toque no sinal de mais para adicionar um indicador ou no visto para remover. Segure e arraste os selecionados para mudar a ordem. Salve para aplicar suas escolhas.</p>
          <DndContext sensors={sensors} collisionDetection={closestCenter} modifiers={[verticalOnly]} accessibility={accessibility}
            onDragStart={({ active }) => setActiveId(String(active.id))} onDragEnd={finishDrag} onDragCancel={() => setActiveId(null)}>
            <div className="mdp-scroll" id="mdash-editor-list">
              {selected.length > 1 && <p className="mdp-hint">Segure e arraste para reordenar</p>}
              {selected.length ? <SortableContext items={selected} strategy={verticalListSortingStrategy}>
                <ul className="mdp-list" aria-label="Indicadores selecionados">
                  {selected.map(id => <SelectedMetric key={id} id={id} metric={store.rotulos[id]} canReorder={selected.length > 1} onVisibility={changeVisibility} />)}
                </ul>
              </SortableContext> : <p className="mdp-hint mdp-empty">Nenhum indicador selecionado.</p>}
              {available.length > 0 && <>
                <hr className="mdp-divider" />
                <ul className="mdp-list" aria-label="Indicadores disponíveis">
                  {available.map(id => <li className="mdp-row" id={`mdp-option-${id}`} key={id} data-indicator={id}>
                    <VisibilityChoice id={id} metric={store.rotulos[id]} selected={false} onVisibility={changeVisibility} />
                  </li>)}
                </ul>
              </>}
            </div>
            <DragOverlay dropAnimation={null}>
              {activeId !== null && <div className="mdp-row mdp-drag-preview" aria-hidden="true">
                <div className="mdp-row-caption"><MetricCaption id={activeId} metric={store.rotulos[activeId]} /><Grip /></div>
                <span className="mdp-choice mdp-choice-compact"><svg className="mdp-choice-mark" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d="m4.5 12 5 5 10-11" /></svg></span>
              </div>}
            </DragOverlay>
          </DndContext>
          <footer className="mdp-footer">
            {error && <p className="mdp-error" role="alert">{error}</p>}
            <button id="mdash-editor-save" type="button" className="mdp-save" onClick={save} disabled={activeId !== null}>Salvar</button>
          </footer>
        </div>
      </dialog>, document.body
    )}
  </>;
}

const host = document.getElementById('mdash-customizer-root');
if (host) createRoot(host).render(<App />);