import { appOsFailure } from "@matrix-os/contracts/app-os";
import { PLACEMENT_TICKET_HEADER } from "@matrix-os/contracts/mission-placements";
import { attachPlacementTicket, verifyPlacementTicket } from "../../packages/platform/src/public-api/placement-ticket.js";
import { bindPlacementReader } from '../../packages/gateway/src/public-api/placement-reader.js';
import type { PublicApiCaller } from '../../packages/gateway/src/public-api/routes.js';
import { describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { registerOperationHandler, clearOperationHandlers } from '../../packages/gateway/src/public-api/operation-handlers.js';
import { registerPublicApi } from '../../packages/gateway/src/public-api/register.js';
import { markAuthContextReady, setPlatformVerifiedPrincipal } from '../../packages/gateway/src/request-principal.js';

// Exercise the actual public ingress and domain dispatcher. A request to an unrelated
// operation or an ordinary configured-owner call must never acquire sibling authority.
describe('Mission placement inventory at gateway ingress', () => {
  it('passes a request-bound reader into the authenticated Fleet operation', async () => {
    clearOperationHandlers();
    const app = new Hono();
    app.use('*', async (c, next) => { markAuthContextReady(c); setPlatformVerifiedPrincipal(c, 'user_a'); await next(); });
    const rows = [
      { runtimeSlot: 'primary', label: 'Main Computer', availability: 'available' },
      { runtimeSlot: 'preview', label: 'Preview Computer', availability: 'starting' },
    ];
    let received: unknown;
    registerOperationHandler('agents.fleet.get', async (_principal, _input, ctx) => {
      received = await ctx.readPermittedPlacements?.();
      return appOsFailure("unavailable");
    });
    const api = registerPublicApi(app, { terminal: null, terminalOwnerIds: ['user_a'],
      env: { NODE_ENV: 'test', MATRIX_FLAGS: 'studio_v2,studio_v2_api', MATRIX_USER_ID: 'user_a', MATRIX_HANDLE: 'alice', MATRIX_RUNTIME_SLOT: 'primary', PLATFORM_INTERNAL_URL: 'https://platform.example' },
      fetch: async (url, init) => {
        expect(String(url)).toBe('https://platform.example/internal/mission/placements');
        const headers = new Headers(init?.headers);
        expect(headers.get('authorization')).toBeNull();
        expect(headers.get('x-matrix-placement-ticket')).toBe('test-ticket');
        return Response.json({ ownerId: 'user_a', rows });
      },
    });
    try {
      await app.request('/api/v1/agents.fleet.get', {method:'POST', headers:{'content-type':'application/json','x-matrix-placement-ticket':'test-ticket'}, body:'{}'});
      expect(received).toEqual({ status:'ok', rows });
    } finally { await api.close(); clearOperationHandlers(); }
  });

  it.each(["agents.goals.list", "agents.goals.get"])("passes the exact owner placement grant to %s", async (operation) => {
    const owner = "fixture_owner";
    const handle = "fixture";
    const slot = "primary";
    const secret = "placement-test-only";
    const headers = new Headers();
    attachPlacementTicket(headers, "POST", `/api/v1/${operation}`, { handle, userId: owner, source: "auth" },
      { handle, runtimeSlot: slot, clerkUserId: owner }, secret);
    const ticket = headers.get(PLACEMENT_TICKET_HEADER);
    expect(ticket).toBeTruthy();
    const lookup = vi.fn<typeof fetch>(async (_url, init) => {
      const forwarded = new Headers(init?.headers);
      expect(forwarded.get(PLACEMENT_TICKET_HEADER)).toBe(ticket);
      expect(forwarded.get("x-matrix-placement-operation")).toBe(operation);
      expect(verifyPlacementTicket(ticket!, secret, owner, handle, slot, operation)).toBe(true);
      const other = operation === "agents.goals.list" ? "agents.goals.get" : "agents.goals.list";
      expect(verifyPlacementTicket(ticket!, secret, owner, handle, slot, other)).toBe(false);
      return Response.json({ ownerId: owner, rows: [] });
    });
    const read = bindPlacementReader({ MATRIX_HANDLE: handle, PLATFORM_INTERNAL_URL: "https://platform.example" },
      new Request("https://gateway.example", { headers }), { kind: "owner", principal: { userId: owner, source: "platform-verified" } },
      operation, lookup);
    expect(await read?.(new AbortController().signal)).toEqual({ status: "ok", rows: [] });
    expect(lookup).toHaveBeenCalledOnce();
  });

  it('distinguishes authoritative empty, incomplete inventory, and refused scope', async () => {
    const env = { PLATFORM_INTERNAL_URL: 'https://platform.example', MATRIX_RUNTIME_SLOT: 'primary' };
    const request = new Request('https://gateway.example', {headers:{ authorization:'Bearer test.payload.signature' }});
    const owner: PublicApiCaller = {kind:'owner',principal:{userId:'owner',source:'jwt'}};
    const signal = new AbortController().signal;
    const query = (response: Response) => bindPlacementReader(env, request, owner, 'agents.goals.create', async () => response)!(signal);
    expect(await query(Response.json({ ownerId:'owner',rows:[] }))).toEqual({status:'ok',rows:[]});
    const row = { runtimeSlot:'primary',label:'Main Computer',availability:'available' };
    expect(await query(Response.json({ ownerId:'owner',rows:[row,row] }))).toEqual({status:'unavailable'});
    expect(await query(Response.json({ ownerId:'owner',rows:Array.from({length:65},(_,i)=>({...row,runtimeSlot:`slot-${i}`})) }))).toEqual({status:'unavailable'});
    expect(await query(Response.json({ ownerId:'other',rows:[] }))).toEqual({status:'denied'});
    expect(await query(new Response(null,{status:403}))).toEqual({status:'denied'});
    expect(await query(new Response(null,{status:503}))).toEqual({status:'unavailable'});
    const fetcher = vi.fn(async () => Response.json({ownerId:'owner',rows:[row]}));
    const token: PublicApiCaller = {kind:'token',principal:{userId:'owner',source:'api-token'}, claims:{
      sub:'owner', scp:['agents.write'], cmp:['primary'],
    } as Extract<PublicApiCaller,{kind:'token'}>['claims']};
    expect(await bindPlacementReader(env,request,token,'agents.goals.create',fetcher)!(signal)).toEqual({status:'denied'});
    const local: PublicApiCaller = {kind:'owner',principal:{userId:'owner',source:'configured-container'}};
    expect(await bindPlacementReader(env,request,local,'agents.fleet.get',fetcher)!(signal)).toEqual({status:'unavailable'});
    expect(bindPlacementReader(env,request,owner,'agents.pages.get',fetcher)).toBeUndefined();
    expect(fetcher).not.toHaveBeenCalled();
  });
});
