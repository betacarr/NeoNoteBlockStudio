import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parse, type Root, type Rule } from 'postcss';
import { expect, it } from 'vitest';

const hexColors = /#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{4}|[\da-f]{3})(?![\w-])/gi;
const projectColors = new Set(['--track-color', '--voice']);

function prohibited(hex: string) {
  const digits = hex.slice(1);
  const rgb = digits.length <= 4 ? [...digits].map(digit => digit.repeat(2)).join('') : digits;
  const [red, green, blue] = [0, 2, 4].map(index => parseInt(rgb.slice(index, index + 2), 16));
  const high = Math.max(red, green, blue);
  const low = Math.min(red, green, blue);
  const chroma = high - low;
  if (!chroma) return false;

  // Compare the HSL ratios as integers so colors on an exact boundary stay on it.
  const hueSector = high === red ? green - blue
    : high === green ? 2 * chroma + blue - red
    : 4 * chroma + red - green;
  const hueNumerator = 60 * hueSector;
  const saturationRange = 255 - Math.abs(high + low - 255);
  return hueNumerator >= 90 * chroma && hueNumerator <= 185 * chroma &&
    100 * chroma > 12 * saturationRange;
}

function allowColors(allowed: Set<number>, value: string, offset: number) {
  for (const match of value.matchAll(hexColors)) allowed.add(offset + match.index);
}

function statusDot(selector: string) {
  return selector.match(/(?:^|[\s>+~])\.(status-dot|sample-dot)(?:\.[\w-]+|:[\w-]+)*$/)?.[1];
}

function dotDimension(rule: Rule, property: string) {
  for (let index = rule.nodes.length - 1; index >= 0; index--) {
    const node = rule.nodes[index];
    if (node.type === 'decl' && node.prop === property) return node.value;
  }
}

function tinyDot(selector: string, rule: Rule, baseDotRules: ReadonlyMap<string, Rule>) {
  const dot = statusDot(selector);
  if (!dot) return false;

  const baseRule = baseDotRules.get('.' + dot);
  const dimension = (property: string) => dotDimension(rule, property) ?? (baseRule && dotDimension(baseRule, property));
  const atMostSix = (value: string) => /^\d+(?:\.\d+)?px$/.test(value) && parseFloat(value) <= 6;
  return ['width', 'height'].every(property => {
    const size = dimension(property);
    const minimum = dimension('min-' + property);
    return size !== undefined && atMostSix(size) && (minimum === undefined || minimum === '0' || atMostSix(minimum));
  });
}

function dotRules(sheets: Root[]) {
  const rules = new Map<string, Rule>();
  for (const sheet of sheets) {
    sheet.walkRules(rule => {
      if (rule.selector === '.status-dot' || rule.selector === '.sample-dot') rules.set(rule.selector, rule);
    });
  }
  return rules;
}

function cssExceptions(source: string, css: Root, baseDotRules: ReadonlyMap<string, Rule>) {
  const allowed = new Set<number>();
  css.walkDecls(declaration => {
    const rule = declaration.parent;
    const selector = rule?.type === 'rule' ? rule.selector : '';
    const isData = projectColors.has(declaration.prop);
    const isSafeMeter = selector === '.mixer-meter' && declaration.prop === '--meter-safe';
    const isDotBackground = (declaration.prop === 'background' || declaration.prop === 'background-color') &&
      rule?.type === 'rule' && rule.selectors.every(selector => tinyDot(selector, rule, baseDotRules));
    if (isData || isSafeMeter || isDotBackground) {
      const { start, end } = declaration.source!;
      allowColors(allowed, source.slice(start!.offset, end!.offset), start!.offset!);
    }
  });
  return allowed;
}

