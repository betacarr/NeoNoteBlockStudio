import assert from 'node:assert/strict';
import {desktop, makeProject, mod, note, verifyExports} from './core-edit-harness.mjs';

// Two same-track, same-name clips; two distinct tracks share the same colour.
// The long suffix is intentional: a normal short label hides the overlap.
const p=makeProject(), q=p.ppq;
p.patterns.forEach(pt=>{pt.name='主钢琴・补齐扫弦及低声部「第三次副歌」・和声组右手人声模拟';});
p.patterns[1].notes=[note('triad-lo',0,60),note('triad-hi',0,67)];
p.patterns.push({...p.patterns[1],id:'other',notes:[note('other-hit',0,68)]});
p.regions.push({...p.regions[1],id:'join',start:8*q,patternId:'other'});
p.regions[6].loop=true;
p.tracks[7].locked=true;
p.regions[7].patternId='p8';
const strip=({modifiedAt,...rest})=>rest;
await desktop(p,async({page,key,menu,settle,snapshot,reopen,windowSize,exportFile})=>{
  const base=await snapshot();
  const roll=()=>page.locator('.piano-viewport canvas');
  const target=()=>page.getByRole('combobox',{name:'钢琴卷帘写入片段',exact:true});
  const rev=()=>page.locator('.studio').getAttribute('data-revision');
  const initial=await rev();
  await page.locator('[data-testid=region][data-region-id=r1]').click({position:{x:14,y:16}});
  await key(mod+'+a');await key(mod+'+Enter');
  await target().waitFor();await roll().focus();
  const sequence=await target().locator('option').evaluateAll(es=>es.map(e=>e.value));
  assert.equal(sequence.length,24);assert.equal(sequence.at(-1),'join');
  const expected={r1:'1.1.00',join:'3.1.00',r4:'1.1.00',r6:'1.1.00',r8:'1.1.00'};
  const change=async id=>{await target().selectOption(id);await settle();assert.equal(await target().inputValue(),id);};
  for (const [w,h,z=1] of [[1050,720],[1366,768],[1600,940],[1050,720,1.25],[1050,720,1.5]]) {
    const size=await windowSize(w,h,z);
    const widths=[];
    for (const [id,position] of Object.entries(expected)) {
      await change(id);
      const actual=await target().evaluate(s=>{
        const label=s.closest('label'),head=s.closest('.editor-heading'),summary=s.querySelector('.target-summary');
        const warning=label.querySelector('.target-warning'),tools=head.querySelector('.roll-tools');
        const box=e=>e.getBoundingClientRect(), c=getComputedStyle(summary);
        const controls=[s,...tools.querySelectorAll('button:not([disabled]),input')];
        const missed=controls.filter(e=>{
          const b=box(e),hit=document.elementFromPoint(b.x+b.width/2,b.y+b.height/2);
          return !hit||!e.contains(hit);
        }).map(e=>e.getAttribute('aria-label'));
        return {width:summary.clientWidth,clipped:summary.scrollWidth>summary.clientWidth,
          overflow:c.overflow,ellipsis:c.textOverflow,summary:summary.textContent,
          option:s.selectedOptions[0].textContent,title:s.title,warning:warning?.textContent,
          warnFits:!warning||warning.scrollWidth<=warning.clientWidth+1,
          edge:box(summary).right<=box(s).right&&box(s).right<=box(head).right,
          frame:head.scrollWidth<=head.clientWidth+1,missed};
      });
      const ordinal='#'+(sequence.indexOf(id)+1);
      assert.ok(actual.summary.startsWith(ordinal+' · '+position+' · '),id+' '+actual.summary);
      assert.ok(actual.option.includes(ordinal)&&actual.title.includes(actual.option));
      assert.equal(actual.warning,id==='r6'?'关联副本同步':id==='r8'?'已锁定':undefined);
      assert.equal(actual.overflow,'hidden');assert.equal(actual.ellipsis,'ellipsis');
      assert.ok(actual.width>=40&&actual.edge&&actual.frame&&actual.warnFits,JSON.stringify({id,w,h,z,actual}));
      if(w===1050)assert.ok(actual.clipped);
      assert.deepEqual(actual.missed,[]);
      widths.push(actual.width);
    }
    console.log('PASS bounds',size,z,'minimum text width',Math.min(...widths));
  }
  assert.equal(await rev(),initial);
  await windowSize(1366,768);
  await change('r1');
  await target().click();await key('End');await key('Enter');
  assert.equal(await target().inputValue(),'join');
  await change('r1');
  await page.getByRole('menuitem',{name:'编辑',exact:true}).click();
  await page.getByRole('menuitem',{name:'按条件选择音符…',exact:true}).click();
  const d=page.getByRole('dialog',{name:'按条件选择音符'});
  await d.getByLabel('筛选范围').selectOption('primary');await settle();
  assert.match(await d.innerText(),/匹配 1 个音符/);
  await d.getByRole('button',{name:'应用选择'}).click();await settle();
  await roll().focus();await key(mod+'+c');
  for (const id of ['r8','r6','join']) {
    await change(id);await key(mod+'+v');assert.equal(await rev(),initial,id+' must not be overwritten');
  }
  await change('r4');await key(mod+'+v');
  const modified=await snapshot();
  const want=structuredClone(base.parsed);
  const addition=modified.parsed.patterns[4].notes.find(n=>n.id!=='n4');
  assert.ok(addition?.id&&!addition.id.startsWith('roll:'));
  want.patterns[4].notes.push({...want.patterns[1].notes[1],id:addition.id});
  assert.deepEqual(strip(modified.parsed),strip(want));
  await key(mod+'+z');assert.deepEqual(strip((await snapshot()).parsed),strip(base.parsed));
  await menu('redo');assert.deepEqual(strip((await snapshot()).parsed),strip(want));
  page=await reopen(modified.file);assert.deepEqual(strip((await snapshot()).parsed),strip(want));
  const events=want.regions.flatMap(r=>want.patterns.find(pt=>pt.id===r.patternId).notes.map(n=>({
    track:Number(r.trackId.slice(1)), tick:r.start+n.tick, midi:n.midi, duration:n.duration,
  })));
  await verifyExports(exportFile,events);
  console.log('PASS native keyboard picker, locked alias/loop/bounds, exact target, undo/redo, reopen');
});
