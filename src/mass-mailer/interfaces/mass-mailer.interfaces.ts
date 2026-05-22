export interface OAuthCredential {
  userId: string;
  provider: 'google' | 'microsoft';
  email: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number; // Unix timestamp in seconds
}

export interface SmtpCredential {
  userId: string;
  provider: 'smtp';
  email: string;
  host: string;
  port: number;
  username: string;
  password?: string;
  secure: boolean;
}

export type AnyCredential = OAuthCredential | SmtpCredential;

export interface SentEmailLog {
  id?: string;
  userId: string;
  recipientEmail: string;
  provider: 'google' | 'microsoft';
  status: 'sent' | 'failed';
  sentAt?: Date;
}

export interface QueueJob {
  id?: number;
  senderUserId: string;
  recipientEmail: string;
  subject: string;
  htmlContent: string;
  status: 'pending' | 'sending' | 'sent' | 'failed';
  attempts: number;
  errorMessage?: string;
  scheduledAt?: Date;
  processedAt?: Date;
}

export interface RateLimitCheck {
  allowed: boolean;
  reason?: string;
  sentToday?: number;
  sentThisMinute?: number;
}
