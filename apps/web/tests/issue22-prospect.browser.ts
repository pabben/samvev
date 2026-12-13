// Open the real FamilyHub and production CSS in Chromium with frozen synthetic inputs.
// Run from apps/web with Node 24: node --import tsx tests/issue22-prospect.browser.ts
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { chromium } from '@playwright/test';
import type { HomeSchoolActivity, HubItem } from '../src/home-types';

registerHooks({load(url, context, nextLoad) {
  return url.endsWith('.webp')
    ? {format:'module',source:`export default ${JSON.stringify('/avatars/'+url.split('/').at(-1))}`,shortCircuit:true}
    : nextLoad(url, context);
}});
const [{ FamilyHub },{ HomeAssistantPreviewCard },{ Brand, Icon, LocaleProvider }] = await Promise.all([
  import('../src/family-hub'), import('../src/ha-preview-card'), import('../src/ui'),
]);

const web = fileURLToPath(new URL('../', import.meta.url));
const phase = process.env.ISSUE22_PHASE ?? 'after';
assert.ok(['before','after'].includes(phase));
const artifact = resolve(process.env.ISSUE22_ARTIFACT_DIR ?? '.local/issue22-prospect');
await mkdir(artifact, { recursive:true });
const entry = await readFile(resolve(web,'src/main.tsx'),'utf8');
const styles = (await Promise.all([...entry.matchAll(/^import "([^"]+\.css)";/gm)].map(([,file]) => readFile(resolve(web,'src',file!),'utf8')))).join('\n');
const landscape = await readFile(resolve(web,'src/assets/nordic-dusk-v2.png'));
const now = '2026-11-19T12:00:00.000Z';
const people = ['Ada','Mikkel','Robin','Sofia','Ingvild','Jonas'].map((displayName,i) => ({
  id:`synthetic-person-${i}`,displayName,avatarKey:`avatar-0${i+1}`,
}));
const item = (id:string, title:string, rest:Partial<HubItem> = {}):HubItem => ({
  id, title, kind:'event', contentLocale:'nb', body:'', targets:{household:true,personIds:[]},
  entries:[], priority:'normal', publishAt:null, startsAt:null, endsAt:null,
  expiresAt:'2026-11-23T00:00:00Z', source:{label:'Syntetisk kilde',observedAt:now,uncertainty:'low'},
  metadata:{}, revision:1, updatedAt:now, ...rest,
});
const agenda = [
  ['Fotballtrening','2026-11-19','16:00',1], ['Lekser','2026-11-19','19:00',0],
  ['Kveldsrutine','2026-11-19','20:30',-1], ['Levering i barnehagen','2026-11-20','07:30',2],
  ['Piano','2026-11-20','16:00',3], ['Håndballtrening','2026-11-20','18:00',1],
] as const;
const events = agenda.map(([title,date,time,person],i)=>item(`synthetic-event-${i}`,title,{
  startsAt:`${date}T${time}:00Z`,endsAt:null,
  targets:person<0?{household:true,personIds:[]}:{household:false,personIds:[people[person]!.id]},
}));
const observations = [
  item('synthetic-weather','Lettskyet · −3 °C',{kind:'observation',metadata:{category:'weather',icon:'cloud'}}),
  item('synthetic-lock','Ytterdør',{kind:'observation',body:'Låst',metadata:{category:'home',icon:'lock'}}),
  item('synthetic-temperature','Temperatur',{kind:'observation',metadata:{temperature:{
    sensorId:'synthetic-temperature',displayName:'Stue',value:21,unit:'°C',status:'current',freshness:'current',
    lastReportedAt:now,lastUpdatedAt:now,lastFetchedAt:now,measuredAt:null,lastValidValue:21,lastValidUnit:'°C',lastValidAt:now,
  }}}),
];
const schoolActivities:HomeSchoolActivity[] = ['Ta med matteboka','Gymtøy og innesko','Ekstra skift'].map((title,i)=>({
  type:'school',id:`synthetic-school-${i}`,taskId:'synthetic-school-task',personId:people[i]!.id,
  date:'2026-11-19',time:null,kind:'preparation',title,actions:[],evidence:{},confidence:1,
  uncertainty:null,sourceUrl:null,recordedAt:now,expiresAt:'2026-11-21T00:00:00Z',
}));
const messages = [{
  id:'synthetic-note',body:'Husk matpakke og refleks i morgen!\nKlem fra meg ♥',importance:'normal' as const,
  authorName:'Ingvild',authorPersonId:people[4]!.id,authorAvatarKey:people[4]!.avatarKey,
  publishAt:'2026-11-19T09:00:00Z',expiresAt:'2026-11-21T00:00:00Z',revision:1,
}];
const dinners = [
  {id:'synthetic-today-dinner',localDate:'2026-11-19',title:'Taco',emoji:'🌮',cleared:false,revision:1},
  {id:'synthetic-tomorrow-dinner',localDate:'2026-11-20',title:'Fiskesuppe',emoji:'🥣',cleared:false,revision:1},
];
const cases = [
  {name:'paired-landscape',width:1920,height:1080,member:false,portrait:false},
  {name:'paired-portrait',width:800,height:1280,member:false,portrait:true},
  {name:'member-desktop',width:1440,height:900,member:true,portrait:false},
  {name:'member-mobile',width:390,height:844,member:true,portrait:false},
  {name:'paired-sparse',width:1920,height:1080,member:false,portrait:false,sparse:true},
];
const results = [];
const browser = await chromium.launch();
try {
  const page=await browser.newPage({deviceScaleFactor:1,reducedMotion:'reduce'});
  await page.route('http://synthetic.invalid/**',async route => {
    const path = new URL(route.request().url()).pathname;
    if(path.startsWith('/fonts/'))return route.fulfill({body:await readFile(resolve(web,'public'+path))});
    if(path.startsWith('/avatars/'))return route.fulfill({contentType:'image/webp',body:await readFile(resolve(web,'src/assets'+path))});
    if(path.endsWith('.png'))return route.fulfill({contentType:'image/png',body:landscape});
    return route.abort();
  });
  for (const view of cases) for (const theme of ['light','dark'] as const) {
    const mobile = view.width===390;
    Object.defineProperty(globalThis,'document',{configurable:true,value:{documentElement:{dataset:{theme}}}});
    Object.defineProperty(globalThis,'matchMedia',{configurable:true,value:(query:string) => ({
      matches: query.includes('max-width') ? mobile : false,
    })});
    const photo = h('section',{className:'hub-panel media-display-playback'},h('div',{className:'media-slideshow'},h('figure',{className:'media-slide'},
      h('img',{src:'/synthetic-family-photo.png',alt:'Syntetisk fjellfoto'}),h('figcaption',null,'Fra familiealbumet'))));
    const smartHome = view.sparse ? undefined : h('section',{className:'hub-panel fixture-smarthome'},
      h(HomeAssistantPreviewCard,{items:[{name:'Lys i stua',domain:'light',state:'on',stateStatus:'current',lastChangedAt:now}]}));
    const hub = h(FamilyHub,{
      display:!view.member,people,items:view.sparse?events:[...events,...observations],schoolActivities,messages,
      zone:'UTC',householdName:'Testfamilien',now:Date.parse(now),connection:'Direkteoppdateringer',
      displaySections:{week:false,next:false},displaySnapshot:{dinners,composition:view.member?undefined:{theme,orientation:view.portrait?'portrait':'landscape'}},
      homePhoto:photo,homeSmartHome:smartHome,
    });
    const nav = h('nav',{className:'admin-navigation'},...([
      ['home','Hjem'],['message','Beskjeder'],['calendar','Kalender'],['people','Familie'],['menu','Mer'],
    ] as const).map(([icon,label])=>h('button',{key:label,className:'nav-item'},h(Icon,{name:icon}),label)));
    const node = view.member
      ? h('div',{className:'member-shell'},h('header',{className:'sidebar'},h(Brand),nav),h('div',{className:'main-wrap'},h('header',{className:'member-topbar'},h(Brand)),h('main',{className:'member-main'},hub)))
      : h('div',{className:'display-page family-display-page'},h('header',{className:'display-header'},h('div',null,h(Brand))),h('main',{className:'display-main'},
          h('div',{className:'display-ordered-card'},hub),
          phase==='before'&&smartHome?h('div',{className:'display-ordered-card'},smartHome):null));
    const markup = renderToStaticMarkup(h(LocaleProvider,{locale:'nb',children:node}));
    await page.setViewportSize({width:view.width,height:view.height});
    await page.setContent(`<!doctype html><html lang="nb" data-theme="${theme}"><head><base href="http://synthetic.invalid/"><style>${styles}</style></head><body><div id="root">${markup}</div></body></html>`);
    await page.evaluate('globalThis.__name = fn => fn');
    await page.evaluate(() => document.fonts.ready);
    const geometry = await page.evaluate(() => {
      const box = (selector:string) => {
        const element = document.querySelector(selector);
        if (!element?.getClientRects().length) return null;
        const bounds = element.getBoundingClientRect();
        return { x:bounds.x,top:bounds.top,right:bounds.right,bottom:bounds.bottom,width:bounds.width,height:bounds.height };
      };
      const boxForElement=(element:Element)=>{const rect=element.getBoundingClientRect();return {top:rect.top,bottom:rect.bottom};};
      const noteText=document.querySelector('.hub-messages .display-card-body');
      return {
        today:box('.hub-today'), tomorrow:box('.hub-tomorrow'), family:box('.hub-family-footer, .hub-person-section'),
        message:box('.hub-messages'),photo:box('.media-display-playback'),
        school:box('.hub-school'),smart:box('.hub-smart-home, .fixture-smarthome'),smartText:document.querySelector('.hub-smart-home')?.textContent??'',
        sources:[...document.querySelectorAll('.hub-home-observation summary')].map(source=>boxForElement(source)),
        noteSize:noteText?parseFloat(getComputedStyle(noteText).fontSize):null,
        weatherUnderClock:document.querySelector('.hub-hero-clock')?.textContent?.includes('Lettskyet')??false,
        horizontalOverflow:document.documentElement.scrollWidth>innerWidth,
        nav:[...document.querySelectorAll<HTMLElement>('.admin-navigation .nav-item')].map(button=>({
          label:button.textContent?.trim(), box:button.getBoundingClientRect().height,
          flow:getComputedStyle(button).flexDirection,
        })),
      };
    });
    const file=`${phase}-${view.name}-${theme}.png`;
    await page.screenshot({path:resolve(artifact,file)});
    assert.ok(!geometry.horizontalOverflow,`${view.name}/${theme}: horizontal overflow`);
    if (phase==='after') {
      assert.equal(geometry.weatherUnderClock,!view.sparse,`${view.name}/${theme}: weather reflects authorized data`);
      if (view.name==='paired-landscape') {
        assert.ok(geometry.family && view.height-geometry.family.bottom>=-1 && view.height-geometry.family.bottom<=36,
          `${theme}: family close to the bottom edge: ${JSON.stringify(geometry.family)}`);
        assert.ok(geometry.message && geometry.photo, `${theme}: message and photo are visible`);
        const ratio=geometry.message.width/(geometry.message.width+geometry.photo.width);
        assert.ok(ratio>=.58&&ratio<=.62,`${theme}: message gets about 60% of the row, measured ${ratio}`);
        assert.ok(Math.abs(geometry.message.bottom-geometry.photo.bottom)<=1,`${theme}: message and photo share a bottom edge: ${JSON.stringify({message:geometry.message,photo:geometry.photo})}`);
        assert.ok((geometry.noteSize??0)>40,`${theme}: message type exceeds the 40px baseline`);
        assert.match(geometry.smartText,/Lys i stua/);
        assert.match(geometry.smartText,/Låst/);
        assert.ok(geometry.smart && geometry.sources.length>0 && geometry.sources.every(source=>source.bottom<=geometry.smart!.bottom+1),
          `${theme}: smart home sources fit inside the card`);
        assert.match(geometry.smartText,/21\s*°C/);
      }
      if (view.name==='paired-sparse') assert.equal(geometry.smart,null,`${theme}: empty smart home does not reserve a column`);
      if (view.name==='member-desktop') {
        assert.ok(geometry.school&&geometry.smart,`${theme}: school and smart home are visible`);
        assert.ok(geometry.school.top<geometry.smart.top || (geometry.school.top===geometry.smart.top&&geometry.school.x<geometry.smart.x),
          `${theme}: school precedes smart home`);
      }
      if (mobile) {
        assert.ok(geometry.today && geometry.tomorrow && geometry.today.top<geometry.tomorrow.top,`${theme}: Today precedes Tomorrow`);
        assert.ok(geometry.nav.length===5&&geometry.nav.every(item=>item.label&&item.flow==='column'&&item.box>=44),
          `${theme}: nav labels sit below icons with 44px targets`);
      }
      if (view.portrait) assert.ok(geometry.today&&geometry.family&&geometry.today.top<geometry.family.top&&geometry.family.bottom<=view.height-8,
        `${theme}: portrait keeps Today early and the family row in the first view`);
    }
    results.push({file,...view,theme,...geometry});
  }
  await writeFile(resolve(artifact,`${phase}.json`),JSON.stringify({now,results},null,2)+'\n');
  console.log(`PASS ${phase}: ${results.length} synthetic FamilyHub renders`);
} finally {
  await browser.close();
}
