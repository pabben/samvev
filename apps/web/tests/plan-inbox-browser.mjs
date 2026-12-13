// A web presentation check using synthetic API responses and a generated PDF.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium, expect } from '@playwright/test';

const origin=process.env.BASE_URL??'http://127.0.0.1:43175';
const output=process.env.PLAN_ARTIFACT_DIR;
if(output)await mkdir(output,{recursive:true});
const base='/api/v1/households/synthetic-house';
const day=new Date().toISOString().slice(0,10);
const next=new Date(Date.now()+86_400_000).toISOString().slice(0,10);
const kind={id:'synthetic-kind',key:'ukeplan',nameNb:'Ukeplan',nameEn:'Weekly plan',builtin:true,retentionMonths:12,revision:1};
const plan={id:'synthetic-plan',revision:1,title:'Syntetisk ukeplan',status:'ready',current:true,
  kind,subject:{scope:'person',personId:'synthetic-person',displayName:'Eksempel Person'},
  period:{from:day,to:next,source:'document',weekNumber:null},summary:'To huskepunkter denne uken.',
  reminders:[{date:day,label:'Ta med gymtøy'},{date:next,label:'Husk matpakke'}],
  createdAt:new Date().toISOString(),processedAt:new Date().toISOString(),retentionUntil:null,originalAvailable:true};
const unreadable={...plan,id:'synthetic-failed',title:'Syntetisk skannet plan',status:'failed',current:false,
  subject:{scope:'household'},period:null,summary:null,reminders:[]};
