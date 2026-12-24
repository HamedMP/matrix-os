"use client";
import { OrganizationSwitcher, SignIn, useAuth, useOrganization } from '@clerk/nextjs';
import { palette } from '@matrix-os/brand';
import { isPrivatePreviewHandle } from '@matrix-os/contracts';
import { AddToSlack } from '@matrix-os/ui/messaging';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { SLACK_DEV_OAUTH_BROWSER_ORIGIN, SLACK_INSTALL_PATH } from '@matrix-os/contracts/slack-bridge';
import { Button } from '@/components/ui/button';
import { consumeSlackDevOAuthHandoff } from '@/lib/slack-dev-oauth-privacy';
import { sharedAction, sharedBrowserConfig, submitSharedAction, type SharedAction, type SlackSharedBrowserConfig, findSlackDevSetupPath } from '@/lib/slack-dev-oauth';
import { startSlackInstallation, type SlackInstallResult } from '@/lib/slack-install';
import { AuthLayout } from './AuthLayout';

const messages: Record<Exclude<SlackInstallResult['status'],'ready'>,string>={
  organization_required:'Choose the Matrix organization you want to connect to Slack.',
  signed_out:'Your sign-in expired. Sign in again before installing.',
  forbidden:'Ask a Matrix organization administrator to install the app, or choose an organization you administer.',
  unavailable:'Unable to start installation. Please try again in a moment.',
};
const subscribe = () => () => {};
const isHostedEntry = () => window.location.pathname === SLACK_INSTALL_PATH;

function installEntry() {
  if (isHostedEntry()) return 'hosted';
  const {origin, pathname} = window.location;
  const handle = /^\/vm\/([^/]+)\/slack\/install$/.exec(pathname)?.[1];
  return origin === SLACK_DEV_OAUTH_BROWSER_ORIGIN && handle && isPrivatePreviewHandle(handle)
    ? 'preview' : 'unsupported';
}

function UnavailablePreview() {
  return <>
    <p role="status">Slack installation is unavailable in this preview.</p>
    <AddToSlack disabled />
  </>;
}

function DevSetupLink() {
  const [path, setPath] = useState<string | null>();
  useEffect(() => {
    const controller = new AbortController();
    void findSlackDevSetupPath(controller.signal).then(target => {
      if (!controller.signal.aborted) setPath(target);
    });
    return () => controller.abort();
  }, []);
  if (path === undefined) return <p role="status">Checking your Dev Slack setup…</p>;
  if (!path || installEntry() !== 'preview') return <UnavailablePreview />;
  return <>
    <h2 className="text-xl font-semibold">Connect Slack on Dev</h2>
    <p className="text-sm leading-6" style={{color:palette.subtle}}>Review read-only Slack access for your Dev computer only. This won’t connect this preview or install an app for your company.</p>
    <Button asChild className="h-auto w-full rounded-xl px-5 py-3 font-semibold"
      style={{backgroundColor:palette.deep, color:palette.card}}>
      <a href={path} referrerPolicy="no-referrer">Continue on Dev</a>
    </Button>
  </>;
}

function SharedInstallation({config}:{config:SlackSharedBrowserConfig}) {
  const auth=useAuth();
  const claimed=useRef(false);
  const [action,setAction]=useState<SharedAction|null>();
  const [status,setStatus]=useState<'ready'|'busy'|'failed'|'installed'|'linked'>('ready');
  useEffect(()=>{
    if (!claimed.current) {
      claimed.current=true;
      setAction(sharedAction(consumeSlackDevOAuthHandoff()));
    }
  },[]);
  if (action===undefined) return <p role="status">Checking Slack…</p>;
  if (!action || status==='failed') return <p role="alert">Unable to connect. Start again from Matrix or request a new link in Slack.</p>;
  if (status==='linked') return <p role="status">Your Slack account is connected.</p>;
  if (status==='installed') return <p role="status">Matrix OS is installed. Send <strong>connect</strong> to Matrix OS in Slack to link your own account.</p>;
  const submit=async()=>{
    if (status!=='ready' || !auth.isSignedIn) return;
    setStatus('busy');
    const result=await submitSharedAction(config, action, auth.getToken);
    if (typeof result==='object') window.location.assign(result.url);
    else setStatus(result);
  };
  return <>
    <h2 className="text-xl font-semibold">{action.kind==='link'?'Link your Slack account':'Connect your test workspace'}</h2>
    <p>{action.kind==='link'?'This links only your Slack identity to your signed-in Matrix account.':'Installing Matrix OS does not link employees. Each person connects separately in Slack.'}</p>
    {action.kind==='install' ? <AddToSlack busy={status==='busy'} onClick={()=>void submit()}/>
      : <Button disabled={status==='busy'} onClick={()=>void submit()}>{action.kind==='link'?'Connect my Slack account':'Finish installation'}</Button>}
  </>;
}

