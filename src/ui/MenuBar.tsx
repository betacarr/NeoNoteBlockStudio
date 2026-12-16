import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import './OverlayMotion.css';

export interface MenuEntry { label: string; command: string; shortcut?: string; disabled?: boolean; checked?: boolean; separatorBefore?: boolean }
export interface StudioMenu { label: string; items?: MenuEntry[]; command?: string }
export function MenuBar({ menus, onCommand, label = '主菜单' }: { menus: StudioMenu[]; onCommand: (command: string) => void; label?: string }) {
  const [active, setActive] = useState<{ index: number; enter: boolean; last?: boolean } | null>(null);
  const root = useRef<HTMLElement>(null);
  const open = active?.index ?? null;
  // A keyboard-operated menu must return to its trigger. When a pointer
  // temporarily leaves an editor to choose a command, return to the stable
  // editor *panel* instead, not a region a command might replace or remove.
  // Remember the owner before pointerdown's default action focuses a button.
  const pointerOwner = useRef<HTMLElement|null>(null);
  const enabledItems = () => [...(root.current?.querySelectorAll<HTMLButtonElement>('.menu-items [role^="menuitem"]:enabled') ?? [])];
  const triggers = () => root.current?.querySelectorAll<HTMLButtonElement>('.menu-trigger');

  useLayoutEffect(() => {
    if (!active) return;
    const items = enabledItems();
    (items.at(active.last ? -1 : 0) ?? triggers()?.[active.index])?.focus({ preventScroll: true });
  }, [active]);

  const isOpen = open !== null;
  useEffect(() => {
    if (!isOpen) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setActive(null); };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [isOpen]);

  const close = (returnTo?: number) => {
    if (returnTo !== undefined) triggers()?.[returnTo]?.focus({ preventScroll: true });
    setActive(null);
  };

  function choose(index:number, command:string, pointer:boolean) {
    const owner=pointer && pointerOwner.current;
    pointerOwner.current=null;
    if (owner && owner.isConnected && !owner.closest('[hidden],[inert],[aria-hidden="true"]')) {
      close();
      owner.focus({preventScroll:true});
    } else close(index);
    onCommand(command);
  }

  return <nav className="studio-menu" aria-label={label} role="menubar" ref={root} onPointerDownCapture={event=>{
    if (open!==null || event.button!==0) return;
    const before=event.currentTarget.ownerDocument.activeElement;
    // Never change the owner of Delete or clipboard shortcuts from a text
    // field, folder, mixer or track header to an older clip selection.
    pointerOwner.current=before && !before.closest('input,textarea,select,[contenteditable],[data-folder-row],[data-testid="track-header"]')
      ? before.closest<HTMLElement>('[data-editor-area][data-active="true"]') : null;
  }} onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {pointerOwner.current=null;close();}
  }} onKeyDown={event => {
    pointerOwner.current=null;
    // Focused menu controls own keys even when only a closed trigger is focused.
    // Keep native activation and Tab; editor shortcuts must not receive the event.
    event.stopPropagation();
    if (event.nativeEvent.isComposing) return;
    const topLevel = [...(triggers() ?? [])];
    const trigger = topLevel.indexOf(event.target as HTMLButtonElement);
    if (event.key === 'Escape' && open !== null) close(open);
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const last = event.key === 'ArrowUp';
      if (open === null) {
        if (!menus[trigger]?.items) return;
        setActive({ index: trigger, enter: true, last });
      } else {
        const items = enabledItems();
        const current = items.indexOf(event.target as HTMLButtonElement);
        const next = current < 0 ? (last ? -1 : 0) : (current + (last ? -1 : 1) + items.length) % items.length;
        items.at(next)?.focus({ preventScroll: true });
      }
    } else if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      const direction = event.key === 'ArrowRight' ? 1 : -1;
      const current = open ?? trigger;
      for (let step = 1; step < menus.length; step++) {
        const next = (current + direction * step + menus.length) % menus.length;
        if (open === null) { topLevel[next]?.focus({ preventScroll: true }); break; }
        if (menus[next].items) { setActive({ index: next, enter: false }); break; }
      }
    } else return;
    event.preventDefault();
  }}>{menus.map((menu, index) => <div className="menu-group" key={menu.label}>
    <button type="button" className={`menu-trigger ${open === index ? 'expanded' : ''}`} role="menuitem" aria-haspopup={menu.items ? 'menu' : undefined} aria-expanded={menu.items ? open === index : undefined} onClick={() => {
      if (menu.items && open !== index) setActive({ index, enter: open === null });
      else { close(index); if (menu.command) onCommand(menu.command); }
    }}>{menu.label}</button>
    {open === index && menu.items && <div className="menu-items" data-menu-enter={active?.enter || undefined} role="menu" aria-label={menu.label}>{menu.items.map(item => <div key={item.command}>
      {item.separatorBefore && <div className="menu-separator" role="separator" />}
      <button type="button" role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'} aria-checked={item.checked}
        aria-label={item.command==='command-palette'||item.command==='search-track' ? item.label : undefined}
        aria-keyshortcuts={(item.command==='command-palette'||item.command==='search-track') && item.shortcut ? item.shortcut.replace(/^Cmd\+/,'Meta+').replace(/^Ctrl\+/,'Control+') : undefined}
        disabled={item.disabled} onClick={event => choose(index,item.command,(event?.detail ?? 0)>0)}><span className="menu-check">{item.checked ? '✓' : ''}</span><span>{item.label}</span>{item.shortcut && <kbd>{item.shortcut}</kbd>}</button>
    </div>)}</div>}
  </div>)}</nav>;
}
