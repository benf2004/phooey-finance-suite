import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import app from '../src/worker/index';
import type { Env } from '../src/worker/auth';

function fixture(seed = false) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  db.exec(readFileSync('migrations/0000_web_walkthroughs.sql','utf8'));
  db.exec(readFileSync('migrations/0001_initial.sql','utf8'));
  if (seed) {
    db.exec(`
      INSERT INTO customers VALUES('customer','{"name":"Studio"}',3,1);
      INSERT INTO presets VALUES('preset','Blue','{"logoAssetId":"logo"}',4);
      INSERT INTO assets VALUES('logo','image/png',X'89504E47','2024-01-01T00:00:00.000Z');
    `);
    db.prepare("INSERT INTO invoices(id,state,number,document,totals) VALUES('old','issued','OLD-0001','{}','{}')").run();
    db.prepare("INSERT INTO shares VALUES('old','old-share-hash')").run();
    db.prepare("INSERT INTO idempotency VALUES('old-key','request-hash','old',123)").run();
    db.prepare("UPDATE counters SET next_number=42").run();
  }
  db.exec(readFileSync('migrations/0002_businesses.sql','utf8'));
  function prepare(sql:string) {
    const statement = db.prepare(sql);
    const bound = (...values:any[]) => ({
      bind: (...next:any[]) => bound(...next),
      first: async () => statement.get(...values) || null,
      all: async () => ({results:statement.all(...values),meta:{changes:db.prepare('SELECT changes() AS n').get()!.n}}),
      run: async () => ({meta:{changes:Number(statement.run(...values).changes)}}),
    });
    return bound();
  }
  const env = {ADMIN_KEY:'a'.repeat(40),KEY_NAMESPACE:'test',DB:{prepare,batch:async (statements:any[])=>{db.exec('BEGIN');try {const results=[];for (const s of statements) results.push(await s.all());db.exec('COMMIT');return results;}catch(e){db.exec('ROLLBACK');throw e;}}},ASSETS:{fetch:async(req:Request)=>new URL(req.url).pathname.startsWith('/fonts/') ? new Response(readFileSync('public'+new URL(req.url).pathname),{headers:{'Content-Type':'font/ttf'}}) : new Response('<html>app</html>',{headers:{'Content-Type':'text/html'}})}} as unknown as Env;
  const request = async (path:string,method='GET',data?:unknown,key=env.ADMIN_KEY!,business='default') => {
    const res = await app.fetch(new Request('https://invoice.test'+path,{method,headers:{Authorization:'Bearer '+key,'Content-Type':'application/json',Accept:'application/json, text/event-stream','X-Business-Id':business},body:data === undefined ? undefined : JSON.stringify(data)}),env,{waitUntil(){},passThroughOnException(){}} as unknown as ExecutionContext);
    const value = method === 'HEAD' ? null : res.headers.get('Content-Type')?.includes('json') ? await res.json() as any : await res.text();
    return {status:res.status,value,headers:res.headers};
  };
  return {db,env,request};
}
const input = {business:{name:'Studio'},billTo:{name:'Client'},items:[{description:'Design',quantity:'1',rate:'120'}]};
describe('monthly invoices and receipts', () => {
  const monthly = { ...input, date: '2026-12-29', status: 'issued', amountPaid: '120.00', numbering: 'monthly' };
  it('allocates by business and invoice month, including manual numbers, without consuming regular numbers', async () => {
    const { request, env } = fixture();
    const business = (await request('/api/v1/businesses', 'POST', { name: 'Another business' })).value;
    const key = (await request('/api/v1/keys', 'POST', { name: 'Payments', scope: 'write' })).value.key;
    const issue = (body = monthly) => app.request('/api/v1/invoices', {
      method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', 'Idempotency-Key': 'payment-123' },
      body: JSON.stringify(body),
    }, env);
    const first = await issue();
    expect(first.status).toBe(201);
    const invoice = await first.json() as { id: string };
    expect(invoice).toMatchObject({ number: '2026-12-01', status: 'paid', document: {invoiceNumber: '2026-12-01'} });
    const replay = await issue();
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual(invoice);
    expect((await issue({ ...monthly, date: '2027-01-01' })).status).toBe(409);
    const create = async (data: object, businessId?: string) =>
      (await request('/api/v1/invoices', 'POST', data, undefined, businessId)).value.number;
    expect(await create({ ...monthly, invoiceNumber: '' })).toBe('2026-12-02');
    expect(await create({ ...monthly, date: '2027-01-01' })).toBe('2027-01-01');
    expect(await create(monthly, business.id)).toBe('2026-12-01');
    const manual = { ...input, status: 'issued', invoiceNumber: '2026-12-99' };
    expect(await create(manual)).toBe('2026-12-99');
    await create({ ...manual, invoiceNumber: '2026-12-999-other' });
    expect(await create(monthly)).toBe('2026-12-100');
    expect(await create({ ...input, status: 'issued' })).toBe('INV-0001');
  });
  it('rejects conflicting or unsupported numbering requests', async () => {
    const { request } = fixture();
    for (const fields of [{date: undefined}, {invoiceNumber: 'A'}, {status: 'draft'}, {numbering: 'unknown'}]) {
      expect((await request('/api/v1/invoices', 'POST', { ...monthly, ...fields })).status).toBe(422);
    }
    expect((await request('/api/v1/render', 'POST', monthly)).status).toBe(422);
    expect((await request('/api/v1/invoices')).value.total).toBe(0);
  });
  it('renders matching paid PDFs from one saved snapshot, scoped to the correct business', async () => {
    const { request, env } = fixture();
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const invoice = (await request('/api/v1/invoices', 'POST', {
      ...monthly,
      branding: {labels: {title: 'INVOICE', item: 'Service'}},
      customFields: [
        {label: 'Payment method', value: 'Apple Pay · Visa •••• 4242'},
        {label: 'Stripe transaction', value: 'ch_example'},
      ],
    })).value;
    const path = '/api/v1/invoices/' + invoice.id;
    const key = (await request('/api/v1/keys', 'POST', { name: 'PDFs', scope: 'read' })).value.key;
    for (const [route, title] of [['receipt', 'RECEIPT'], ['pdf', 'INVOICE']]) {
      const response = await app.request(path + '/' + route, { headers: { Authorization: 'Bearer ' + key } }, env);
      expect(response.status).toBe(200);
      expect(response.headers.get('Content-Disposition')).toContain(title.toLowerCase() + '-2026-12-01.pdf');
      expect(response.headers.get('Content-Type')).toBe('application/pdf');
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      const task = getDocument({ data: await response.arrayBuffer(), useSystemFonts: true });
      try {
        const pdf = await task.promise;
        const page = await pdf.getPage(1);
        const content = await page.getTextContent();
        const text = content.items.map(item => 'str' in item ? item.str : '').join(' ');
        const summary = text.slice(0, text.indexOf('Payment method:'));
        expect(summary).toContain(route === 'receipt' ? 'Amount Paid:' : 'Balance Due:');
        for (const value of [title, '# 2026-12-01', 'PAID', 'Studio', 'Client', 'Service', 'Payment method: Apple Pay · Visa •••• 4242', 'Stripe transaction: ch_example']) {
          expect(text).toContain(value);
        }
      } finally { await task.destroy(); }
    }
    expect((await request('/api/v1/invoices')).value.total).toBe(1);
    expect((await request(path)).value).toEqual(invoice);
    const other = (await request('/api/v1/businesses', 'POST', {name: 'Other'})).value;
    expect((await request(path + '/receipt', 'GET', undefined, undefined, other.id)).status).toBe(404);
    expect((await app.request(path + '/receipt', {}, env)).status).toBe(401);
    await request(path + '/void', 'POST', { revision: invoice.revision });
    expect((await request(path + '/receipt')).status).toBe(409);
  });
  it('requires a positive payment in full before issuing a receipt', async () => {
    const { request } = fixture();
    for (const data of [input, { ...monthly, amountPaid: '60' }, { ...monthly, amountPaid: '0', items: [{description:'Trial', quantity:'1', rate:'0'}] }]) {
      const invoice = (await request('/api/v1/invoices', 'POST', data)).value;
      expect((await request('/api/v1/invoices/' + invoice.id + '/receipt')).status).toBe(409);
    }
  });
});
describe('business isolation and integration keys',()=>{
  it('keeps walkthrough progress across browser sessions and rejects bearer keys and forged writes', async () => {
    const {env, request} = fixture();
    const origin = 'https://invoice.test';
    const path = '/auth/walkthrough';
    const post = (route:string, data:unknown, headers:Record<string,string> = {}) =>
      app.request(origin + route, {
        method: 'POST', headers: {Origin: origin, 'Content-Type': 'application/json', ...headers},
        body: JSON.stringify(data),
      }, env);
    async function login() {
      const res = await post('/auth/login', {key: env.ADMIN_KEY});
      expect(res.status).toBe(200);
      const {csrfToken} = await res.json() as {csrfToken:string};
      return {Cookie: res.headers.get('set-cookie')!.split(';')[0], 'X-CSRF-Token': csrfToken};
    }
    const visit = {action: 'visit'};
    expect((await post(path, visit)).status).toBe(401);
    const first = await login();
    expect((await post(path, visit, {Cookie: first.Cookie})).status).toBe(403);
    expect((await post(path, visit, {...first, Origin: 'https://other.test'})).status).toBe(403);
    expect(await (await post(path, visit, first)).json()).toEqual({status:'active', step:'business', revision:1});
    const key = await request('/api/v1/keys', 'POST', {name:'Writer', scope:'write'});
    expect(key.status).toBe(201);
    const denied = await request(path, 'POST', {action:'skip', revision:1}, key.value.key);
    expect(denied.status).toBe(403);
    expect(denied.value.error.code).toBe('session_required');
    const progress = await post(path, {action:'progress', step:'customer', revision:1}, first);
    expect(await progress.json()).toEqual({status:'active', step:'customer', revision:2});
    const second = await login();
    expect(await (await post(path, visit, second)).json()).toEqual({status:'resume', step:'customer', revision:2});
    expect(await (await post(path, visit, first)).json()).toMatchObject({status:'paused'});
    expect((await post(path, {action:'skip', revision:2}, second)).status).toBe(200);
    expect(await (await post(path, visit, first)).json()).toMatchObject({status:'skipped'});
  });
  it('serves a direct visit to the API & MCP workspace without masking unknown endpoints', async () => {
    const {request} = fixture();
    const page = await request('/api');
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toContain('text/html');
    expect((await request('/api/not-an-endpoint')).status).toBe(404);
    expect((await request('/api', 'POST', {})).status).toBe(404);
  });
  it('migrates existing invoices, shares, retries and numbering without losing data', () => {
    const {db}=fixture(true);
    expect(db.prepare("SELECT business_id,number FROM invoices WHERE id='old'").get()).toEqual({business_id:'default',number:'OLD-0001'});
    expect(db.prepare('SELECT token_hash FROM shares').get()!.token_hash).toBe('old-share-hash');
    expect(db.prepare('SELECT business_id FROM idempotency').get()!.business_id).toBe('default');
    expect(db.prepare("SELECT next_number FROM counters WHERE id='default'").get()!.next_number).toBe(42);
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });
  it('preserves customers, presets and logo bytes when adding businesses to a populated installation', () => {
    const {db} = fixture(true);
    expect(db.prepare("SELECT * FROM customers").get()).toEqual({
      id:'customer', document:'{"name":"Studio"}', revision:3, archived:1, business_id:'default',
    });
    expect(db.prepare("SELECT * FROM presets").get()).toEqual({
      id:'preset', name:'Blue', document:'{"logoAssetId":"logo"}', revision:4, business_id:'default',
    });
    expect(db.prepare("SELECT id,mime,hex(bytes) AS bytes,created_at,business_id FROM assets").get()).toEqual({
      id:'logo', mime:'image/png', bytes:'89504E47', created_at:'2024-01-01T00:00:00.000Z', business_id:'default',
    });
    for (const table of ['customers', 'presets', 'assets']) {
      expect(() => db.exec(`UPDATE ${table} SET business_id='missing'`)).toThrow(/FOREIGN KEY/);
    }
  });
  it('finds draft numbers shown in history without crossing businesses or statuses', async () => {
    const {request} = fixture();
    const other = (await request('/api/v1/businesses','POST',{name:'Another studio'})).value;
    const body = {...input, invoiceNumber:'Studio-708', status:'draft'};
    const draft = (await request('/api/v1/invoices','POST',body)).value;
    expect(draft.number).toBe(body.invoiceNumber);
    expect((await request('/api/v1/invoices','POST',body,undefined,other.id)).status).toBe(201);
    const search = '/api/v1/invoices?q=dio-708';
    const results = (await request(search + '&status=draft')).value;
    expect(results.total).toBe(1);
    expect(results.items[0].id).toBe(draft.id);
    expect((await request(search + '&status=issued')).value.total).toBe(0);
    const issued = (await request('/api/v1/invoices','POST',{...input,status:'issued'})).value;
    expect((await request('/api/v1/invoices?q=' + issued.number)).value.items[0].id).toBe(issued.id);
  });
  it('isolates invoices, customers, presets, settings and numbering, including forged ids',async()=>{
    const {request}=fixture();
    const b = (await request('/api/v1/businesses','POST',{name:'Second studio'})).value;
    const first = (await request('/api/v1/invoices','POST',{...input,status:'issued'})).value;
    const second = (await request('/api/v1/invoices','POST',{...input,status:'issued'},undefined,b.id)).value;
    expect(first.number).toBe('INV-0001');expect(second.number).toBe('INV-0001');
    expect((await request('/api/v1/invoices','GET',undefined,undefined,b.id)).value.items.map((x:any)=>x.id)).toEqual([second.id]);
    for (const method of ['GET','PUT']) expect((await request('/api/v1/invoices/'+first.id,method,method==='PUT'?{...input,revision:1}:undefined,undefined,b.id)).status).toBe(404);
    expect((await request(`/api/v1/invoices/${first.id}/share`,'POST',{revision:first.revision},undefined,b.id)).status).toBe(404);
    const customer=(await request('/api/v1/customers','POST',{party:{name:'Private client'}})).value;
    const preset=(await request('/api/v1/presets','POST',{name:'Private brand',branding:{}})).value;
    expect((await request('/api/v1/customers','GET',undefined,undefined,b.id)).value.total).toBe(0);
    expect((await request('/api/v1/presets','GET',undefined,undefined,b.id)).value.total).toBe(0);
    expect((await request('/api/v1/invoices','POST',{...input,customerId:customer.id},undefined,b.id)).status).toBe(422);
    expect((await request('/api/v1/invoices','POST',{...input,presetId:preset.id},undefined,b.id)).status).toBe(422);
    expect((await request(`/api/v1/customers/${customer.id}`,'DELETE',{revision:1},undefined,b.id)).status).toBe(404);
    expect((await request('/api/v1/settings','GET',undefined,undefined,b.id)).value.settings.business.name).toBe('Second studio');
  });
  it('hashes keys, enforces read-only and business scopes, disallows key escalation, and revokes immediately',async()=>{
    const {request,db}=fixture();
    const b=(await request('/api/v1/businesses','POST',{name:'Other business'})).value;
    const created=await request('/api/v1/keys','POST',{name:'Assistant',scope:'read'});
    expect(created.status).toBe(201);const key=created.value.key;
    expect(db.prepare('SELECT token_hash FROM api_keys').get()!.token_hash).not.toBe(key);
    expect((await request('/api/v1/invoices','GET',undefined,key)).status).toBe(200);
    expect((await request('/api/v1/invoices','POST',input,key)).status).toBe(403);
    expect((await request('/api/v1/invoices','GET',undefined,key,b.id)).status).toBe(403);
    expect((await request('/api/v1/keys','GET',undefined,key)).status).toBe(403);
    expect((await request('/api/v1/businesses','POST',{name:'No'},key)).status).toBe(403);
    expect((await request('/api/v1/keys/'+created.value.id,'DELETE')).status).toBe(200);
    expect((await request('/api/v1/invoices','GET',undefined,key)).status).toBe(401);
  });
  it('supports MCP initialize, tools/list, tools/call, and read-only protection',async()=>{
    const {request}=fixture();
    const key=(await request('/api/v1/keys','POST',{name:'MCP',scope:'read'})).value.key;
    const rpc=(method:string,params:unknown={})=>request('/mcp','POST',{jsonrpc:'2.0',id:1,method,params},key);
    const init=await rpc('initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'test',version:'1'}});
    expect(init.status).toBe(200);expect(init.value.result.serverInfo.name).toBe('phooey-invoicer');
    const list=await rpc('tools/list');
    expect(list.value.result.tools.map((t:any)=>t.name)).not.toContain('share_invoice');
    expect(list.value.result.tools.map((t:any)=>t.name)).not.toContain('revoke_invoice_share');expect(list.value.result.tools.some((t:any)=>t.name==='create_invoice')).toBe(true);
    const read=await rpc('tools/call',{name:'list_invoices',arguments:{}});expect(read.value.result.isError).toBe(false);
    const write=await rpc('tools/call',{name:'create_invoice',arguments:input});expect(write.value.result.isError).toBe(true);
    const writer=(await request('/api/v1/keys','POST',{name:'Writer',scope:'write'})).value.key;
    const draft=await request('/mcp','POST',{jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'create_invoice',arguments:input}},writer);
    expect(draft.value.result.isError).toBe(false);
    const saved=JSON.parse(draft.value.result.content[0].text);
    expect(saved.status).toBe('draft');expect(saved.document.billTo.name).toBe('Client');
    const pdf=await rpc('tools/call',{name:'get_invoice_pdf',arguments:{id:saved.id}});
    expect(pdf.value.result.isError).not.toBe(true);
    expect(Buffer.from(pdf.value.result.content[0].resource.blob,'base64').subarray(0,5).toString()).toBe('%PDF-');
  });
  it('issues invoices with partial overrides while retaining saved party, locale and branding fields', async () => {
    const {request} = fixture();
    const {revision, settings} = (await request('/api/v1/settings')).value;
    settings.business = {name:'Studio', address:'4 Main', phone:'1234'};
    settings.locale = 'fr-FR';
    settings.currency = 'EUR';
    settings.branding = {font:'serif', paper:'a4', showNotes:false, labels:{title:'FACTURE'}};
    expect((await request('/api/v1/settings', 'PUT', {revision, settings})).status).toBe(200);
    const {id:customerId} = (await request('/api/v1/customers', 'POST', {
      party:{name:'Jo', address:'6 Main', email:'old@example.test'},
    })).value;
    const created = await request('/api/v1/invoices', 'POST', {
      items:input.items, status:'issued', customerId,
      business:{phone:''}, billTo:{email:'jo@example.test'}, branding:{accentColor:'#223344'},
    });
    expect(created.status).toBe(201);
    expect(created.value).toMatchObject({
      status:'issued', document:{
        business:{name:'Studio', address:'4 Main', phone:''},
        billTo:{name:'Jo', address:'6 Main', email:'jo@example.test'},
        locale:'fr-FR', currency:'EUR',
        branding:{...settings.branding, accentColor:'#223344'},
      },
    });
    const {id:presetId} = (await request('/api/v1/presets', 'POST', {
      name:'Alternate', branding:{font:'mono', paper:'a4', showShipping:true},
    })).value;
    const draft = await request('/api/v1/invoices', 'POST', {
      ...input, presetId, locale:'de-DE', branding:{showShipping:false},
    });
    expect(draft.value.document).toMatchObject({
      locale:'de-DE', branding:{font:'mono', paper:'a4', showShipping:false},
    });
  });
  it('keeps a draft’s saved labels when the default branding or preset changes', async () => {
    const {request} = fixture();
    const draft = (await request('/api/v1/invoices', 'POST', input)).value;
    expect(draft.document.branding.labels).toEqual({});
    const preset = (await request('/api/v1/presets', 'POST', {
      name: 'New preset', branding: {labels: {item: 'Service'}},
    })).value;
    const {revision, settings} = (await request('/api/v1/settings')).value;
    settings.branding.labels = {title: 'NEW INVOICE'};
    settings.defaultPresetId = preset.id;
    expect((await request('/api/v1/settings', 'PUT', {revision, settings})).status).toBe(200);
    const fresh = (await request('/api/v1/invoices', 'POST', {
      ...input, branding: {labels: {date: 'Issued on'}},
    })).value;
    expect(fresh.document.branding.labels).toEqual({title:'NEW INVOICE', item:'Service', date:'Issued on'});

    const path = '/api/v1/invoices/' + draft.id;
    const saved = await request(path, 'PUT', {...draft.document, notes: 'Revised', revision: draft.revision});
    expect(saved.status).toBe(200);
    expect((await request(path)).value.document).toEqual({...draft.document, notes: 'Revised'});
    const edited = (await request(path, 'PUT', {
      ...saved.value.document, revision: saved.value.revision,
      branding: {...draft.document.branding, labels: {item: 'Hours'}},
    })).value;
    expect(edited.document.branding.labels).toEqual({item: 'Hours'});
    const copy = (await request(path + '/duplicate', 'POST', {revision: edited.revision})).value;
    expect(copy.document.branding.labels).toEqual({item: 'Hours'});
  });
  it('preserves custom labels across save, reload and issuing',async()=>{
    const {request}=fixture();
    const created=await request('/api/v1/invoices','POST',{...input,branding:{labels:{title:'CONSULTING INVOICE',date:'Issued on',item:'Service'}}});
    expect(created.status).toBe(201);
    const fetched=await request('/api/v1/invoices/'+created.value.id);
    expect(fetched.value.document.branding.labels.date).toBe('Issued on');
    const issued=(await request(`/api/v1/invoices/${created.value.id}/issue`,'POST',{revision:created.value.revision})).value;
    expect(issued.document.branding.labels.title).toBe('CONSULTING INVOICE');
  });
  it('disables link creation and existing public links while keeping authenticated PDFs',async()=>{
    const {request,db}=fixture();
    const invoice=(await request('/api/v1/invoices','POST',{...input,status:'issued'})).value;
    const token='b'.repeat(64);
    db.prepare('INSERT INTO shares VALUES(?,?)').run(invoice.id,createHash('sha256').update(token).digest('hex'));
    for (const method of ['POST','DELETE']) {
      expect((await request(`/api/v1/invoices/${invoice.id}/share`,method,{revision:invoice.revision})).status).toBe(404);
    }
    for (const suffix of ['', '/info', '/pdf']) {
      for (const method of ['GET','HEAD']) {
        const response=await request(`/s/${token}${suffix}`,method,undefined,'');
        expect(response.status).toBe(404);
        expect(response.headers.get('cache-control')).toBe('no-store');
      }
    }
    const fetched=(await request(`/api/v1/invoices/${invoice.id}`)).value;
    expect(fetched.shared).toBe(false);
    expect(fetched.revision).toBe(invoice.revision);
    expect((await request(`/api/v1/invoices/${invoice.id}/pdf`)).status).toBe(200);
    const spec=(await request('/api/v1/openapi.json')).value;
    expect(spec.paths['/invoices/{id}/share']).toBeUndefined();
  });
  it('returns a 404 for missing scripts instead of an HTML document',async()=>{
    const {request}=fixture();expect((await request('/assets/missing.js')).status).toBe(404);
  });
});
