import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { _electron as electron } from 'playwright';

// Decode the generated SMF directly so the export assertion does not share
// the application's MIDI library. The exporter writes explicit statuses.
function decodeRhythmMidi(bytes) {
  assert.equal(bytes.toString('ascii', 0, 4), 'MThd');
  assert.equal(bytes.readUInt16BE(8), 1);
  const trackCount = bytes.readUInt16BE(10);
  const ppq = bytes.readUInt16BE(12);
  assert.ok(ppq > 0 && ppq <= 0x7fff);
  let cursor = 8 + bytes.readUInt32BE(4);
  const notes = [], tempos = [], meters = [];
  for (let track = 0; track < trackCount; track++) {
    assert.equal(bytes.toString('ascii', cursor, cursor + 4), 'MTrk');
    const end = cursor + 8 + bytes.readUInt32BE(cursor + 4);
    assert.ok(end <= bytes.length);
    cursor += 8;
    const read = () => {
      assert.ok(cursor < end, 'Truncated MIDI event');
      return bytes[cursor++];
    };
    const vlq = () => {
      let value = 0;
      for (let i = 0; i < 4; i++) {
        const byte = read();
        value = 128 * value + (byte & 127);
        if (byte < 128) return value;
      }
      assert.fail('MIDI variable-length integer exceeds four bytes');
    };
    let tick = 0;
    while (cursor < end) {
      tick += vlq();
      const status = read();
      if (status === 0xff) {
        const type = read();
        const length = vlq();
        assert.ok(cursor + length <= end);
        if (type === 0x51) {
          assert.equal(length, 3);
          tempos.push([tick, bytes.readUIntBE(cursor, 3)]);
        }
        if (type === 0x58) {
          assert.equal(length, 4);
          meters.push([tick, bytes[cursor], 2 ** bytes[cursor + 1]]);
        }
        cursor += length;
      } else {
        const kind = status >> 4;
        const pitch = read();
        assert.ok(pitch < 128);
        if (kind === 0xc) continue;
        assert.ok(kind === 0x8 || kind === 0x9, 'Unexpected MIDI channel status');
        const velocity = read();
        assert.ok(velocity < 128);
        notes.push([kind === 0x9 && velocity > 0 ? 'noteOn' : 'noteOff', pitch, tick]);
      }
    }
  }
  assert.equal(cursor, bytes.length);
  return { ppq, notes, tempos, meters };
}

const profile = await mkdtemp(path.join(os.tmpdir(), 'neonbs-mcp-rhythm-'));
const env = { ...process.env, NBSX_TEST_USER_DATA: profile };
delete env.ELECTRON_RUN_AS_NODE;
delete env.NBSX_DEV_URL;
const app = await electron.launch({ args: ['.', '--mute-audio', '--user-data-dir=' + profile], env });
const client = new Client({ name: 'neonbs-rhythm-smoke', version: '1' });
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [path.resolve('tools/neonbs-mcp/dist/index.mjs'), '--profile', profile],
});
const call = async (name, args = {}) =>
  (await client.callTool({ name: 'neonbs_' + name, arguments: args })).structuredContent;
const ok = async (name, args) => {
  const reply = await call(name, args);
  assert.ok(reply?.ok, name + ' ' + JSON.stringify(reply));
  return reply;
};

