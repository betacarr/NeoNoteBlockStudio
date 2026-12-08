import { useState } from 'react';
import { Modal } from './Modal';
import type { StudioMenu } from './MenuBar';
export function CommandPalette({
  menus,
  run,
  close,
}: {
  menus: StudioMenu[];
  run: (command: string) => void;
  close: () => void;
}) {
  const [search, setSearch] = useState('');
  const entries = menus
    .flatMap((m) =>
      (m.items ?? (m.command ? [{ label: m.label, command: m.command }] : [])).map((item) => ({ ...item, group: m.label })),
    )
    .filter(
      (i) => i.command !== 'command-palette' && (i.group + i.label + i.command).toLowerCase().includes(search.toLowerCase()),
    );
  return (
    <Modal title="命令面板" onClose={close}>
      <div className="modal-body command-palette">
        <input
          data-autofocus
          aria-label="搜索命令"
          placeholder="搜索菜单命令…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              e.stopPropagation();
              const first = entries.find((i) => !i.disabled);
              if (first) run(first.command);
            }
          }}
        />
        <div className="command-palette-results">
          {entries.map((i) => (
            <button key={i.group + i.command} disabled={i.disabled} onClick={() => run(i.command)}>
              <span>
                {i.group === i.label ? i.label : i.group + ' · ' + i.label}
              </span>
              <kbd>{i.shortcut}</kbd>
            </button>
          ))}
        </div>
      </div>
    </Modal>
  );
}