const makePdf=()=>{
  const content='BT /F1 24 Tf 72 750 Td (Synthetic weekly plan) Tj ET';
  const objects=[
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  let pdf='%PDF-1.4\n';
  const offsets=[0];
  for(const [index,object] of objects.entries()){
    offsets.push(Buffer.byteLength(pdf));
    pdf+=`${index+1} 0 obj\n${object}\nendobj\n`;
  }
  const xref=Buffer.byteLength(pdf);
  return Buffer.from(pdf+`xref\n0 ${offsets.length}\n0000000000 65535 f \n${offsets.slice(1).map(offset=>String(offset).padStart(10,'0')+' 00000 n \n').join('')}trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
};
const browser=await chromium.launch();
try{
  const context=await browser.newContext({viewport:{width:390,height:844},colorScheme:'dark',timezoneId:'Europe/Oslo'});
  const page=await context.newPage();
  const member={id:'synthetic-member',household_id:'synthetic-house',person_id:'synthetic-person',household_name:'Eksempelfamilie',timezone:'Europe/Oslo',
    household_locale:'nb',age_group:'adult',calendar_access:true,role_preset:'household_admin',revision:1,display_name:'Eksempel Person',
    capabilities:['household.view','household.manage','display.manage'],display_ids:[]};
  const responses={
    '/api/v1/setup/status':{claimed:true,locale:'nb'},
    '/api/v1/me':{account:{id:'synthetic-adult',installation_id:'synthetic-install',locale:'nb',theme:'dark'},csrfToken:'synthetic',memberships:[member]},
    [base+'/people']:{people:[{id:'synthetic-person',display_name:'Eksempel Person',age_group:'adult',capabilities:[],display_ids:[]}]},
    [base+'/displays']:{displays:[]},[base+'/messages']:{messages:[]},[base+'/dashboard']:{upcomingBirthday:null},
    [base+'/settings']:{show_upcoming_birthday:false,revision:1},
  };
  let credential=false,deleted=false,filtered=false;
  await page.route('**/api/v1/**',route=>{
    const url=new URL(route.request().url()),path=url.pathname;
    const method=route.request().method();
    if(path===base+'/plans'&&method==='GET'){
      if(url.searchParams.get('subject')==='synthetic-person')filtered=true;
      return route.fulfill({json:{plans:deleted?[]:filtered?[plan]:[plan,unreadable],kinds:[kind],nextCursor:null}});
    }
    if(path===base+'/plans/synthetic-plan'&&method==='DELETE'){
      assert.deepEqual(route.request().postDataJSON(),{expectedRevision:1});deleted=true;
      return route.fulfill({json:{deleted:true,planId:plan.id}});
    }
    if(path===base+'/plans/synthetic-plan/original')return route.fulfill({contentType:'application/pdf',body:makePdf()});
    if(path===base+'/plan-inbox')return route.fulfill({json:{kinds:[kind],people:[{id:'synthetic-person',displayName:'Eksempel Person'}],
      uploadCredentials:credential?[{id:'synthetic-key',name:'Syntetisk telefon',revokedAt:null,revision:1}]:[]}});
    if(path===base+'/plan-inbox/upload-credentials'&&method==='POST'){
      credential=true;
      return route.fulfill({status:201,json:{token:'synthetic-upload-token-only'}});
    }
    if(path===base+'/plan-inbox/upload-credentials/synthetic-key/revoke'){
      credential=false;return route.fulfill({json:{credential:{revokedAt:new Date().toISOString(),revision:2}}});
    }
    return responses[path]?route.fulfill({json:responses[path]}):route.fulfill({status:404,json:{error:{code:'NOT_FOUND'}}});
  });
  await page.goto(`${origin}/?tab=plans`);
  const archive=page.getByRole('heading',{name:'Planarkiv',exact:true});
  await expect(archive).toBeVisible();
  await expect(page.getByText('Syntetisk ukeplan',{exact:true}).first()).toBeVisible();
  const failed=page.locator('.plan-row').filter({hasText:'Syntetisk skannet plan'});
  await expect(failed.getByText('Kunne ikke tolke PDF-en. Originalen kan fortsatt åpnes.')).toBeVisible();
  await expect(failed.getByRole('button',{name:'Åpne original (PDF)',exact:true})).toBeVisible();
  await page.getByLabel('Person',{exact:true}).selectOption('synthetic-person');
  await page.getByRole('button',{name:'Filtrer',exact:true}).click();
  await expect.poll(()=>filtered).toBe(true);
  await expect(failed).toHaveCount(0);
  const archiveSection=page.locator('section.surface-card').filter({has:archive});
  await archiveSection.getByRole('button',{name:'Åpne original (PDF)',exact:true}).click();
  const document=page.getByRole('dialog',{name:'Syntetisk ukeplan'});
  await expect(document.locator('canvas')).toBeVisible({timeout:20000});
  assert.ok(await document.locator('canvas').evaluate(canvas=>canvas.width>100&&canvas.height>100));
  if(output)await page.screenshot({path:resolve(output,'synthetic-plan-fullscreen-mobile-dark.png')});
  await page.keyboard.press('Escape');
  if(output)await page.screenshot({path:resolve(output,'synthetic-plan-archive-mobile-dark.png')});
  await page.getByText('Send planer fra iPhone',{exact:true}).click();
  await page.getByLabel('Navn på nøkkelen').fill('Syntetisk telefon');
  await page.getByRole('button',{name:'Opprett opplastingsnøkkel',exact:true}).click();
  const key=page.getByRole('dialog',{name:'Opprett opplastingsnøkkel'});
  await expect(key.locator('input')).toHaveValue('synthetic-upload-token-only');
  await page.keyboard.press('Escape');
  await expect(page.locator('input[value="synthetic-upload-token-only"]')).toHaveCount(0);
  await page.getByRole('button',{name:'Trekk tilbake nøkkel',exact:true}).click();
  await page.getByRole('dialog',{name:'Trekk tilbake nøkkel'}).getByRole('button',{name:'Trekk tilbake nøkkel',exact:true}).click();
  await expect.poll(()=>credential).toBe(false);
  await archiveSection.getByRole('button',{name:'Slett planen',exact:true}).click();
  await page.getByRole('dialog',{name:'Slett planen'}).getByRole('button',{name:'Slett planen',exact:true}).click();
  await expect.poll(()=>deleted).toBe(true);
  await expect(page.getByText('Ingen planer i denne visningen.',{exact:true})).toBeVisible();
  const board=await browser.newPage({viewport:{width:800,height:1280},colorScheme:'dark'});
  try{
    const serverNow=new Date().toISOString();
    let privacyMode=false,originalsAllowed=true;
    await board.route('**/api/v1/**',route=>{
      const path=new URL(route.request().url()).pathname;
      if(path==='/api/v1/display/projection')return route.fulfill({json:{
        display:{id:'synthetic-display',name:'Syntetisk tavle',householdName:'Eksempelfamilie',timezone:'Europe/Oslo',locale:'nb',theme:'dark',privacyMode},
        setup:{id:'synthetic-setup',cards:['plans'],cardOrder:['plans'],familyLayoutEnabled:false,personIds:[],sourceIds:[],calendarSourceIds:[],sensorIds:[],albumIds:[],backgroundId:null},
        serverNow,generatedAt:serverNow,cacheUntil:new Date(Date.now()+900_000).toISOString(),maxStaleSeconds:900,cards:[],
        plans:{householdDate:day,nextHouseholdDate:next,originalsAllowed,items:[{...plan,originalAvailable:originalsAllowed,reminders:[...Array.from({length:5},(_,index)=>({date:'2026-01-01',label:`Tidligere punkt ${index}`})),...plan.reminders]}]},
      }});
      if(path==='/api/v1/display/events')return route.fulfill({contentType:'text/event-stream',body:'event: ready\ndata: {"listenerConnected":true}\n\n'});
      if(path==='/api/v1/display/plans/synthetic-plan/original')return route.fulfill({contentType:'application/pdf',body:makePdf()});
      return route.fulfill({status:404,json:{error:{code:'NOT_FOUND'}}});
    });
    await board.goto(`${origin}/display`);
    const plans=board.locator('.display-plan-card');
    await expect(plans).toBeVisible();
    await expect(plans.getByText('I dag',{exact:true})).toBeVisible();
    await expect(plans.getByText('I morgen',{exact:true})).toBeVisible();
    await expect(plans.getByText('Tidligere punkt 0',{exact:true})).toHaveCount(0);
    if(output)await board.screenshot({path:resolve(output,'synthetic-plan-fridge-dark.png')});
    await plans.getByRole('button',{name:'Åpne original (PDF)',exact:true}).click();
    await expect(board.locator('dialog canvas')).toBeVisible({timeout:20000});
    await board.keyboard.press('Escape');
    const cached=await board.evaluate(()=>localStorage.getItem('samvev.display.projection.v1'));
    assert.ok(cached&&!cached.includes('Syntetisk ukeplan')&&!cached.includes('Ta med gymtøy'));
    originalsAllowed=false;
    await board.reload();
    await expect(plans).toBeVisible();
    await expect(plans.getByRole('button',{name:'Åpne original (PDF)',exact:true})).toHaveCount(0);
    privacyMode=true;
    await board.reload();
    await expect(plans).toHaveCount(0);
  }finally{await board.close()}
  console.log('PASS archive filter, canvas PDF on mobile and board, one-time key, deletion, display privacy and no cached plans.');
}finally{await browser.close()}