try {
  const page = await app.firstWindow();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.getByRole('button', { name: '新建工程', exact: true }).click();
  await page.locator('.studio').waitFor();
  await app.evaluate(({ app }) => app.getPath('userData')).then((actual) => assert.equal(actual, profile));
  await client.connect(transport);
  assert.equal((await call('query_summary')).code, 'AGENT_DISABLED');
  await page.evaluate(() => window.desktop.agent.enable(true));
  const summary = async () => (await ok('query_summary')).data;
  const initial = await summary();
  const q = initial.ppq;
  let { sessionId, revision } = initial;
  const ctx = () => ({ sessionId, baseRevision: revision });
  const mutate = async (tool, args) => {
    const reply = await ok(tool, { ...ctx(), ...args });
    assert.equal(reply.revision, revision + 1);
    revision = reply.revision;
    return reply;
  };
  const create = async (tool, args) => (await mutate(tool, args)).results[0].created[0];
  const trackId = await create('track_create', { name: 'Rhythm acceptance' });
  await mutate('transact', {
    commands: [
      { cmd: 'meter.add', args: { at: 0, numerator: 4, denominator: 4 } },
      { cmd: 'meter.add', args: { at: 4 * q, numerator: 3, denominator: 8 } },
      { cmd: 'tempo.set', args: { bpm: 120 } },
      { cmd: 'tempo.add', args: { at: 4 * q, bpm: 60 } },
    ],
  });
  const patternId = await create('pattern_create', { name: 'Rhythm source', length: 8 * q });
  const regionId = await create('region_create', {
    trackId, patternId, start: '3:2:0', offset: { beats: 1 }, length: 6 * q,
  });
  const region = (await summary()).regions.find(({ id }) => id === regionId);
  assert.equal(region.start.tick, 6 * q);
  assert.equal(region.offset.tick, q);

  const pattern = async () => (await ok('query_pattern', { patternId })).data.items;
  const placed = async () => (await ok('query_notes', {
    trackId, range: { start: '4:1:0', end: '6:1:0' },
  })).data.items;
  const history = async () => (await ok('history_list')).data;
  const assertNote = async (expected) => {
    const [source, occurrence] = await Promise.all([pattern(), placed()]);
    assert.equal(source.length, 1);
    assert.equal(occurrence.length, 1);
    const [n] = source;
    const [o] = occurrence;
    assert.deepEqual({ id: n.id, midi: n.midi, tick: n.tick, bbt: n.bbt, duration: n.duration.tick }, expected.source);
    assert.equal(o.id, n.id);
    assert.equal(o.regionId, regionId);
    assert.deepEqual(o.local, { tick: n.tick, bbt: n.bbt });
    assert.deepEqual(o.absolute, expected.absolute);
    assert.equal(o.duration.tick, n.duration.tick);
  };

  const add = { patternId, notes: [{ tick: '1:4:0', midi: 65, duration: { seconds: 1 } }] };
  const beforeAdd = await history();
  const dry = await ok('transact', { ...ctx(), dryRun: true, commands: [{ cmd: 'note.add', args: add }] });
  assert.equal(dry.revision, revision);
  assert.equal(dry.diffSummary.created, 1);
  assert.equal((await summary()).revision, revision);
  assert.deepEqual(await history(), beforeAdd);
  assert.deepEqual(await pattern(), []);
  assert.deepEqual(await placed(), []);

  const noteId = await create('note_add', add);
  // At source tick 3q, 0.5 s reaches 4q at 120 BPM. The remaining 0.5 s
  // adds 0.5q at 60 BPM. Placement adds 6q and subtracts the 1q offset.
  const added = {
    source: { id: noteId, midi: 65, tick: 3 * q, bbt: '1:4:0', duration: 1.5 * q },
    absolute: { tick: 8 * q, bbt: '4:3:0' },
  };
  await assertNote(added);
  const update = {
    patternId,
    updates: [{ noteId, patch: { tick: { seconds: 2.5 }, midi: 69, duration: { seconds: 0.5 } } }],
  };
  const beforeUpdate = await history();
  const rejected = await call('transact', {
    ...ctx(),
    commands: [
      { cmd: 'note.update', args: update },
      { cmd: 'note.update', args: { patternId, updates: [{ noteId: 'missing-note', patch: { midi: 72 } }] } },
    ],
  });
  assert.equal(rejected.code, 'NOT_FOUND');
  assert.equal((await summary()).revision, revision);
  assert.deepEqual(await history(), beforeUpdate);
  await assertNote(added);

  await mutate('note_update', update);
  // 2.5 s is 4.5q in the source. 3/8 bars start at 4q, 5.5q, 7q and 8.5q.
  const updated = {
    source: { id: noteId, midi: 69, tick: 4.5 * q, bbt: '2:2:0', duration: 0.5 * q },
    absolute: { tick: 9.5 * q, bbt: '5:3:0' },
  };
  await assertNote(updated);
  await mutate('history_undo', {});
  await assertNote(added);
  await mutate('history_redo', {});
  await assertNote(updated);

  await delay(1000);
  const tripletTrackId = await create('track_create', { name: 'Triplets' });
  const tripletPatternId = await create('pattern_create', { name: 'Triplet source', length: { beats: 3 } });
  const tripletRegionId = await create('region_create', {
    trackId: tripletTrackId, patternId: tripletPatternId, start: { beats: 12 }, length: { beats: 3 },
  });
  const rawTickRejections = [0.5, { tick: 0.5 }, '1:1:0.5'];
  const beforeTriplets = await history();
  for (const tick of rawTickRejections) {
    const result = await call('transact', {
      ...ctx(), commands: [{ cmd: 'note.add', args: { patternId: tripletPatternId, notes: [{ tick, midi: 72 }] } }],
    });
    assert.equal(result?.code, 'VALIDATION_FAILED');
  }
  assert.equal((await summary()).revision, revision);
  assert.deepEqual(await history(), beforeTriplets);
  const tripletNotes = Array.from({ length: 6 }, (_, index) => ({
    tick: { beats: index / 3 }, midi: 72 + index, duration: { beats: 1 / 3 },
  }));
  await mutate('note_add', { patternId: tripletPatternId, notes: tripletNotes });
  const expectedTriplets = tripletNotes.map(({ midi }, index) => [midi, index * q / 3, q / 3]);
  const assertTriplets = async () => {
    const source = (await ok('query_pattern', { patternId: tripletPatternId })).data.items;
    const placed = (await ok('query_notes', {
      trackId: tripletTrackId, range: { start: 12 * q, end: 15 * q },
    })).data.items;
    assert.deepEqual(source.map((note) => [note.midi, note.tick, note.duration.tick]), expectedTriplets);
    assert.deepEqual(placed.map((note) => [note.midi, note.absolute.tick - 12 * q, note.duration.tick]), expectedTriplets);
    assert.ok(placed.every((note) => note.regionId === tripletRegionId));
  };
  await assertTriplets();

  await delay(1000);
  const { tools } = await client.listTools();
  const gameTickTool = tools.find(({ name }) => name === 'neonbs_query_gameTicks');
  assert.ok(gameTickTool, 'Game-tick query is advertised by MCP');
  assert.equal(gameTickTool.annotations?.readOnlyHint, true);
  assert.deepEqual(gameTickTool.inputSchema.required, ['targetTps']);

  const gameTrackId = await create('track_create', { name: 'Game-tick projection' });
  const gamePatternId = await create('pattern_create', { name: 'Game-tick source', length: 3 * q });
  const gameRegionId = await create('region_create', {
    trackId: gameTrackId, patternId: gamePatternId, start: 3 * q, offset: q, length: 2 * q,
  });
  const repeatedRegionId = await create('region_create', {
    trackId: tripletTrackId, patternId: gamePatternId, start: 3 * q, offset: q, length: 2 * q,
  });
  const gameNoteInputs = [
    { tick: 5 * q / 3, midi: 90 },
    { tick: 2 * q - 1, midi: 91 },
    { tick: 2 * q, midi: 92 },
    { tick: 2 * q + 1, midi: 93 },
    { tick: 7 * q / 3, midi: 94 },
    { tick: 7 * q / 3, midi: 95 },
  ].map((note) => ({ ...note, duration: 1 }));
  await mutate('note_add', { patternId: gamePatternId, notes: gameNoteInputs });

  const gameSource = async () => (await ok('query_pattern', { patternId: gamePatternId })).data.items;
  const beforeGameSummary = await summary();
  const beforeGameHistory = await history();
  const beforeGameSource = await gameSource();
  const gameRange = { start: 3 * q, end: 5 * q };
  const gameQuery = async (args) => {
    const reply = await ok('query_gameTicks', args);
    assert.equal(reply.revision, revision);
    return reply.data;
  };
  const projectRows = (items) => items.map(({
    id, regionId, trackId, patternId, midi, localTick, absoluteTick, gameTick,
    notesAtGameTick, distinctOnsetsAtGameTick,
  }) => ({ id, regionId, trackId, patternId, midi, localTick, absoluteTick, gameTick,
    notesAtGameTick, distinctOnsetsAtGameTick }));
  const expectedGameRows = (ticks) => gameNoteInputs.map(({ tick, midi }, index) => ({
    id: beforeGameSource.find((note) => note.midi === midi).id,
    regionId: gameRegionId,
    trackId: gameTrackId,
    patternId: gamePatternId,
    midi,
    localTick: tick,
    absoluteTick: tick + 2 * q,
    gameTick: ticks[index],
    notesAtGameTick: [1, 3, 3, 3, 2, 2][index],
    distinctOnsetsAtGameTick: [1, 3, 3, 3, 1, 1][index],
  }));

  // The tempo boundary at 4q sits at 2 s. One-third of a quarter note
  // before it is 11/6 s at 120 BPM, and one-third after it is 7/3 s at 60 BPM.
  const expected20 = expectedGameRows([37, 40, 40, 40, 47, 47]);
  const expected12_5 = expectedGameRows([23, 25, 25, 25, 29, 29]);
  const game20 = await gameQuery({ targetTps: 20, trackId: gameTrackId });
  assert.equal(game20.targetTps, 20);
  assert.equal(game20.sharedGameTicks, 2);
  assert.equal(game20.collisionGameTicks, 1);
  assert.deepEqual(projectRows(game20.items), expected20);

  const game12_5Args = { targetTps: 12.5, range: gameRange, trackId: gameTrackId, limit: 2 };
  for (const page of [0, 1, 2]) {
    const result = await gameQuery({ ...game12_5Args, page });
    assert.equal(result.targetTps, 12.5);
    assert.equal(result.page, page);
    assert.equal(result.total, 6);
    assert.equal(result.nextPage, page < 2 ? page + 1 : null);
    assert.equal(result.sharedGameTicks, 2);
    assert.equal(result.collisionGameTicks, 1);
    assert.deepEqual(projectRows(result.items), expected12_5.slice(2 * page, 2 * page + 2));
  }

  const collisions = await gameQuery({ targetTps: 20, trackId: gameTrackId, collisionsOnly: true });
  assert.equal(collisions.total, 3);
  assert.deepEqual(projectRows(collisions.items), expected20.slice(1, 4));
  const clipped = await gameQuery({ targetTps: 20, trackId: gameTrackId, range: { start: 4 * q, end: 4 * q + 1 } });
  assert.equal(clipped.sharedGameTicks, 0);
  assert.equal(clipped.collisionGameTicks, 0);
  assert.deepEqual(projectRows(clipped.items), [{ ...expected20[2], notesAtGameTick: 1, distinctOnsetsAtGameTick: 1 }]);

  const bothTracks = await gameQuery({ targetTps: 20, range: gameRange });
  assert.equal(bothTracks.total, 12);
  assert.deepEqual(
    projectRows(bothTracks.items.filter((note) => note.regionId === repeatedRegionId)),
    expected20.map((note) => ({ ...note, regionId: repeatedRegionId, trackId: tripletTrackId,
      notesAtGameTick: 2 * note.notesAtGameTick })),
  );
  const gameTickEdit = await call('transact', {
    ...ctx(),
    commands: [{ cmd: 'note.update', args: {
      patternId: gamePatternId, updates: [{ noteId: expected20[2].id, patch: { gameTick: 41 } }],
    } }],
  });
  assert.equal(gameTickEdit?.code, 'VALIDATION_FAILED');
  assert.deepEqual(await summary(), beforeGameSummary);
  assert.deepEqual(await history(), beforeGameHistory);
  assert.deepEqual(await gameSource(), beforeGameSource);

  await delay(1000);
  const saved = (await ok('project_saveAs', { ...ctx(), name: 'rhythm.nbsx' })).results[0].path;
  assert.equal(saved, path.join(profile, 'agent-out', 'rhythm.nbsx'));
  assert.ok((await readFile(saved)).length > 0);
  const output = (await ok('export_midi', { ...ctx(), name: 'rhythm.mid' })).results[0].path;
  assert.equal(output, path.join(profile, 'agent-out', 'rhythm.agent-out', 'rhythm.mid'));
  const parsed = decodeRhythmMidi(await readFile(output));
  assert.equal(parsed.ppq, q);
  assert.deepEqual(parsed.tempos, [[0, 500_000], [4 * q, 1_000_000]]);
  assert.deepEqual(parsed.meters, [[0, 4, 4], [4 * q, 3, 8]]);
  assert.deepEqual(parsed.notes.filter(([, pitch]) => [65, 69].includes(pitch)), [
    ['noteOn', 69, 9.5 * q], ['noteOff', 69, 10 * q],
  ]);
  assert.deepEqual(parsed.notes.filter(([, pitch]) => pitch >= 72 && pitch <= 77), expectedTriplets.flatMap(
    ([pitch, tick, duration]) => [['noteOn', pitch, 12 * q + tick], ['noteOff', pitch, 12 * q + tick + duration]],
  ));

  const openDocument = async (filename) => {
    const documentKey = await page.locator('.studio').getAttribute('data-document-key');
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] });
    }, filename);
    await page.getByRole('menuitem', { name: '文件', exact: true }).click();
    await page.getByRole('menuitem', { name: '打开 / 导入…' }).click();
    await page.waitForFunction((previous) => document.querySelector('.studio')?.dataset.documentKey !== previous, documentKey);
    const current = await summary();
    ({ sessionId, revision } = current);
    return current;
  };
  await openDocument(saved);
  assert.notEqual(sessionId, initial.sessionId);
  await assertNote(updated);
  await assertTriplets();

  // Let the bridge's one-second request window reset before the next scenario.
  await delay(1000);
  const boundaryTrackId = await create('track_create', { name: 'Section boundaries' });
  const boundaryPatternId = await create('pattern_create', { name: 'Boundary source', length: 400 });
  await create('region_create', {
    trackId: boundaryTrackId, patternId: boundaryPatternId, start: 1000, length: 200, offset: 1,
  });
  await mutate('note_add', {
    patternId: boundaryPatternId,
    notes: [
      { tick: 1, midi: 60, duration: 12 },
      { tick: 81, midi: 62, duration: 24 },
      { tick: 201, midi: 64, duration: 48 },
    ],
  });
  const boundaryOnsets = async (start, end) => {
    const { data } = await ok('query_notes', { trackId: boundaryTrackId, range: { start, end } });
    return data.items.map((note) => [note.absolute.tick, note.midi, note.duration.tick]);
  };
  assert.deepEqual(await boundaryOnsets(999, 1201), [[1000, 60, 12], [1080, 62, 24]]);
  const sectionId = await create('section_create', { name: 'Boundary section', start: 1000, length: 200 });
  await mutate('section_duplicate', { sectionId, start: 2500 });
  // Include the ticks next to both boundaries so the query cannot hide a stray note.
  const copiedSection = await boundaryOnsets(2499, 2701);
  assert.deepEqual(copiedSection, [[2500, 60, 12], [2580, 62, 24]]);

  await ok('project_save', ctx());
  const oddInput = path.join(profile, 'odd-input.mid');
  // Empty format-0 MIDI at PPQ 97, written directly without the app's writer.
  await writeFile(oddInput, Buffer.from([
    0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0, 97,
    0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, 4, 0, 0xff, 0x2f, 0,
  ]));
  const odd = await openDocument(oddInput);
  assert.equal(odd.ppq, 97);
  const oddPattern = odd.regions[0].patternId;
  await mutate('note_add', { patternId: oddPattern, notes: tripletNotes.slice(0, 3) });
  const oddNotes = (await ok('query_pattern', { patternId: oddPattern })).data.items;
  const oddBoundaries = [0, 32, 65, 97];
  assert.deepEqual(oddNotes.map(({ midi, tick, duration }) => [midi, tick, tick + duration.tick]), [
    [72, 0, 32], [73, 32, 65], [74, 65, 97],
  ]);
  await ok('project_saveAs', { ...ctx(), name: 'odd-rhythm.nbsx' });
  const oddOutput = (await ok('export_midi', { ...ctx(), name: 'odd-rhythm.mid' })).results[0].path;
  const oddExport = decodeRhythmMidi(await readFile(oddOutput));
  assert.equal(oddExport.ppq, 97);
  assert.deepEqual(oddExport.notes, oddBoundaries.slice(0, -1).flatMap(
    (tick, index) => [['noteOn', 72 + index, tick], ['noteOff', 72 + index, oddBoundaries[index + 1]]],
  ));
  assert.deepEqual(pageErrors, []);
  console.log(JSON.stringify({
    profile, ppq: q, added, updated, dryRun: true, rollback: true, undoRedo: true, reopened: true, midi: output,
    expectedTriplets, rawTickRejections, copiedSection, oddPpq: oddExport.ppq, oddBoundaries, oddMidi: oddOutput,
    gameTicks: { integerTps: expected20.map((note) => note.gameTick), fractionalTps: expected12_5.map((note) => note.gameTick),
      shared: game20.sharedGameTicks, collisions: game20.collisionGameTicks },
  }));
} finally {
  await client.close().catch(() => {});
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((window) => window.destroy())).catch(() => {});
  await app.close().catch(() => {});
}
