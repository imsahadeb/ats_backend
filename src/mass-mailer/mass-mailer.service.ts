import { Injectable, Logger, OnModuleInit, HttpException, HttpStatus } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { OAuthCredential, AnyCredential, SentEmailLog, QueueJob } from './interfaces/mass-mailer.interfaces';
import { CreateCredentialDto } from './dtos/create-credential.dto';
import nodemailer from 'nodemailer';

@Injectable()
export class MassMailerService implements OnModuleInit {
  private readonly logger = new Logger(MassMailerService.name);

  constructor(private readonly db: DatabaseService) {}

  async onModuleInit() {
    this.logger.log('MassMailerModule initializing: Auto-provisioning PostgreSQL schemas...');
    try {
      // 1. Create user_oauth_credentials table
      await this.db.query(`
        CREATE TABLE IF NOT EXISTS user_oauth_credentials (
            user_id VARCHAR(255) PRIMARY KEY,
            provider VARCHAR(50) NOT NULL,
            email VARCHAR(255) NOT NULL,
            access_token TEXT NOT NULL,
            refresh_token TEXT NOT NULL,
            expires_at NUMERIC NOT NULL,
            updated_at TIMESTAMP DEFAULT NOW()
        );
      `);

      // 2. Create sent_emails table
      await this.db.query(`
        CREATE TABLE IF NOT EXISTS sent_emails (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            user_id VARCHAR(255) NOT NULL,
            recipient_email VARCHAR(255) NOT NULL,
            provider VARCHAR(50) NOT NULL,
            status VARCHAR(50) NOT NULL,
            sent_at TIMESTAMP DEFAULT NOW()
        );
      `);
      await this.db.query(`
        CREATE INDEX IF NOT EXISTS idx_sent_emails_user_time ON sent_emails(user_id, sent_at);
      `);

      // 2.5 Create user_smtp_credentials table
      await this.db.query(`
        CREATE TABLE IF NOT EXISTS user_smtp_credentials (
            user_id VARCHAR(255) PRIMARY KEY,
            provider VARCHAR(50) DEFAULT 'smtp',
            email VARCHAR(255) NOT NULL,
            host VARCHAR(255) NOT NULL,
            port INT NOT NULL,
            username VARCHAR(255) NOT NULL,
            password TEXT NOT NULL,
            secure BOOLEAN DEFAULT true,
            updated_at TIMESTAMP DEFAULT NOW()
        );
      `);

      // 3. Create email_queue table
      await this.db.query(`
        CREATE TABLE IF NOT EXISTS email_queue (
            id SERIAL PRIMARY KEY,
            sender_user_id VARCHAR(255) NOT NULL,
            recipient_email VARCHAR(255) NOT NULL,
            subject VARCHAR(255) NOT NULL,
            html_content TEXT NOT NULL,
            status VARCHAR(50) DEFAULT 'pending',
            attempts INT DEFAULT 0,
            error_message TEXT,
            scheduled_at TIMESTAMP DEFAULT NOW(),
            processed_at TIMESTAMP
        );
      `);
      await this.db.query(`
        CREATE INDEX IF NOT EXISTS idx_email_queue_status_sched ON email_queue(status, scheduled_at);
      `);

      this.logger.log('MassMailer database tables and indexes initialized successfully.');
    } catch (err) {
      this.logger.error(`Failed to auto-provision MassMailer tables: ${err.message}`, err.stack);
    }
  }

  // ------------------ OAUTH LOGIC ------------------

  getGoogleAuthUrl(): string {
    const clientId = process.env.GOOGLE_CLIENT_ID;
    const baseUrl = process.env.BASE_URL || 'http://localhost:5000';
    return (
      `https://accounts.google.com/o/oauth2/v2/auth` +
      `?client_id=${clientId}` +
      `&redirect_uri=${baseUrl}/api/v1/auth/callback` +
      `&response_type=code` +
      `&scope=openid%20email%20https://www.googleapis.com/auth/gmail.send` +
      `&access_type=offline` +
      `&prompt=consent`
    );
  }

  getMicrosoftAuthUrl(): string {
    const clientId = process.env.MICROSOFT_CLIENT_ID;
    const baseUrl = process.env.BASE_URL || 'http://localhost:5000';
    return (
      `https://login.microsoftonline.com/common/oauth2/v2.0/authorize` +
      `?client_id=${clientId}` +
      `&redirect_uri=${baseUrl}/api/v1/auth/callback/microsoft` +
      `&response_type=code` +
      `&scope=openid%20email%20profile%20offline_access%20User.Read%20https://graph.microsoft.com/Mail.Send` +
      `&response_mode=query`
    );
  }

