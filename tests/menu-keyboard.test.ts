import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';
import { describe, expect, it, vi } from 'vitest';
import type { StudioMenu } from '../src/ui/MenuBar';

// Invoke the actual component's callbacks with lazy hooks and inert DOM objects.
// This is a component unit test, not physical keyboard or browser acceptance.
const source = readFileSync(new URL('../src/ui/MenuBar.tsx', import.meta.url), 'utf8');
const start = source.indexOf('export function MenuBar(');
if (start < 0) throw new Error('MenuBar component was not found');
const component = transformSync(source.slice(start).replace('export function MenuBar(', 'function MenuBar('), { loader: 'tsx', target: 'es2022', jsx: 'transform', jsxFactory: 'element' }).code;
type Tree = { type: unknown; props: Record<string, any> };
type Effect = { deps: unknown[]; cleanup?: () => void };

function menuFixture() {
  const menus: StudioMenu[] = [
    { label: '文件', items: [{ label: '新建', command: 'new' }, { label: '不可用', command: 'disabled', disabled: true }, { label: '打开', command: 'open' }] },
    { label: '设置', command: 'settings' },
    { label: '编辑', items: [{ label: '复制', command: 'copy' }, { label: '删除', command: 'delete' }] },
  ];
  const hooks: any[] = [], pending: (() => void)[] = [];
  let hook = 0, tree: Tree;
  const doc = { activeElement: null as object | null, addEventListener: vi.fn(), removeEventListener: vi.fn() };
  const button = () => { const node = { focus: vi.fn(() => { doc.activeElement = node; }) }; return node; };
  const triggers = menus.map(button), items = menus.map(menu => menu.items?.map(button) ?? []);
  const open = () => hooks[0]?.index ?? null;
  const root = {
    contains: (node: object | null) => node === root || triggers.includes(node as typeof triggers[number]) || items.some(group => group.includes(node as typeof triggers[number])),
    querySelectorAll: (selector: string) => {
      if (selector === '.menu-trigger') return triggers;
      const index = open();
      return index === null ? [] : items[index].filter((_item, i) => !menus[index].items![i].disabled);
    },
  };
  const useState = (initial: unknown) => { const index = hook++; if (!(index in hooks)) hooks[index] = typeof initial === 'function' ? initial() : initial; return [hooks[index], (next: unknown) => { hooks[index] = typeof next === 'function' ? next(hooks[index]) : next; }]; };
  const useRef = (initial: unknown) => { const index = hook++; hooks[index] ??= { current: initial }; return hooks[index]; };
  const useEffect = (callback: () => void | (() => void), deps: unknown[]) => {
    const index = hook++, previous: Effect | undefined = hooks[index];
    if (!previous || previous.deps.length !== deps.length || deps.some((value, i) => !Object.is(value, previous.deps[i]))) {
      const slot: Effect = { deps }; hooks[index] = slot;
      pending.push(() => { previous?.cleanup?.(); const cleanup = callback(); if (typeof cleanup === 'function') slot.cleanup = cleanup; });
    }
  };
  const element = (type: unknown, props: any, ...children: any[]): Tree => { if (props?.ref) props.ref.current = root; return { type, props: { ...props, children } }; };
  const dependencies = { useState, useRef, useEffect, useLayoutEffect: useEffect, element, document: doc };
  const Component = Function(...Object.keys(dependencies), `${component}\nreturn MenuBar;`)(...Object.values(dependencies));
  const onCommand = vi.fn();
  const render = () => { hook = 0; tree = Component({ menus, onCommand }); while (pending.length) pending.shift()!(); return tree; };
  const all = (node: Tree): Tree[] => [node, ...node.props.children.flat(Infinity).filter((child: any) => child && typeof child === 'object').flatMap(all)];
  const buttons = () => all(render()).filter(node => node.type === 'button');
  const openMenu = (index = 0) => { buttons().filter(node => node.props.className?.startsWith('menu-trigger'))[index].props.onClick(); render(); };
  const event = (key: string) => ({ key, target: doc.activeElement, nativeEvent: { isComposing: false }, currentTarget: root, preventDefault: vi.fn(), stopPropagation: vi.fn() });
  const key = (name: string) => { const e = event(name); render().props.onKeyDown(e); render(); return e; };
  const blur = (relatedTarget: object | null) => { render().props.onBlur({ currentTarget: root, relatedTarget }); render(); };
  render();
  const menu = () => all(render()).find(node => node.props.role === 'menu');
  return { render, openMenu, menu, key, blur, doc, triggers, items, onCommand, buttons, open };
}

