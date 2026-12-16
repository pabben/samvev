import assert from 'node:assert/strict';
import {chromium,expect} from '@playwright/test';

const origin=process.env.BASE_URL??'http://127.0.0.1:43175';
const browser=await chromium.launch();
try{
  const page=await browser.newPage({viewport:{width:390,height:844}});
  const household='synthetic-household';
  const base=`/api/v1/households/${household}`;
  const access=base+'/assistant-keys';
  let manager=true;
  let revoked=false;
  const assistant={id:'synthetic-assistant',name:'Synthetic Assistant',scopes:['mcp:people:read'],
    lastUsedAt:null,expiresAt:'2040-12-16T18:00:00Z',revokedAt:null};
  await page.route('**/api/v1/**',route=>{
    const {pathname}=new URL(route.request().url());
    if(pathname==='/api/v1/setup/status')return route.fulfill({json:{claimed:true,locale:'nb'}});
    if(pathname==='/api/v1/me')return route.fulfill({json:{
      account:{id:'synthetic-account',installation_id:'synthetic-installation',locale:'nb',theme:'light'},
      csrfToken:'synthetic',
      memberships:[{id:'synthetic-membership',household_id:household,person_id:'synthetic-person',
        household_name:'Synthetic Household',timezone:'Europe/Oslo',household_locale:'nb',
        age_group:'adult',role_preset:manager?'household_admin':'member',revision:1,
        display_name:'Synthetic Person',capabilities:manager?['household.view','household.manage']:['household.view'],display_ids:[]}],
    }});
    if(pathname===access)return route.fulfill({json:{keys:[{...assistant,revokedAt:revoked?'2030-01-01T00:00:00Z':null}]}});
    if(pathname===`${access}/${assistant.id}/revoke`){
      assert.equal(route.request().method(),'POST');
      assert.equal(route.request().headers()['x-csrf-token'],'synthetic');
      revoked=true;
      return route.fulfill({status:204});
    }
    if(pathname===base+'/people')return route.fulfill({json:{people:[]}});
    if(pathname===base+'/displays')return route.fulfill({json:{displays:[]}});
    if(pathname===base+'/messages')return route.fulfill({json:{messages:[]}});
    if(pathname===base+'/settings')return route.fulfill({json:{revision:1}});
    return route.fulfill({status:404,json:{error:{code:'NOT_FOUND'}}});
  });
  await page.goto(origin+'/?tab=more');
  const summary=page.getByText('Assistenttilgang',{exact:true});
  await summary.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText('Synthetic Assistant',{exact:true})).toBeVisible();
  await expect(page.getByText('Ikke brukt ennå',{exact:true})).toBeVisible();
  await expect(page.getByText('Se person-ID og visningsnavn',{exact:true})).toBeVisible();
  const action=page.getByRole('button',{name:'Trekk tilbake tilgang'});
  assert.ok((await action.boundingBox()).height>=44);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await action.click();
  const confirmation=page.getByRole('dialog',{name:'Trekk tilbake tilgang'});
  await confirmation.getByRole('button',{name:'Trekk tilbake tilgang'}).click();
  await expect(page.getByRole('status').filter({hasText:'Tilgangen er trukket tilbake.'})).toBeVisible();
  await expect(action).toHaveCount(0);
  manager=false;
  await page.reload();
  await expect(page.getByRole('heading',{name:'Mer',exact:true})).toBeVisible();
  await expect(summary).toHaveCount(0);
  console.log('PASS 390px assistant metadata, keyboard disclosure, session revocation and member gate');
}finally{await browser.close();}