  async handleGoogleCallback(code: string): Promise<string> {
    const baseUrl = process.env.BASE_URL || 'http://localhost:5000';
    const payload = {
      code,
      client_id: process.env.GOOGLE_CLIENT_ID || '',
      client_secret: process.env.GOOGLE_CLIENT_SECRET || '',
      redirect_uri: `${baseUrl}/api/v1/auth/callback`,
      grant_type: 'authorization_code',
    };

    try {
      const tokenResp = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(payload),
      });

      if (!tokenResp.ok) {
        const errorText = await tokenResp.text();
        throw new Error(`Google token exchange failed: ${errorText}`);
      }

      const tokens = await tokenResp.json() as any;
      const accessToken = tokens.access_token;
      const refreshToken = tokens.refresh_token;
      const expiresIn = tokens.expires_in || 3600;

      // Query user info
      const userInfoResp = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
        headers: { Authorization: `Bearer ${accessToken}` },
      });

      if (!userInfoResp.ok) {
        throw new Error('Failed to query user profile details from Google.');
      }

      const userProfile = await userInfoResp.json() as any;
      const email = userProfile.email;
      const userId = email; // Use email as unique identifier

      const expiresAt = Math.floor(Date.now() / 1000) + expiresIn;

      await this.saveOrUpdateCredentials({
        userId,
        provider: 'google',
        email,
        accessToken,
        refreshToken: refreshToken || 'dummy-refresh-token',
        expiresIn,
      });

      this.logger.log(`Successfully synced Google account: ${email}`);
      return email;
    } catch (err) {
      this.logger.error(`Google callback logic error: ${err.message}`, err.stack);
      throw new HttpException(err.message, HttpStatus.BAD_REQUEST);
    }
  }

  async handleMicrosoftCallback(code: string): Promise<string> {
    const baseUrl = process.env.BASE_URL || 'http://localhost:5000';
    const payload = {
      client_id: process.env.MICROSOFT_CLIENT_ID || '',
      client_secret: process.env.MICROSOFT_CLIENT_SECRET || '',
      code,
      redirect_uri: `${baseUrl}/api/v1/auth/callback/microsoft`,
      grant_type: 'authorization_code',
    };

    try {
      const tokenResp = await fetch('https://login.microsoftonline.com/common/oauth2/v2.0/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(payload),
      });

      if (!tokenResp.ok) {
        const errorText = await tokenResp.text();
        throw new Error(`Microsoft token exchange failed: ${errorText}`);
      }

      const tokens = await tokenResp.json() as any;
      const accessToken = tokens.access_token;
      const refreshToken = tokens.refresh_token;
      const expiresIn = tokens.expires_in || 3600;

      // Fetch user info from Microsoft Graph /me
      const userInfoResp = await fetch('https://graph.microsoft.com/v1.0/me', {
        headers: { Authorization: `Bearer ${accessToken}` },
      });

      if (!userInfoResp.ok) {
        throw new Error('Failed to query user profile details from Microsoft Graph.');
      }

      const userProfile = await userInfoResp.json() as any;
      const email = userProfile.mail || userProfile.userPrincipalName;
      const userId = email;

      const expiresAt = Math.floor(Date.now() / 1000) + expiresIn;

      await this.saveOrUpdateCredentials({
        userId,
        provider: 'microsoft',
        email,
        accessToken,
        refreshToken: refreshToken || 'dummy-refresh-token',
        expiresIn,
      });

      this.logger.log(`Successfully synced Microsoft account: ${email}`);
      return email;
    } catch (err) {
      this.logger.error(`Microsoft callback logic error: ${err.message}`, err.stack);
      throw new HttpException(err.message, HttpStatus.BAD_REQUEST);
    }
  }

  async saveOrUpdateCredentials(dto: CreateCredentialDto): Promise<void> {
    const expiresAt = Math.floor(Date.now() / 1000) + dto.expiresIn;
    
    // Attempt upsert
    const existing = await this.db.query(
      'SELECT user_id, refresh_token FROM user_oauth_credentials WHERE user_id = $1',
      [dto.userId]
    );

    if (existing.rows.length > 0) {
      // Retain the existing refresh token if the provider didn't return a new one
      const finalRefreshToken = dto.refreshToken !== 'dummy-refresh-token' 
        ? dto.refreshToken 
        : existing.rows[0].refresh_token;

      await this.db.query(
        `UPDATE user_oauth_credentials 
         SET provider = $2, email = $3, access_token = $4, refresh_token = $5, expires_at = $6, updated_at = NOW() 
         WHERE user_id = $1`,
        [dto.userId, dto.provider, dto.email, dto.accessToken, finalRefreshToken, expiresAt]
      );
      this.logger.log(`Updated active credentials for user: ${dto.userId}`);
    } else {
      await this.db.query(
        `INSERT INTO user_oauth_credentials (user_id, provider, email, access_token, refresh_token, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [dto.userId, dto.provider, dto.email, dto.accessToken, dto.refreshToken, expiresAt]
      );
      this.logger.log(`Created new credentials record for user: ${dto.userId}`);
    }
  }

  async saveSmtpCredentials(dto: any) {
    await this.db.query(
      `INSERT INTO user_smtp_credentials (user_id, provider, email, host, port, username, password, secure, updated_at)
       VALUES ($1, 'smtp', $2, $3, $4, $5, $6, $7, NOW())
       ON CONFLICT (user_id) 
       DO UPDATE SET 
          email = EXCLUDED.email,
          host = EXCLUDED.host,
          port = EXCLUDED.port,
          username = EXCLUDED.username,
          password = EXCLUDED.password,
          secure = EXCLUDED.secure,
          updated_at = NOW()`,
      [dto.email, dto.email, dto.host, dto.port, dto.username, dto.password, dto.secure]
    );
  }

  // ------------------ DYNAMIC TOKEN REFRESH ------------------

  async refreshUserToken(credential: OAuthCredential): Promise<string> {
    const currentTime = Math.floor(Date.now() / 1000);
    // If token is still valid for > 5 minutes, return existing access token
    if (currentTime + 300 < credential.expiresAt) {
      return credential.accessToken;
    }

    this.logger.log(`Refreshing expired OAuth token for user '${credential.userId}' (${credential.provider})`);

    let url = '';
    let payload: any = {};

    if (credential.provider === 'google') {
      url = 'https://oauth2.googleapis.com/token';
      payload = {
        client_id: process.env.GOOGLE_CLIENT_ID || '',
        client_secret: process.env.GOOGLE_CLIENT_SECRET || '',
        refresh_token: credential.refreshToken,
        grant_type: 'refresh_token',
      };
    } else if (credential.provider === 'microsoft') {
      url = 'https://login.microsoftonline.com/common/oauth2/v2.0/token';
      payload = {
        client_id: process.env.MICROSOFT_CLIENT_ID || '',
        client_secret: process.env.MICROSOFT_CLIENT_SECRET || '',
        refresh_token: credential.refreshToken,
        grant_type: 'refresh_token',
        scope: 'offline_access https://graph.microsoft.com/Mail.Send',
      };
    } else {
      throw new Error(`Unsupported OAuth provider: ${credential.provider}`);
    }

    try {
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(payload),
      });

      if (!resp.ok) {
        const errText = await resp.text();
        throw new Error(`Refresh endpoint failed: ${errText}`);
      }

      const data = await resp.json() as any;
      const newAccessToken = data.access_token;
      const newRefreshToken = data.refresh_token || credential.refreshToken;
      const expiresIn = data.expires_in || 3600;
      const newExpiresAt = Math.floor(Date.now() / 1000) + expiresIn;

      await this.db.query(
        `UPDATE user_oauth_credentials 
         SET access_token = $2, refresh_token = $3, expires_at = $4, updated_at = NOW() 
         WHERE user_id = $1`,
        [credential.userId, newAccessToken, newRefreshToken, newExpiresAt]
      );

      this.logger.log(`Successfully refreshed dynamic token for user '${credential.userId}'`);
      return newAccessToken;
    } catch (err) {
      this.logger.error(`Failed to execute OAuth token refresh for user '${credential.userId}': ${err.message}`, err.stack);
      throw err;
    }
  }

  // ------------------ DIRECT MAIL DISPATCH ------------------

  async sendEmailDirect(
    credential: AnyCredential,
    toEmail: string,
    subject: string,
    htmlContent: string
  ): Promise<string> {
    if (credential.provider === 'smtp') {
      return this.sendSmtpEmail(credential as any, toEmail, subject, htmlContent);
    }

    const oauthCred = credential as OAuthCredential;
    const accessToken = await this.refreshUserToken(oauthCred);

    if (oauthCred.provider === 'google') {
      return this.sendGmail(accessToken, oauthCred.email, toEmail, subject, htmlContent);
    } else {
      return this.sendMicrosoftOutlook(accessToken, oauthCred.email, toEmail, subject, htmlContent);
    }
  }

  private async sendSmtpEmail(
    cred: any, // SmtpCredential
    toEmail: string,
    subject: string,
    htmlContent: string
  ): Promise<string> {
    const transporter = nodemailer.createTransport({
      host: cred.host,
      port: cred.port,
      secure: cred.secure,
      auth: {
        user: cred.username,
        pass: cred.password,
      },
    });

    const info = await transporter.sendMail({
      from: `"${cred.email}" <${cred.email}>`,
      to: toEmail,
      subject: subject,
      html: htmlContent,
    });

    return info.messageId || 'smtp-sent';
  }

  private async sendGmail(
    accessToken: string,
    fromEmail: string,
    toEmail: string,
    subject: string,
    htmlContent: string
  ): Promise<string> {
    const mailHeader = [
      `From: <${fromEmail}>`,
      `To: <${toEmail}>`,
      `Subject: ${subject}`,
      'MIME-Version: 1.0',
      'Content-Type: text/html; charset=utf-8',
      '',
      htmlContent,
    ].join('\r\n');

    // Base64Url encode standard string helper
    const raw = Buffer.from(mailHeader, 'utf-8')
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');

    const url = 'https://www.googleapis.com/gmail/v1/users/me/messages/send';
    const resp = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ raw }),
    });

    if (!resp.ok) {
      const errText = await resp.text();
      if (resp.status === 429) {
        throw new Error('RATE_LIMIT_429: Google API rate limit exceeded.');
      }
      throw new Error(`Gmail API execution failed: ${errText}`);
    }

    const data = await resp.json() as any;
    const msgId = data.id || 'gmail-success';
    this.logger.log(`MIME Email successfully dispatched via Google Gmail. MessageId: ${msgId}`);
    return msgId;
  }

  private async sendMicrosoftOutlook(
    accessToken: string,
    fromEmail: string,
    toEmail: string,
    subject: string,
    htmlContent: string
  ): Promise<string> {
    const url = 'https://graph.microsoft.com/v1.0/me/sendMail';
    const payload = {
      message: {
        subject,
        body: {
          contentType: 'HTML',
          content: htmlContent,
        },
        toRecipients: [
          {
            emailAddress: {
              address: toEmail,
            },
          },
        ],
        from: {
          emailAddress: {
            address: fromEmail,
          },
        },
      },
      saveToSentItems: 'true',
    };

    const resp = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    if (resp.status !== 200 && resp.status !== 202) {
      const errText = await resp.text();
      if (resp.status === 429) {
        throw new Error('RATE_LIMIT_429: Microsoft Graph API rate limit exceeded.');
      }
      throw new Error(`Microsoft Graph API sending failed: ${errText}`);
    }

    const clientReqId = resp.headers.get('client-request-id') || 'ms-success';
    const messageId = `msg-graph-${clientReqId}`;
    this.logger.log(`MIME Email successfully dispatched via MS Graph. MessageId: ${messageId}`);
    return messageId;
  }

  // ------------------ QUEUE OPERATIONS ------------------

  async enqueueEmail(senderUserId: string, recipientEmail: string, subject: string, htmlContent: string): Promise<number> {
    // 1. First, check if credentials exist
    const cred = await this.db.query('SELECT 1 FROM user_oauth_credentials WHERE user_id = $1', [senderUserId]);
    if (cred.rows.length === 0) {
      throw new HttpException(
        `OAuth credentials not found for recruiter user: '${senderUserId}'. Please sync account first.`,
        HttpStatus.NOT_FOUND
      );
    }

    const res = await this.db.query(
      `INSERT INTO email_queue (sender_user_id, recipient_email, subject, html_content, status)
       VALUES ($1, $2, $3, $4, 'pending')
       RETURNING id`,
      [senderUserId, recipientEmail, subject, htmlContent]
    );

    const jobId = res.rows[0].id;
    this.logger.debug(`Enqueued new email job ID=${jobId} for sender: ${senderUserId}`);
    return jobId;
  }

  async getEmailLogs(limit = 50): Promise<SentEmailLog[]> {
    const res = await this.db.query(
      `SELECT id, user_id, recipient_email, provider, status, sent_at
       FROM sent_emails
       ORDER BY sent_at DESC
       LIMIT $1`,
      [limit]
    );

    return res.rows.map((row: any) => ({
      id: row.id,
      userId: row.user_id,
      recipientEmail: row.recipient_email,
      provider: row.provider,
      status: row.status,
      sentAt: row.sent_at,
    }));
  }
}
