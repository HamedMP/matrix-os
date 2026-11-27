import { expect, it, vi } from 'vitest';
import worker from '../../packages/edge-router/src/sites.js';
it('allows a bounded Clerk bearer only on exact UUID email exchange and sign-out', async () => {
 const siteId='11111111-1111-4111-8111-111111111111';
 const env={SITES_PLATFORM_ORIGIN:'https://platform.example.com',SITES_EDGE_SECRET:'x'.repeat(40)};
 const forward=vi.fn(async (_request:Request)=>new Response('{"granted":true}',{headers:{'content-type':'application/json'}}));
 vi.stubGlobal('fetch',forward);
 try {
  for (const suffix of ['/access/email','/access/email/sign-out']) {
   const response=await worker.fetch(new Request(`https://matrix.page/${siteId}${suffix}`,{
    method:'POST',headers:{origin:'https://matrix.page',authorization:'Bearer session.jwt.token','content-type':'application/json',cookie:'__session=private'},body:'{}',
   }),env);
   expect(response.status).toBe(200);
   const sent=forward.mock.calls.at(-1)![0];
   expect(sent.headers.get('authorization')).toBe('Bearer session.jwt.token');
   expect(sent.headers.get('cookie')).toBeNull();
   expect(sent.headers.get('x-matrix-sites-origin')).toBe('same-origin');
  }
  const count=forward.mock.calls.length;
  for (const path of [`/${siteId}/access/email/extra`,'/launch-2026/access/email']) {
   expect((await worker.fetch(new Request(`https://matrix.page${path}`,{
    method:'POST',headers:{origin:'https://matrix.page',authorization:'Bearer session.jwt.token'},body:'{}',
   }),env)).status).toBe(404);
  }
  for (const headers of [
   {origin:'https://evil.example',authorization:'Bearer session.jwt.token'},
   {origin:'https://matrix.page',authorization:`Bearer ${'x'.repeat(8193)}`},
   {origin:'https://matrix.page',authorization:'Basic invalid'},
  ]) expect((await worker.fetch(new Request(`https://matrix.page/${siteId}/access/email`,{method:'POST',headers,body:'{}'}),env)).status).not.toBe(200);
  expect((await worker.fetch(new Request(`https://matrix.page/${siteId}/access/email?token=private`,{
   method:'POST',headers:{origin:'https://matrix.page',authorization:'Bearer session.jwt.token'},body:'{}',
  }),env)).status).toBe(400);
  expect((await worker.fetch(new Request(`https://matrix.page/${siteId}/access/email`,{
   method:'POST',headers:{origin:'https://matrix.page',authorization:'Bearer session.jwt.token'},body:'x'.repeat(2049),
  }),env)).status).toBe(413);
  expect(forward.mock.calls.length).toBe(count);
  await worker.fetch(new Request(`https://matrix.page/${siteId}`,{headers:{authorization:'Bearer session.jwt.token'}}),env);
  expect(forward.mock.calls.at(-1)![0].headers.get('authorization')).toBeNull();
 } finally { vi.unstubAllGlobals(); }
});
it.each(['/launch-2026', '/launch-2026/frame', '/launch-2026/assets/11111111-1111-4111-8111-111111111111/assets/main.js'])('serves accepted public reads with query-bearing references (%s)', async path => {
 const forward = vi.fn(async (_request: Request) => new Response('app'));
 vi.stubGlobal('fetch', forward);
 try {
  const response = await worker.fetch(new Request(`https://matrix.page${path}?v=3&visitor=private`), { SITES_PLATFORM_ORIGIN: 'https://platform.example.com', SITES_EDGE_SECRET: 'x'.repeat(40) });
  expect(response.status).toBe(200);
  expect(forward).toHaveBeenCalledOnce();
  expect(forward.mock.calls[0]![0].url).toBe(`https://platform.example.com/public/sites${path}`);
 } finally { vi.unstubAllGlobals(); }
});
it('rejects query-bearing form requests without forwarding them', async () => {
 const forward = vi.fn(async (_request: Request) => new Response('app'));
 vi.stubGlobal('fetch', forward);
 try {
  const response = await worker.fetch(new Request('https://matrix.page/launch-2026/forms/rsvp?token=private', { method: 'POST', body: '{}' }), { SITES_PLATFORM_ORIGIN: 'https://platform.example.com', SITES_EDGE_SECRET: 'x'.repeat(40) });
  expect(response.status).toBe(400); expect(forward).not.toHaveBeenCalled();
 } finally { vi.unstubAllGlobals(); }
});
it('rejects query-string credentials and malformed or oversized viewer cookies before forwarding',async()=>{
 const forward=vi.fn(async()=>new Response('app'));vi.stubGlobal('fetch',forward);
 try{
  const env={SITES_PLATFORM_ORIGIN:'https://platform.example.com',SITES_EDGE_SECRET:'x'.repeat(40)};
  for(const request of [
   new Request('https://matrix.page/launch-2026?access=private'),
   new Request('https://matrix.page/launch-2026?token=private'),
   new Request('https://matrix.page/launch-2026',{headers:{cookie:'x'.repeat(8193)}}),
   new Request('https://matrix.page/launch-2026',{headers:{cookie:'__Host-matrix_site_viewer_bad=private'}}),
  ])expect((await worker.fetch(request,env)).status).toBe(400);
  expect(forward).not.toHaveBeenCalled();
 }finally{vi.unstubAllGlobals();}
});
it('redirects only the homepage to Matrix without forwarding queries or requiring site configuration', async () => {
 const forward = vi.fn(async () => new Response('app'));
 vi.stubGlobal('fetch', forward);
 const env = { SITES_PLATFORM_ORIGIN: '', SITES_EDGE_SECRET: '' };
 try {
  for (const method of ['GET', 'HEAD']) {
   const response = await worker.fetch(new Request('https://matrix.page/?visitor=private', { method }), env);
   expect(response.status).toBe(302);
   expect(response.headers.get('location')).toBe('https://matrix-os.com');
   expect(response.headers.get('cache-control')).toBe('no-store');
   expect(await response.text()).toBe('');
  }
  expect(forward).not.toHaveBeenCalled();
  expect((await worker.fetch(new Request('https://matrix.page/', { method: 'POST' }), env)).status).toBe(404);
  const app = await worker.fetch(new Request('https://matrix.page/launch-2026'), { SITES_PLATFORM_ORIGIN: 'https://platform.example.com', SITES_EDGE_SECRET: 'x'.repeat(40) });
  expect(app.status).toBe(200); expect(await app.text()).toBe('app');
  expect(forward).toHaveBeenCalledOnce();
 } finally { vi.unstubAllGlobals(); }
});
it('only forwards sites routes and strips visitor credentials', async () => {
    const forward = vi.fn(async () => new Response('ok'));
    vi.stubGlobal('fetch', forward);
    try {
        const response = await worker.fetch(new Request('https://matrix.page/launch-2026/forms/rsvp', {
            method: 'POST', headers: { authorization: 'secret', cookie: 'private', 'x-forwarded-for': 'fake', 'content-type': 'application/json' }, body: '{}',
        }), { SITES_PLATFORM_ORIGIN: 'https://platform.example.com', SITES_EDGE_SECRET: 'x'.repeat(40) });
        expect(response.status).toBe(200);
        const request = forward.mock.calls[0]![0] as Request;
        expect(request.url).toBe('https://platform.example.com/public/sites/launch-2026/forms/rsvp');
        expect(request.headers.get('authorization')).toBeNull();
        expect(request.headers.get('cookie')).toBeNull();
        expect(request.headers.get('x-forwarded-for')).toBeNull();
        expect(request.headers.get('x-matrix-sites-edge')).toBe('x'.repeat(40));
        expect((await worker.fetch(new Request('https://matrix.page/api/private'), { SITES_PLATFORM_ORIGIN: 'https://platform.example.com', SITES_EDGE_SECRET: 'x'.repeat(40) })).status).toBe(404);
    }
    finally {
        vi.unstubAllGlobals();
    }
});
it('forwards only current-site viewer cookies and approved path-scoped viewer Set-Cookie values', async () => {
 const siteId='11111111-1111-4111-8111-111111111111';
 const safeName='__Secure-matrix_site_viewer_11111111111141118111111111111111';
 const safeValue=`11111111-1111-4111-8111-111111111111.${'s'.repeat(43)}`;
 const forward=vi.fn(async(request:Request)=>{
  expect(request.headers.get('cookie')).toBe(`${safeName}=${safeValue}`);
  return new Response('ok',{headers:{'Set-Cookie':`${safeName}=${safeValue}; Path=/${siteId}; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000`}});
 });
 vi.stubGlobal('fetch',forward);
 try{
  const response=await worker.fetch(new Request(`https://matrix.page/${siteId}`,{headers:{cookie:`__session=private; ${safeName}=${safeValue}; unrelated=secret`}}),{SITES_PLATFORM_ORIGIN:'https://platform.example.com',SITES_EDGE_SECRET:'x'.repeat(40)});
  expect(response.headers.get('set-cookie')).toBe(`${safeName}=${safeValue}; Path=/${siteId}; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000`);
 }finally{vi.unstubAllGlobals();}
});
it('does not let cookies for more than twenty other claimed sites lock out the current site',async()=>{
 const siteId='11111111-1111-4111-8111-111111111111';
 const target=`__Secure-matrix_site_viewer_${siteId.replaceAll('-','')}=${siteId}.${'s'.repeat(43)}`;
 const unrelated=Array.from({length:21},(_,index)=>{
  const suffix=(index+1).toString(16).padStart(32,'0');
  return `__Secure-matrix_site_viewer_${suffix}=22222222-2222-4222-8222-222222222222.${'t'.repeat(43)}`;
 });
 const forward=vi.fn(async(request:Request)=>{expect(request.headers.get('cookie')).toBe(target);return new Response('ok');});
 vi.stubGlobal('fetch',forward);
 try{
  const response=await worker.fetch(new Request(`https://matrix.page/${siteId}`,{headers:{cookie:[...unrelated,target].join('; ')}}),{SITES_PLATFORM_ORIGIN:'https://platform.example.com',SITES_EDGE_SECRET:'x'.repeat(40)});
  expect(response.status).toBe(200);expect(forward).toHaveBeenCalledOnce();
 }finally{vi.unstubAllGlobals();}
});
it('strips legacy cross-site asset cookies and never accepts their Set-Cookie shape',async()=>{
 const siteId='11111111-1111-4111-8111-111111111111',version='22222222-2222-4222-8222-222222222222';
 const name=`__Secure-matrix_site_asset_${siteId.replaceAll('-','')}`;
 const value=`33333333-3333-4333-8333-333333333333.${'a'.repeat(43)}`;
 const setCookie=`${name}=${value}; Path=/${siteId}/assets/; HttpOnly; Secure; SameSite=None; Max-Age=2592000`;
 const forward=vi.fn(async(request:Request)=>{expect(request.headers.get('cookie')).toBeNull();return new Response('ok',{headers:{'Set-Cookie':setCookie}});});
 vi.stubGlobal('fetch',forward);
 try{
  const response=await worker.fetch(new Request(`https://matrix.page/${siteId}/assets/${version}/assets/main.js`,{headers:{cookie:`${name}=${value}; unrelated=private`}}),{SITES_PLATFORM_ORIGIN:'https://platform.example.com',SITES_EDGE_SECRET:'x'.repeat(40)});
  expect(response.status).toBe(200);expect(response.headers.get('set-cookie')).toBeNull();
 }finally{vi.unstubAllGlobals();}
});
it('forwards only exact site-scoped cookie deletions so stale revoked sessions are cleared',async()=>{
 const siteId='11111111-1111-4111-8111-111111111111',suffix=siteId.replaceAll('-','');
 const viewer=`__Secure-matrix_site_viewer_${suffix}=; Path=/${siteId}; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
 const asset=`__Secure-matrix_site_asset_${suffix}=; Path=/${siteId}/assets/; HttpOnly; Secure; SameSite=None; Max-Age=0`;
 const bad=`__Secure-matrix_site_viewer_${suffix}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
 const forward=vi.fn(async()=>{const headers=new Headers();for(const value of [viewer,asset,bad])headers.append('Set-Cookie',value);return new Response('gate',{headers});});
 vi.stubGlobal('fetch',forward);
 try{
  const response=await worker.fetch(new Request(`https://matrix.page/${siteId}`),{SITES_PLATFORM_ORIGIN:'https://platform.example.com',SITES_EDGE_SECRET:'x'.repeat(40)});
  expect(response.headers.getSetCookie()).toEqual([viewer]);
 }finally{vi.unstubAllGlobals();}
});
it('accepts same-origin explicit claims and rejects cross-site claim requests before forwarding',async()=>{
 const forward=vi.fn(async()=>new Response(JSON.stringify({accepted:true})));
 vi.stubGlobal('fetch',forward);
 try{
  const body=JSON.stringify({linkId:'11111111-1111-4111-8111-111111111111',token:'t'.repeat(43)});
  const accepted=await worker.fetch(new Request('https://matrix.page/launch-2026/access/claim',{method:'POST',headers:{origin:'https://matrix.page','content-type':'application/json'},body}),{SITES_PLATFORM_ORIGIN:'https://platform.example.com',SITES_EDGE_SECRET:'x'.repeat(40)});
  expect(accepted.status).toBe(200);
  expect((forward.mock.calls[0]![0] as Request).headers.get('x-matrix-sites-origin')).toBe('same-origin');
  const rejected=await worker.fetch(new Request('https://matrix.page/launch-2026/access/claim',{method:'POST',headers:{origin:'https://evil.example','content-type':'application/json'},body}),{SITES_PLATFORM_ORIGIN:'https://platform.example.com',SITES_EDGE_SECRET:'x'.repeat(40)});
  expect(rejected.status).toBe(404);
  expect(forward).toHaveBeenCalledTimes(1);
 }finally{vi.unstubAllGlobals();}
});
it('forwards only the coarse edge-health path so deployment can distinguish accepted proof', async () => {
 const forward = vi.fn(async (request: Request) => new Response(
  request.headers.get('x-matrix-sites-edge') === 'x'.repeat(40) ? '{"status":"ok"}' : 'Site unavailable',
  { status: request.headers.get('x-matrix-sites-edge') === 'x'.repeat(40) ? 200 : 404 },
 ));
 vi.stubGlobal('fetch', forward);
 try {
  const response = await worker.fetch(new Request('https://matrix.page/_edge-health?private=discarded'), {
   SITES_PLATFORM_ORIGIN: 'https://platform.example.com', SITES_EDGE_SECRET: 'x'.repeat(40),
  });
  expect(response.status).toBe(200);
  expect(await response.text()).toBe('{"status":"ok"}');
  expect(forward.mock.calls[0]![0].url).toBe('https://platform.example.com/public/sites/_edge-health');
 } finally { vi.unstubAllGlobals(); }
});
it('uses edge-supported manual redirects and rejects every upstream redirect', async () => {
 const forward = vi.fn(async () => new Response(null, {
  status: 302,
  headers: { location: 'https://private.example.test/redirect-target' },
 }));
 vi.stubGlobal('fetch', forward);
 try {
  const response = await worker.fetch(new Request('https://matrix.page/launch-2026'), {
   SITES_PLATFORM_ORIGIN: 'https://platform.example.com', SITES_EDGE_SECRET: 'x'.repeat(40),
  });
  expect(response.status).toBe(503);
  expect(await response.text()).toBe('Site unavailable');
  expect((forward.mock.calls[0]![0] as Request).redirect).toBe('manual');
 } finally { vi.unstubAllGlobals(); }
});
it('passes through only a private-site canonical redirect to a permanent ID',async()=>{
 const target='/11111111-1111-4111-8111-111111111111';
 const forward=vi.fn(async()=>new Response(null,{status:307,headers:{location:target}}));
 vi.stubGlobal('fetch',forward);
 try{
  const response=await worker.fetch(new Request('https://matrix.page/private-launch'),{SITES_PLATFORM_ORIGIN:'https://platform.example.com',SITES_EDGE_SECRET:'x'.repeat(40)});
  expect(response.status).toBe(307);expect(response.headers.get('location')).toBe(target);
 }finally{vi.unstubAllGlobals();}
});
it('logs only coarse error types and keeps configuration/upstream failures generic', async () => {
 const log = vi.spyOn(console, 'warn').mockImplementation(() => {});
 const forward = vi.fn().mockRejectedValue(new TypeError('private upstream credential'));
 vi.stubGlobal('fetch', forward);
 try {
  const request = () => new Request('https://matrix.page/launch-2026');
  const bad = await worker.fetch(request(), { SITES_PLATFORM_ORIGIN: 'not-a-url', SITES_EDGE_SECRET: 'x'.repeat(40) });
  expect(bad.status).toBe(503); expect(await bad.text()).toBe('Site unavailable');
  const failed = await worker.fetch(request(), { SITES_PLATFORM_ORIGIN: 'https://platform.example.com', SITES_EDGE_SECRET: 'x'.repeat(40) });
  expect(failed.status).toBe(503); expect(await failed.text()).toBe('Site unavailable');
  expect(log).toHaveBeenCalledTimes(2); expect(JSON.stringify(log.mock.calls)).not.toContain('credential');
 } finally { log.mockRestore(); vi.unstubAllGlobals(); }
});
it('keeps request body stream failures generic instead of throwing upstream details', async () => {
 const body = new ReadableStream({ start(controller) { controller.error(new Error('private stream details')); } });
 const request = new Request('https://matrix.page/launch-2026/forms/rsvp', { method: 'POST', body, duplex: 'half' } as RequestInit);
 const response = await worker.fetch(request, { SITES_PLATFORM_ORIGIN: 'https://platform.example.com', SITES_EDGE_SECRET: 'x'.repeat(40) });
 expect(response.status).toBe(400); expect(await response.text()).toBe('Invalid submission');
});
it('forwards the agent and only the referring origin for page views, and nothing for frames or assets', async () => {
 const forward = vi.fn(async (_request: Request) => new Response('app'));
 vi.stubGlobal('fetch', forward);
 const env = { SITES_PLATFORM_ORIGIN: 'https://platform.example.com', SITES_EDGE_SECRET: 'x'.repeat(40) };
 try {
  const headers = { 'user-agent': `Mozilla/5.0 ${'x'.repeat(600)}`, referer: 'https://news.example.com/story/42?utm=private#top' };
  await worker.fetch(new Request('https://matrix.page/launch-2026', { headers }), env);
  const sent = forward.mock.calls.at(-1)![0].headers;
  expect(sent.get('x-matrix-sites-referrer')).toBe('https://news.example.com');
  expect(sent.get('x-matrix-sites-user-agent')).toHaveLength(512);
  await worker.fetch(new Request('https://matrix.page/launch-2026', { headers: { referer: 'android-app://com.slack/' } }), env);
  expect(forward.mock.calls.at(-1)![0].headers.get('x-matrix-sites-referrer')).toBeNull();
  for (const path of ['/launch-2026/frame', '/launch-2026/assets/11111111-1111-4111-8111-111111111111/main.js']) {
   await worker.fetch(new Request(`https://matrix.page${path}`, { headers }), env);
   const assetHeaders = forward.mock.calls.at(-1)![0].headers;
   expect(assetHeaders.get('x-matrix-sites-referrer')).toBeNull();
   expect(assetHeaders.get('x-matrix-sites-user-agent')).toBeNull();
  }
 } finally { vi.unstubAllGlobals(); }
});