function tsxExceptions(file: string, source: string) {
  const allowed = new Set<number>();
  const dataColors = /(['"])(--track-color|--voice)\1\s*:\s*(['"])(#[\da-f]+)\3/gi;
  for (const match of source.matchAll(dataColors)) {
    if (projectColors.has(match[2])) allowColors(allowed, match[4], match.index + match[0].lastIndexOf(match[4]));
  }
  if (file !== 'InstrumentBlock.tsx') return allowed;

  const palette = /^const palettes: Record<InstrumentBlockKey, Palette> = \{([\s\S]*?)^};/m.exec(source);
  if (palette) {
    for (const row of palette[0].matchAll(/^\s*\w+: \[(?:'#[\da-f]+',?\s*)+\],?$/gim)) {
      allowColors(allowed, row[0], palette.index + row.index);
    }
  }

  const markup = [
    /^function Material\([\s\S]*?^}/m.exec(source),
    /^export function InstrumentBlock\([\s\S]*?^  return <svg[\s\S]*?<\/svg>/m.exec(source),
  ];
  for (const region of markup) {
    if (!region) continue;
    for (const tag of region[0].matchAll(/<(?:path|rect|polygon)\b[^<>]*>/g)) {
      for (const attribute of tag[0].matchAll(/\s([\w:-]+)=(?:"[^"]*"|'[^']*'|\{[^{}]*\})/g)) {
        if (attribute[1] === 'fill' || attribute[1] === 'stroke') {
          allowColors(allowed, attribute[0], region.index + tag.index + attribute.index);
        }
      }
    }
  }
  return allowed;
}

function scan(file: string, source: string, css?: Root, baseDotRules?: ReadonlyMap<string, Rule>) {
  const sheet = css ?? (file.endsWith('.css') ? parse(source, { from: file }) : undefined);
  const allowed = sheet ? cssExceptions(source, sheet, baseDotRules ?? dotRules([sheet])) : tsxExceptions(file, source);
  const errors: string[] = [];
  for (const match of source.matchAll(hexColors)) {
    if (!allowed.has(match.index) && prohibited(match[0])) {
      const line = source.slice(0, match.index).split('\n').length;
      errors.push(`${file}:${line} ${match[0]}`);
    }
  }
  return errors;
}

it('rejects green chrome at inclusive hue and exclusive saturation boundaries', () => {
  const green = ['#80ff01', '#00b0c0', '#0b0f0b', '#0f0', '#0fa9', '#a6ddc2', '#33443a', '#c3d4cc66', '#00ffff', '#608a71'];
  const permitted = ['#81ff01', '#00afc0', '#0b0e0b', '#0c0f0c', '#808080', '#889090'];
  for (const color of green) {
    expect(scan('button.css', `.button { color: ${color}; }`), color).toEqual([`button.css:1 ${color}`]);
  }
  for (const color of permitted) {
    expect(scan('button.css', `.button { color: ${color}; }`), color).toEqual([]);
  }
});

it('confines project color and instrument art exceptions to their data', () => {
  expect(scan('icon.tsx', "const swatch = { '--track-color': '#159361', '--voice': '#0f0' }")).toEqual([]);
  expect(scan('clip.css', '.region { --voice: #0f0; }')).toEqual([]);
  expect(scan('clip.css', '.region { --not--voice: #0f0; }')).toHaveLength(1);
  expect(scan('InstrumentBlock.tsx', 'const unrelated = <path fill="#0f0" />;')).toHaveLength(1);
  expect(scan('InstrumentBlock.tsx', `function Material() {
    return <path fill="#0f0" color="#0f0" />;
}`)).toEqual(['InstrumentBlock.tsx:2 #0f0']);
});

it('confines the mixer exception to its safe-level token', () => {
  expect(scan('tokens.css', '.mixer-meter { width: 10px; --meter-safe: #0f0; }')).toEqual([]);
  expect(scan('tokens.css', '.button { --meter-safe: #0f0; }')).toHaveLength(1);
  expect(scan('tokens.css', '.mixer-meter,.button { --meter-safe: #0f0; }')).toHaveLength(1);
  expect(scan('Mixer.css', '.mixer-meter { border-color: #0f0; }')).toHaveLength(1);
});

it('allows green fills only on status dots sized at most 6px on both axes', () => {
  const dot = '.status-dot { width: 6px; height: 6px; }';
  expect(scan('status.css', dot + '.status-dot.ready { background: #0f0; }')).toEqual([]);
  expect(scan('status.css', '.sample-dot { width: 4px; height: 4px; background-color: #0f0; }')).toEqual([]);
  expect(scan('status.css', dot + '.status-dot.ready { height: 6.1px; background: #0f0; }')).toHaveLength(1);
  expect(scan('status.css', dot + '.status-dot.ready { min-width: 7px; background: #0f0; }')).toHaveLength(1);
  expect(scan('status.css', dot + '.status-dot .button { background: #0f0; }')).toHaveLength(1);
  expect(scan('status.css', dot + '.status-dot,.button { background: #0f0; }')).toHaveLength(1);
  expect(scan('status.css', dot + '.status-dot { box-shadow: 0 0 20px #0f0; }')).toHaveLength(1);
  expect(scan('status.css', '.button { width: 6px; height: 6px; background: #0f0; }')).toHaveLength(1);
});

it('keeps every UI stylesheet and TSX component free of green chrome', () => {
  const files: { file: string; source: string; css?: Root }[] = [];
  const visit = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (/\.(css|tsx)$/.test(entry.name)) {
        const file = relative('src/ui', path);
        const source = readFileSync(path, 'utf8');
        const css = file.endsWith('.css') ? parse(source, { from: file }) : undefined;
        files.push({ file, source, css });
      }
    }
  };
  visit('src/ui');
  const baseDotRules = dotRules(files.flatMap(({ css }) => css ?? []));
  expect(files.flatMap(({ file, source, css }) => scan(file, source, css, baseDotRules))).toEqual([]);
  expect(files.find(({ file }) => file === 'styles.css')?.source).not.toMatch(/--green\b/);
});
