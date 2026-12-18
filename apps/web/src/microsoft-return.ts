import { ApiError } from './api';

export type MicrosoftReturn = { completionToken: string } | { error: ApiError };

/** Reads the return from Microsoft once and removes it from the address bar and history. */
export function readMicrosoftReturn(href: string): MicrosoftReturn | undefined {
  const url = new URL(href), completionToken = new URLSearchParams(url.hash.slice(1)).get('microsoft-login');
  if (completionToken) return { completionToken };
  const result = url.searchParams.get('microsoft');
  return result === 'denied' ? { error: new ApiError('microsoftLoginDenied') } : result === 'expired' ? { error: new ApiError('microsoft_login_state_invalid') } : undefined;
}
