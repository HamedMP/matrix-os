import type { Metadata } from 'next';
import { connection } from 'next/server';
import { SelfHostedUnavailable } from '@/components/auth/SelfHostedUnavailable';
import { sharedBrowserConfig } from '@/lib/slack-dev-oauth';
import { SlackInstallation } from '@/components/auth/SlackInstallation';

export const metadata: Metadata = { title: 'Add Matrix to Slack | Matrix OS', referrer: 'no-referrer', robots: { index: false, follow: false } };
export default async function SlackInstallPage() {
  // The shell bundle can run behind either the hosted app or a self-hosted runtime.
  await connection();
  if (process.env.MATRIX_SELF_HOSTED === '1') return <SelfHostedUnavailable feature="Slack installation" />;
  const raw = process.env.MATRIX_SLACK_SHARED_PREVIEW;
  if (raw === undefined) return <SlackInstallation />;
  try {
    const shared = sharedBrowserConfig(JSON.parse(raw), process.env.MATRIX_HANDLE);
    return <SlackInstallation shared={shared} />;
  } catch (error: unknown) {
    if (!(error instanceof SyntaxError)) throw error;
    return <SlackInstallation shared={null} />;
  }
}
