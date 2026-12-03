import { z } from 'zod/v4';

/** Clerk user id as accepted by account deletion and the onboarding guardian. */
export const AccountOwnerIdSchema = z.string().regex(/^user_[A-Za-z0-9_-]{1,150}$/);
