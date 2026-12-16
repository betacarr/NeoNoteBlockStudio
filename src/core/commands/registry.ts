import { arrangementCommands } from './domains/arrangement';
import { noteCommands } from './domains/notes';
import { projectCommands } from './domains/project';
import { structureCommands } from './domains/structure';
import { requireEdit } from '../session/origin';
const commands = new Map(
  [...arrangementCommands, ...noteCommands, ...projectCommands, ...structureCommands].map((c) => [c.id, c]),
);
export const registry = {
  get(id: string) {
    const command = commands.get(id);
    requireEdit(command, 'NOT_FOUND', '未知编辑命令 ' + id);
    return command;
  },
  list() {
    return [...commands.values()].map(({ id, title, args }) => ({ id, title, args }));
  },
};
