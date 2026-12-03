import type { WaitForEmailOptions, WaitForOtpOptions } from './index.d.ts';

export interface ReceiveOtpMatcherOptions extends Partial<WaitForOtpOptions> {
  expected?: string | RegExp;
  code?: string | RegExp;
  match?: string | RegExp;
}

export interface ReceiveMagicLinkMatcherOptions extends Partial<WaitForEmailOptions> {
  expected?: string | RegExp;
  url?: string | RegExp;
  link?: string | RegExp;
  match?: string | RegExp;
}

export interface MatcherResult {
  pass: boolean;
  message: () => string;
}

export interface MailGateMatchers<R = unknown> {
  toReceiveOtp(
    emailOrOptions?: string | ReceiveOtpMatcherOptions,
    options?: Omit<ReceiveOtpMatcherOptions, 'email'>
  ): Promise<R>;
  toReceiveMagicLink(
    emailOrOptions?: string | ReceiveMagicLinkMatcherOptions,
    options?: Omit<ReceiveMagicLinkMatcherOptions, 'email'>
  ): Promise<R>;
}

export const mailgateMatchers: {
  toReceiveOtp(
    received: unknown,
    emailOrOptions?: string | ReceiveOtpMatcherOptions,
    options?: Omit<ReceiveOtpMatcherOptions, 'email'>
  ): Promise<MatcherResult>;
  toReceiveMagicLink(
    received: unknown,
    emailOrOptions?: string | ReceiveMagicLinkMatcherOptions,
    options?: Omit<ReceiveMagicLinkMatcherOptions, 'email'>
  ): Promise<MatcherResult>;
};