describe('MenuBar keyboard ownership', () => {
  it.each(['Delete', 'Backspace', 'P', 'D', 'Z'])('isolates %s while a menu is open without suppressing browser defaults', name => {
    const state = menuFixture(); state.openMenu();
    const event = state.key(name);
    expect(event.stopPropagation).toHaveBeenCalledTimes(1); expect(event.preventDefault).not.toHaveBeenCalled();
    expect(state.open()).toBe(0); expect(state.onCommand).not.toHaveBeenCalled();
  });

  it('also isolates closed top-level triggers from editor Delete and tool shortcuts', () => {
    const state = menuFixture(); state.triggers[0].focus();
    for (const name of ['Delete', 'Backspace', 'P']) {
      const event = state.key(name);
      expect(event.stopPropagation).toHaveBeenCalledTimes(1); expect(event.preventDefault).not.toHaveBeenCalled();
    }
    expect(state.open()).toBeNull(); expect(state.onCommand).not.toHaveBeenCalled();
  });

  it('closes with Escape, prevents its default, and returns focus to the owning trigger', () => {
    const state = menuFixture(); state.openMenu(2);
    expect(state.doc.activeElement).toBe(state.items[2][0]);
    const event = state.key('Escape');
    expect(event.stopPropagation).toHaveBeenCalledTimes(1); expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(state.open()).toBeNull(); expect(state.doc.activeElement).toBe(state.triggers[2]);
  });

  it('retains up/down navigation across enabled items and left/right menu navigation', () => {
    const state = menuFixture(); state.openMenu();
    expect(state.menu()?.props['data-menu-enter']).toBe(true);
    expect(state.doc.activeElement).toBe(state.items[0][0]);
    expect(state.key('ArrowDown').preventDefault).toHaveBeenCalledTimes(1);
    expect(state.doc.activeElement).toBe(state.items[0][2]);
    state.key('ArrowUp'); expect(state.doc.activeElement).toBe(state.items[0][0]);
    state.key('ArrowRight'); expect(state.open()).toBe(2);
    expect(state.menu()?.props['data-menu-enter']).toBeUndefined();
    expect(state.doc.activeElement).toBe(state.items[2][0]);
    state.key('ArrowLeft'); expect(state.open()).toBe(0);
    state.key('Escape');
    state.key('ArrowUp');
    expect(state.doc.activeElement).toBe(state.items[0][2]);
    expect(state.menu()?.props['data-menu-enter']).toBe(true);
  });

  it.each(['Enter', ' '])('retains native %j activation for triggers and menu items', name => {
    const state = menuFixture();
    expect(state.key(name).preventDefault).not.toHaveBeenCalled();
    // Native button activation supplies the click; the menu must not double-dispatch it.
    state.openMenu(); const event = state.key(name);
    expect(event.stopPropagation).toHaveBeenCalledTimes(1); expect(event.preventDefault).not.toHaveBeenCalled();
    expect(state.onCommand).not.toHaveBeenCalled();
    state.buttons().find(node => node.props.children.flat(Infinity).some((child: any) => child?.props?.children.includes('新建')))?.props.onClick();
    expect(state.onCommand).toHaveBeenCalledExactlyOnceWith('new'); expect(state.open()).toBeNull();
    expect(state.doc.activeElement).toBe(state.triggers[0]);
  });

  it('hands a pointer-picked command back to the active editor before opening a dialog', () => {
    const s=menuFixture();
    const owner={isConnected:true,focus:vi.fn(),closest:()=>null};
    const before={closest:(selector:string)=>selector.includes('data-editor-area') ? owner : null};
    s.render().props.onPointerDownCapture({button:0,currentTarget:{ownerDocument:{activeElement:before}}});
    s.openMenu(2);
    const item=s.buttons().find(n=>n.props.children.flat(Infinity).some((c:any)=>c?.props?.children.includes('复制')))!;
    item.props.onClick({detail:1});
    expect(s.open()).toBeNull();
    expect(owner.focus).toHaveBeenCalledExactlyOnceWith({preventScroll:true});
    expect(owner.focus.mock.invocationCallOrder[0]).toBeLessThan(s.onCommand.mock.invocationCallOrder[0]);
    expect(s.onCommand).toHaveBeenCalledExactlyOnceWith('copy');
  });
  it.each(['track-header','folder-row','input','removed','hidden','keyboard'])('does not steal ownership from %s', mode => {
    const s=menuFixture();
    const owner={isConnected:mode!=='removed',focus:vi.fn(),closest:()=>mode==='hidden'?{}:null};
    const before={closest:(selector:string)=>selector.includes('data-editor-area') ? owner : selector.includes(mode)?{}:null};
    s.render().props.onPointerDownCapture({button:0,currentTarget:{ownerDocument:{activeElement:before}}});
    s.openMenu(2);
    const item=s.buttons().find(n=>n.props.children.flat(Infinity).some((c:any)=>c?.props?.children.includes('复制')))!;
    item.props.onClick({detail:mode==='keyboard'?0:1});
    expect(owner.focus).not.toHaveBeenCalled();
    expect(s.doc.activeElement).toBe(s.triggers[2]);
    expect(s.onCommand).toHaveBeenCalledExactlyOnceWith('copy');
  });
  it('allows Tab to leave and closes on external blur without stealing focus back', () => {
    const state = menuFixture(); state.openMenu();
    const event = state.key('Tab');
    expect(event.stopPropagation).toHaveBeenCalledTimes(1); expect(event.preventDefault).not.toHaveBeenCalled();
    const outside = {}; state.doc.activeElement = outside; state.blur(outside);
    expect(state.open()).toBeNull(); expect(state.doc.activeElement).toBe(outside);
  });

  it('keeps the menu open while focus moves between its descendants, including by Tab', () => {
    const state = menuFixture(); state.openMenu();
    expect(state.key('Tab').preventDefault).not.toHaveBeenCalled();
    state.blur(state.items[0][2]); expect(state.open()).toBe(0);
    state.blur(state.triggers[2]); expect(state.open()).toBe(0);
  });

  it('closes when focus leaves the document and relatedTarget is null', () => {
    const state = menuFixture(); state.openMenu(); state.blur(null);
    expect(state.open()).toBeNull();
  });
});
