import type {
  LatestOtpResponse,
  MailGateClient,
  WaitForEmailOptions,
  WaitForOtpOptions,
} from './index.d.ts';

export interface PuppeteerPageLike {
  waitForSelector?(selector: string): Promise<unknown>;
  type?(selector: string, text: string): Promise<void>;
  fill?(selector: string, text: string): Promise<void>;
}

export interface PuppeteerWaitForOtpOptions extends WaitForOtpOptions {
  client?: MailGateClient;
  baseUrl?: string;
  adminToken?: string;
}

export interface PuppeteerWaitForMagicLinkOptions extends WaitForEmailOptions {
  client?: MailGateClient;
  baseUrl?: string;
  adminToken?: string;
}

export type OtpResultWithCode = LatestOtpResponse & { found: true; otpCode: string };

export interface PuppeteerInboxHelper {
  readonly client: MailGateClient;
  readonly startedAt: Date;
  waitForOtp(opts?: Partial<WaitForOtpOptions>): Promise<OtpResultWithCode>;
  waitForMagicLink(opts?: Partial<WaitForEmailOptions>): Promise<string>;
  fillOtp(
    page: PuppeteerPageLike,
    selector: string,
    opts?: Partial<WaitForOtpOptions>
  ): Promise<OtpResultWithCode>;
  waitForOtpAndFill(
    page: PuppeteerPageLike,
    selector: string,
    opts?: Partial<WaitForOtpOptions>
  ): Promise<OtpResultWithCode>;
}

export function waitForOtp(opts: PuppeteerWaitForOtpOptions): Promise<OtpResultWithCode>;

export function waitForMagicLink(opts: PuppeteerWaitForMagicLinkOptions): Promise<string>;

export function fillOtp(
  page: PuppeteerPageLike,
  selector: string,
  opts: PuppeteerWaitForOtpOptions
): Promise<OtpResultWithCode>;

export const waitForOtpAndFill: typeof fillOtp;

export function createPuppeteerInbox(
  client: MailGateClient,
  defaults?: { defaultEmail?: string; defaultPassword?: string; startedAt?: Date }
): PuppeteerInboxHelper;
