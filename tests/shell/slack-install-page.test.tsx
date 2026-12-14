// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://app.matrix-os.com/slack/install"}
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const state=vi.hoisted(()=>({loaded:true,signedIn:true,userId:'user_first',sessionId:'session_first',org:{id:'org_team',name:'Team'},getToken:vi.fn(),start:vi.fn(),signInProps:{} as Record<string,unknown>}));
vi.mock('@clerk/nextjs',()=>({useAuth:()=>({isLoaded:state.loaded,isSignedIn:state.signedIn,userId:state.userId,sessionId:state.sessionId,getToken:state.getToken}),useOrganization:()=>({isLoaded:state.loaded,organization:state.org}),OrganizationSwitcher:()=> <span>Choose organization</span>,SignIn:(props:Record<string,unknown>)=>{state.signInProps=props;return <span>Sign in</span>;}}));
vi.mock('../../shell/src/lib/slack-install',()=>({startSlackInstallation:state.start}));
import { SlackInstallation } from '../../shell/src/components/auth/SlackInstallation';
const preview = '/vm/pv-2275-abcdef01/slack/install';
const dev = {
  handle:'fixture-dev', runtimeSlot:'dev', label:'Additional Computer', availability:'available',
  kind:'customer', gatewayPath:'/vm/fixture-dev?runtime=dev', capabilities:[],
};
const config = {
  handle:dev.handle, machineId:'11111111-2222-4333-8444-555555555555', organizationId:'org_fixture',
  platformOrigin:'https://slack-dev-11111111---matrix-platform-preview-fixture-ey.a.run.app',
};
const inventory = (items: unknown[], hasMore=false) => Response.json({items,hasMore,limit:20,selectedSlot:null});
const fetcher = vi.fn();
afterEach(()=>{cleanup();vi.unstubAllGlobals();window.history.replaceState(null,'','/slack/install');});
beforeEach(()=>{
  state.loaded=true;state.signedIn=true;state.userId='user_first';state.sessionId='session_first';state.org={id:'org_team',name:'Team'};
  state.start.mockReset();state.getToken.mockReset();
  vi.stubGlobal('fetch', fetcher.mockReset().mockResolvedValue(new Response(null,{status:503})));
});
describe('Slack installation page',()=>{
  it.each([true,false])('keeps a Private Preview read-only when Dev is unavailable, signed in %s',async signedIn=>{
    state.signedIn=signedIn;
    window.history.replaceState(null,'',preview);
    render(<SlackInstallation />);
    expect(await screen.findByText(/unavailable in this preview/i)).toBeTruthy();
    if (!signedIn) expect(fetcher).not.toHaveBeenCalled();
    expect(screen.queryByText('Sign in')).toBeNull();
    expect(screen.queryByText('Choose organization')).toBeNull();
    const button=screen.getByRole('button',{name:'Add to Slack'});
    expect(button.hasAttribute('disabled')).toBe(true);
    fireEvent.click(button);
    expect(state.start).not.toHaveBeenCalled();
  });
  it('offers an explicit same-owner read-only Dev link without starting an install or forwarding URL data',async()=>{
    window.history.replaceState(null,'',preview+'?handle=stranger-dev#ticket=unused');
    fetcher.mockResolvedValueOnce(inventory([
      {...dev,handle:'fixture',runtimeSlot:'primary',label:'Main Computer',gatewayPath:'/vm/fixture'},dev,
    ])).mockResolvedValueOnce(Response.json(config));
    render(<SlackInstallation />);
    const link=await screen.findByRole('link',{name:'Continue on Dev'});
    expect(link.getAttribute('href')).toBe('/vm/fixture-dev/slack/oauth/complete');
    expect(link.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(screen.getByText(/read-only/i)).toBeTruthy();
    expect(screen.queryByText(/to Matrix to link/i)).toBeNull();
    expect(fetcher.mock.calls.map(([url])=>url)).toEqual(['/api/auth/computers','/vm/fixture-dev/api/slack/dev-oauth/config']);
    for (const [,options] of fetcher.mock.calls) {
      expect(options).toMatchObject({credentials:'same-origin',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer'});
      expect(options.method ?? 'GET').toBe('GET');
      expect(new Headers(options.headers).has('authorization')).toBe(false);
    }
    expect(state.getToken).not.toHaveBeenCalled();
    expect(state.start).not.toHaveBeenCalled();
  });
  it.each(['/vm/fixture-dev/slack/install','/vm/pv-2275-bad/slack/install',preview+'/other'])('does not inspect Dev from %s',path=>{
    window.history.replaceState(null,'',path);
    render(<SlackInstallation />);
    expect(screen.getByRole('button',{name:'Add to Slack'}).hasAttribute('disabled')).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
    expect(screen.queryByRole('link',{name:'Continue on Dev'})).toBeNull();
  });
  it.each([
    {items:[{...dev,kind:'owned'}]}, {items:[{...dev,kind:'preview'}]},
    {items:[{...dev,runtimeSlot:'primary',gatewayPath:'/vm/fixture-dev'}]},
    {items:[{...dev,availability:'starting'}]}, {items:[dev,dev]}, {items:[dev],hasMore:true},
  ])('rejects incomplete or ineligible inventory %# before reading a config',async({items,hasMore})=>{
    window.history.replaceState(null,'',preview);
    fetcher.mockResolvedValueOnce(inventory(items,hasMore));
    render(<SlackInstallation />);
    await screen.findByText(/unavailable in this preview/i);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(screen.queryByRole('link',{name:'Continue on Dev'})).toBeNull();
  });
  it('rejects a different computer in the Dev config',async()=>{
    window.history.replaceState(null,'',preview);
    fetcher.mockResolvedValueOnce(inventory([dev])).mockResolvedValueOnce(Response.json({...config,handle:'other-dev'}));
    render(<SlackInstallation />);
    await screen.findByText(/unavailable in this preview/i);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('link',{name:'Continue on Dev'})).toBeNull();
  });
  it('drops pending Dev config across session changes and clears a verified link on sign-out',async()=>{
    window.history.replaceState(null,'',preview);
    const pending=Promise.withResolvers<Response>();
    fetcher.mockResolvedValueOnce(inventory([dev])).mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(inventory([])).mockResolvedValueOnce(inventory([dev])).mockResolvedValueOnce(Response.json(config));
    const view=render(<SlackInstallation />);
    await waitFor(()=>expect(fetcher).toHaveBeenCalledTimes(2));
    state.sessionId='session_second';view.rerender(<SlackInstallation />);
    await screen.findByText(/unavailable in this preview/i);
    await act(async()=>{pending.resolve(Response.json(config));});
    expect(screen.queryByRole('link',{name:'Continue on Dev'})).toBeNull();
    state.userId='user_second';view.rerender(<SlackInstallation />);
    await screen.findByRole('link',{name:'Continue on Dev'});
    state.signedIn=false;view.rerender(<SlackInstallation />);
    expect(screen.queryByRole('link',{name:'Continue on Dev'})).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(5);
  });
  it('requires sign-in before organization installation',()=>{
    state.signedIn=false;render(<SlackInstallation />);expect(screen.getByText('Sign in')).toBeTruthy();expect(screen.queryByRole('button',{name:'Add to Slack'})).toBeNull();
    expect(state.signInProps).toMatchObject({forceRedirectUrl:'/slack/install',fallbackRedirectUrl:'/slack/install',signUpUrl:'/sign-up?redirect_url=%2Fslack%2Finstall'});
  });
  it('selects an organization and contains unavailable or administrator errors',async()=>{
    state.start.mockResolvedValue({status:'forbidden'});render(<SlackInstallation />);
    fireEvent.click(screen.getByRole('button',{name:'Add to Slack'}));
    await waitFor(()=>expect(screen.getByRole('alert').textContent).toContain('administrator'));
    expect(state.start).toHaveBeenCalledWith('org_team',window.location.origin,state.getToken);
    expect(screen.getByText('Choose organization')).toBeTruthy();
  });
  it('does not inherit a pending installation result after an account switch',async()=>{
    let settle!: (value: {status:'forbidden'})=>void;
    state.start.mockImplementation(()=>new Promise(resolve=>{settle=resolve;}));
    const view=render(<SlackInstallation />);fireEvent.click(screen.getByRole('button',{name:'Add to Slack'}));
    state.userId='user_second';state.sessionId='session_second';view.rerender(<SlackInstallation />);
    settle({status:'forbidden'});
    await waitFor(()=>expect(screen.getByRole('button',{name:'Add to Slack'}).hasAttribute('disabled')).toBe(false));
    expect(screen.queryByRole('alert')).toBeNull();
  });
  it('recovers from an unexpected installation failure without exposing its diagnostic',async()=>{
    state.start.mockRejectedValueOnce(new Error('private credential diagnostic')).mockResolvedValueOnce({status:'forbidden'});
    render(<SlackInstallation />);
    fireEvent.click(screen.getByRole('button',{name:'Add to Slack'}));
    await waitFor(()=>expect(screen.getByRole('alert').textContent).toContain('try again'));
    expect(screen.queryByText(/private credential diagnostic/)).toBeNull();
    expect(screen.getByRole('button',{name:'Add to Slack'}).hasAttribute('disabled')).toBe(false);
    fireEvent.click(screen.getByRole('button',{name:'Add to Slack'}));
    await waitFor(()=>expect(screen.getByRole('alert').textContent).toContain('administrator'));
    expect(state.start).toHaveBeenCalledTimes(2);
  });
  it('never shows success just because installation was started',async()=>{
    state.start.mockResolvedValue({status:'unavailable'});render(<SlackInstallation />);
    fireEvent.click(screen.getByRole('button',{name:'Add to Slack'}));
    await waitFor(()=>expect(screen.getByRole('alert').textContent).toContain('try again'));
    expect(screen.queryByText('Slack connected')).toBeNull();
  });
});

it('confirms the employee link only on the configured Preview and removes the ticket before sending',async()=>{
  const shared={handle:'pv-2275-abcdef01',platformOrigin:'https://pr-3613---matrix-platform-preview-fixture-ey.a.run.app',organizationId:'org_team',teamId:'T123'};
  const token='x'.repeat(43);
  window.history.replaceState(null,'',preview+'#link='+token);
  state.getToken.mockResolvedValue('test');
  vi.stubGlobal('fetch',fetcher.mockResolvedValue(Response.json({connected:true})));
  render(<SlackInstallation shared={shared}/>);
  const button=await screen.findByRole('button',{name:'Connect my Slack account'});
  expect(window.location.hash).toBe('');
  expect(fetcher).not.toHaveBeenCalled();
  fireEvent.click(button);
  await screen.findByText('Your Slack account is connected.');
  expect(fetcher).toHaveBeenCalledWith(shared.platformOrigin+'/api/slack/link/complete',
    expect.objectContaining({credentials:'omit',redirect:'error',body:JSON.stringify({token})}));
});
