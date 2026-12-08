/** `@matrix-os/ui/growth`: Studio v2 WS-16 launch and growth surfaces (spec 2793). */
export { WaitlistCard, type WaitlistCardProps } from "./WaitlistCard.js";
export { createGrowthClient, GrowthClientError, type GrowthClient, type GrowthClientOptions } from "./growth-client.js";
export { deriveWaitlistView, type WaitlistView } from "./waitlist-view.js";
export { ClaimHoldCard, type ClaimHoldCardProps } from "./ClaimHoldCard.js";
export { ActivationCelebration, type ActivationCelebrationProps } from "./ActivationCelebration.js";
export { deriveCelebration, formatDuration, type CelebrationView } from "./celebration.js";
export { createGatewayGrowthClient, type GatewayGrowthClient } from "./growth-client.js";
export { registerGrowthStudioSurfaces } from "./studio-registrations.js";
export { FirstAgentCard, type FirstAgentCardProps } from "./FirstAgentCard.js";
export { CreditNotices, type CreditNoticesProps } from "./CreditNotices.js";
export { deriveCreditBanner, describeReset, formatUsd, isDailyLimitReached, lowCreditThreshold } from "./credit.js";
export { RunShareDialog, type RunShareDialogProps } from "./RunShareDialog.js";
export { ReferralRow, type ReferralRowProps } from "./ReferralRow.js";
export { attachReferralFromFirstTouch } from "./referral-attach.js";
export { useGrowthEnabled } from "./use-growth-enabled.js";
export { GmailLimitedBeta, type GmailLimitedBetaProps } from "./GmailLimitedBeta.js";
export { GmailConnectCard, type GmailConnectCardProps } from "./GmailConnectCard.js";
export { InboxSummaryCard, type InboxSummaryCardProps } from "./InboxSummaryCard.js";
