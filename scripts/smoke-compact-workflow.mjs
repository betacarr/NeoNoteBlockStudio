import assert from 'node:assert/strict';
import { desktop, makeProject, mod, note } from './core-edit-harness.mjs';
const p=makeProject(), q=p.ppq;
p.tempos=[{tick:0,bpm:120},{tick:2*q,bpm:150}];
p.instruments.push(...['basedrum','snare'].map((id,i)=>({
  ...p.instruments[0],id, name:i?'Snare':'Kick',englishName:i?'Snare':'Kick',
  nbsIndex:i+2,sound:'minecraft:block.note_block.'+id,gmProgram:i?115:117,
})));
const presets = [
  [36,'底鼓',[['basedrum',66,0,1]]],
  [38,'军鼓',[['snare',64,0,1],['snare',70,.125,.5]]],
  [42,'闭镲',[['snare',74,0,.75]]],
  [46,'开镲',[['snare',72,0,1]]],
];
p.drumPresets=[{id:'kit',name:'Custom',mappings:presets.map(([trigger,name,hits])=>({
  id:'row'+trigger,trigger,name,notes:hits.map(([instrumentId,midi,offsetBeats,velocity],i)=>({
    id:'hit'+trigger+'-'+i,instrumentId,midi,offsetBeats,velocity,durationBeats:.125,
  })),
}))}];
p.tracks.forEach((t,i)=>{t.midiChannel=i===0?9:0;});
Object.assign(p.tracks[0],{name:'鼓组 A',instrumentId:'basedrum',drumPresetId:'kit'});
p.patterns[0].length=p.regions[0].length=8*q;
p.patterns[0].notes=[note('syncopated',120,46,90)];
p.cycle={enabled:false,start:0,end:q*4};
for (let i=1;i<p.patterns.length;i++) {
  p.tracks[i].name='主旋律・右手分声部 '+i+'「第三次副歌」';
  p.patterns[i].name='主钢琴・补齐扫弦及低声部 '+i;
  p.patterns[i].notes=[0,4,7].map((k,j)=>note('single-'+i+'-'+j,0,55+k,120));
}
p.patterns.push({...p.patterns[1],id:'p24',notes:[note('join-note',0,63,120)]});
p.regions.push({...p.regions[1],id:'join',start:8*q,patternId:'p24'});
const strip=({modifiedAt,...rest})=>rest;
await desktop(p,async({page,key,settle,snapshot,windowSize,reopen})=>{
  const base=await snapshot();
  const modal=()=>page.getByRole('dialog');
  const named=name=>page.getByRole('menuitem',{name,exact:true});
  const pick=async(i,append=false)=>{await page.locator('[data-testid=region][data-region-id="r'+i+'"]').click({modifiers:append?['Shift']:[],position:{x:14,y:15}});await settle();};

  const report=async(label,root)=>{
    await root.waitFor();await settle();
    const s=await root.evaluate(async host=>{
      for (const el of host.getAnimations()) await el.finished.catch(()=>{});
      const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
      await frame();
      const bits=[...host.querySelectorAll('button,select,textarea,input:not([type=hidden]),[role=button],[role=slider]')].filter(el=>{
        const r=el.getBoundingClientRect();
        return r.width>3 && r.height>3 && getComputedStyle(el).visibility!=='hidden' && !el.disabled;
      });
      const bad=[],scroll=[],cut=[],outside=[];
      const current=e=>{const r=e.getBoundingClientRect();return [r.left,r.top,r.right,r.bottom].map(x=>Math.round(x));};
      const bounded=(rect)=>rect[0]>=0&&rect[1]>=0&&rect[2]<=innerWidth+1&&rect[3]<=innerHeight+1;
      for(const el of bits){
        const title=el.getAttribute('aria-label')||el.title||el.textContent.trim().slice(0,18)||el.tagName;
        const r=current(el);
        if(!bounded(r))outside.push(title);
        const canReach=()=>{
          const rect=el.getBoundingClientRect(),x=rect.x+rect.width/2,y=rect.y+rect.height/2;
          const top=document.elementFromPoint(x,y);return top && el.contains(top);
        };
        if(!canReach()){
          const parents=[];
          for(let e=el.parentElement;e&&e!==host.parentElement;e=e.parentElement){
            if(e.scrollHeight>e.clientHeight&&/auto|scroll/.test(getComputedStyle(e).overflowY)||e.scrollWidth>e.clientWidth&&/auto|scroll/.test(getComputedStyle(e).overflowX)) {
              const a=e.getBoundingClientRect(),b=el.getBoundingClientRect();parents.push(e.className);
              if(/auto|scroll/.test(getComputedStyle(e).overflowY))e.scrollTop+=b.y-a.y-e.clientHeight/2+b.height/2;
              if(/auto|scroll/.test(getComputedStyle(e).overflowX))e.scrollLeft+=b.x-a.x-e.clientWidth/2+b.width/2;
            }
          }
          if(canReach())scroll.push(title);
          else bad.push([title,current(el),parents]);
        }
        if(el.tagName==='BUTTON'&&el.scrollWidth>el.clientWidth+3&&getComputedStyle(el).textOverflow!=='ellipsis')cut.push(title);
      }
      return {rect:current(host),outside:outside.length,reachableByScroll:scroll.length,total:bits.length,bad:bad.slice(0,5),cut:cut.slice(0,5)};
    });
    console.log(label,JSON.stringify(s));
    assert.deepEqual(s.bad,[],label+' has unreachable controls');
    assert.deepEqual(s.cut,[],label+' has clipped button text');
  };
  const menuOpen=async(name,top='编辑')=>{
    await named(top).click();await named(name+'…').click();
    await modal().waitFor();await settle();
  };
  const close=async()=>{await key('Escape');await modal().waitFor({state:'hidden'});};
  for (const [w,h] of [[1050,720],[1366,768],[1440,900]]) {
    page=await reopen(base.file);
    const size=await windowSize(w,h);
    console.log('WINDOW',w,h,size);
    await pick(0);await menuOpen('鼓组步进','轨道');await report('drum',modal());await close();
    await pick(1);await key(mod+'+a');
    await named('编辑').click();await report('edit menu',page.getByRole('menu',{name:'编辑',exact:true}));await key('Escape');
    for(const name of ['片段统一移调','按轨合并片段','多次重复片段','编排循环区段']) {
      await menuOpen(name);await report(name,modal());await close();
    }
    await page.locator('.arrangement').focus();await key(mod+'+Enter');
    const roll=page.locator('.piano-viewport canvas');await roll.focus();await key(mod+'+a');
    await report('roll tools',page.locator('.roll-tools').first());
    for(const name of ['按条件选择音符','所选音符分轨','音符整形']){
      await menuOpen(name);await report(name,modal());
      if(name==='音符整形' && await modal().getByRole('button',{name:'和弦扫弦',exact:true}).count()===0) throw new Error(await modal().innerText());
      if(name==='音符整形')for(const choice of ['和弦扫弦','多点力度']){
        await modal().getByRole('button',{name:choice,exact:true}).click();await report(choice,modal());
      }
      await close();
    }
    assert.deepEqual(strip((await snapshot()).parsed),strip(base.parsed));
  }

});