function PreviewInstallation({shared}:{shared?:SlackSharedBrowserConfig|null}) {
  const { isLoaded, isSignedIn, userId, sessionId } = useAuth();
  if (!isLoaded) return <p role="status">Checking your Matrix account…</p>;
  if (!isSignedIn || !userId || !sessionId) return <UnavailablePreview />;
  if (shared!==undefined) {
    const config=sharedBrowserConfig(shared,window.location.pathname.split('/')[2]);
    return config ? <SharedInstallation key={JSON.stringify([userId,sessionId])} config={config}/> : <UnavailablePreview/>;
  }
  return <DevSetupLink key={JSON.stringify([userId, sessionId])} />;
}

function HostedInstallation() {
  const auth=useAuth();
  const organizationState=useOrganization();
  const identity=[auth.userId,auth.sessionId,organizationState.organization?.id,auth.isSignedIn].join(':');
  return <SlackInstallationForIdentity key={identity} auth={auth} organizationState={organizationState} />;
}

function SlackInstallationForIdentity({auth,organizationState}: {
  auth: ReturnType<typeof useAuth>;
  organizationState: ReturnType<typeof useOrganization>;
}) {
  const {isLoaded,isSignedIn,getToken}=auth;
  const {isLoaded:organizationLoaded,organization}=organizationState;
  const [busy,setBusy]=useState(false);
  const [result,setResult]=useState<SlackInstallResult | null>(null);
  const currentAttempt=useRef(0);
  useEffect(()=>()=>{currentAttempt.current+=1;},[]);
  const install=async()=>{
    if(busy || !organization || !isHostedEntry()) return;
    const selectedOrganization=organization.id;
    const attempt=++currentAttempt.current;
    setBusy(true);setResult(null);
    const next=await startSlackInstallation(selectedOrganization,window.location.origin,getToken)
      .catch((error: unknown): SlackInstallResult=>{
        console.error('Slack installation could not start',error instanceof Error ? error.name : 'UnknownError');
        return {status:'unavailable'};
      }).finally(()=>{
        if(attempt===currentAttempt.current) setBusy(false);
      });
    if(attempt!==currentAttempt.current) return;
    if(next.status==='ready') {window.location.assign(next.url);return;}
    setResult(next);
  };
  return <>
    {!isLoaded ? <p role="status">Checking your Matrix account…</p> : !isSignedIn ? <SignIn
      routing="hash"
      forceRedirectUrl={SLACK_INSTALL_PATH}
      fallbackRedirectUrl={SLACK_INSTALL_PATH}
      signUpUrl={`/sign-up?redirect_url=${encodeURIComponent(SLACK_INSTALL_PATH)}`}
    />
      : !organizationLoaded ? <p role="status">Loading your organizations…</p>
      : <><h2 className="text-xl font-semibold">Connect your workspace</h2>
        <p className="text-sm leading-6" style={{color:palette.subtle}}>Choose the organization whose administrator account will manage this connection.</p>
        <OrganizationSwitcher hidePersonal afterSelectOrganizationUrl={SLACK_INSTALL_PATH} afterCreateOrganizationUrl={SLACK_INSTALL_PATH} />
        <p className="text-sm">{organization ? organization.name : messages.organization_required}</p>
        {result && result.status!=='ready' && <p role="alert" className="text-sm leading-6">{messages[result.status]}</p>}
        <AddToSlack onClick={()=>void install()} busy={busy} disabled={!organization} />
        <p className="text-xs leading-5" style={{color:palette.subtle}}>Installation needs Matrix organization administrator access and permission to add apps to your Slack workspace. Installing does not connect everyone’s personal account.</p>
      </>}
  </>;
}

export function SlackInstallation({shared}:{shared?:SlackSharedBrowserConfig|null} = {}) {
  // The shell upstream sees /slack/install even on /vm/... . Wait for the
  // browser path before mounting any sign-in, organization or OAuth controls.
  const entry = useSyncExternalStore(subscribe, installEntry, () => null);
  return <AuthLayout featureContent={<div className="space-y-5">
    <p className="text-sm font-semibold uppercase tracking-widest" style={{color:palette.ember}}>Slack + Matrix</p>
    <h1 className="text-4xl font-semibold tracking-tight sm:text-5xl">Your Matrix.<br />Now in Slack.</h1>
    {entry === 'hosted' && <><p className="max-w-lg leading-7" style={{color:palette.subtle}}>Bring your personal assistant and your team’s shared knowledge into the conversations you already have.</p>
    <ol className="space-y-3 text-sm leading-6" style={{color:palette.subtle}}>
      <li>1. Sign in and choose your Matrix organization.</li>
      <li>2. Add Matrix to your Slack workspace.</li>
      <li>3. Send <strong>connect</strong> to Matrix in Slack to link your own assistant.</li>
    </ol></>}
  </div>} formContent={<div className="space-y-5">
    {entry === null ? <p role="status">Checking installation…</p>
      : entry === 'hosted' ? <HostedInstallation />
      : entry === 'preview' ? <PreviewInstallation shared={shared} />
      : <UnavailablePreview />}
  </div>} />;
}
