import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { DatabaseService } from '../../database/database.service';
import { MassMailerService } from '../mass-mailer.service';
import { AnyCredential } from '../interfaces/mass-mailer.interfaces';

@Injectable()
export class EmailQueueProcessor implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(EmailQueueProcessor.name);
  private timer: NodeJS.Timeout | null = null;
  private isProcessing = false;

  constructor(
    private readonly db: DatabaseService,
    private readonly mailerService: MassMailerService
  ) {}

  onModuleInit() {
    this.logger.log('Starting background database-backed email queue scheduler (5s intervals)...');
    this.timer = setInterval(() => this.processQueue(), 5000);
  }

  onModuleDestroy() {
    this.logger.log('Shutting down background email queue scheduler...');
    if (this.timer) {
      clearInterval(this.timer);
    }
  }

  async processQueue() {
    // Prevent overlapping execution loops
    if (this.isProcessing) {
      return;
    }
    this.isProcessing = true;

    try {
      // 1. Identify all unique senders with outstanding pending/failed emails in the queue
      const activeSendersRes = await this.db.query(`
        SELECT DISTINCT sender_user_id 
        FROM email_queue 
        WHERE status IN ('pending', 'failed') AND attempts < 3
      `);

      if (activeSendersRes.rows.length === 0) {
        this.isProcessing = false;
        return;
      }

      for (const row of activeSendersRes.rows) {
        const senderId = row.sender_user_id;
        await this.processSenderEmails(senderId);
      }
    } catch (err) {
      this.logger.error(`Error in queue processing cycle: ${err.message}`, err.stack);
    } finally {
      this.isProcessing = false;
    }
  }

  private async processSenderEmails(senderId: string) {
    try {
      // 1. Get sender credentials
      let cred: AnyCredential | null = null;

      // Check OAuth credentials first
      const oauthRes = await this.db.query(
        `SELECT user_id, provider, email, access_token, refresh_token, expires_at 
         FROM user_oauth_credentials 
         WHERE user_id = $1 LIMIT 1`,
        [senderId]
      );

      if (oauthRes.rows.length > 0) {
        cred = {
          userId: oauthRes.rows[0].user_id,
          provider: oauthRes.rows[0].provider,
          email: oauthRes.rows[0].email,
          accessToken: oauthRes.rows[0].access_token,
          refreshToken: oauthRes.rows[0].refresh_token,
          expiresAt: parseFloat(oauthRes.rows[0].expires_at),
        };
      } else {
        // Fallback to SMTP credentials
        const smtpRes = await this.db.query(
          `SELECT user_id, provider, email, host, port, username, password, secure
           FROM user_smtp_credentials 
           WHERE user_id = $1 LIMIT 1`,
          [senderId]
        );

        if (smtpRes.rows.length > 0) {
          cred = {
            userId: smtpRes.rows[0].user_id,
            provider: 'smtp',
            email: smtpRes.rows[0].email,
            host: smtpRes.rows[0].host,
            port: smtpRes.rows[0].port,
            username: smtpRes.rows[0].username,
            password: smtpRes.rows[0].password,
            secure: smtpRes.rows[0].secure,
          };
        }
      }

      if (!cred) {
        this.logger.warn(`Email jobs pending for '${senderId}', but credentials do not exist. Skipping.`);
        return;
      }

      // 2. Fetch Daily Quota Sent counts (24 hours)
      const dailyCountRes = await this.db.query(
        `SELECT COUNT(*)::int as count 
         FROM sent_emails 
         WHERE user_id = $1 AND status = 'sent' AND sent_at >= NOW() - INTERVAL '1 day'`,
        [senderId]
      );
      const dailySent = dailyCountRes.rows[0].count;
      const dailyLimit = 2000;
      const dailyRemaining = Math.max(0, dailyLimit - dailySent);

      if (dailyRemaining <= 0) {
        this.logger.warn(`User '${senderId}' has reached their daily sending limit (${dailySent}/${dailyLimit}). Skipping queue.`);
        return;
      }

      // 3. Fetch Minute Rate limits (60 seconds)
      const minuteCountRes = await this.db.query(
        `SELECT COUNT(*)::int as count 
         FROM sent_emails 
         WHERE user_id = $1 AND status = 'sent' AND sent_at >= NOW() - INTERVAL '1 minute'`,
        [senderId]
      );
      const minuteSent = minuteCountRes.rows[0].count;
      const minuteLimit = cred.provider === 'google' ? 60 : 30;
      const minuteRemaining = Math.max(0, minuteLimit - minuteSent);

      if (minuteRemaining <= 0) {
        this.logger.debug(`User '${senderId}' hit minute rate limits (${minuteSent}/${minuteLimit}). Throttling sends.`);
        return;
      }

      // 4. Determine batch size allowed in this run
      const batchSize = Math.min(dailyRemaining, minuteRemaining, 10); // Batch maximum 10 at a time to prevent timeout

      if (batchSize <= 0) {
        return;
      }

      // 5. Fetch pending email tasks for this sender
      const pendingJobsRes = await this.db.query(
        `SELECT id, recipient_email, subject, html_content, attempts
         FROM email_queue
         WHERE sender_user_id = $1 AND status IN ('pending', 'failed') AND attempts < 3
         ORDER BY scheduled_at ASC
         LIMIT $2`,
        [senderId, batchSize]
      );

      if (pendingJobsRes.rows.length === 0) {
        return;
      }

      this.logger.log(`Processing batch of ${pendingJobsRes.rows.length} emails for sender: ${senderId}`);

      const jobs = pendingJobsRes.rows;

      // Lock jobs to 'sending' status to prevent overlap
      const jobIds = jobs.map((j) => j.id);
      await this.db.query(
        `UPDATE email_queue 
         SET status = 'sending', attempts = attempts + 1 
         WHERE id = ANY($1)`,
        [jobIds]
      );

      // 6. Concurrently dispatch emails in the batch
      await Promise.all(
        jobs.map(async (job) => {
          try {
            // Trigger SMTP dynamic API dispatch
            const messageId = await this.mailerService.sendEmailDirect(
              cred,
              job.recipient_email,
              job.subject,
              job.html_content
            );

            // Update queue to 'sent'
            await this.db.query(
              `UPDATE email_queue 
               SET status = 'sent', processed_at = NOW() 
               WHERE id = $1`,
              [job.id]
            );

            // Audit record log
            await this.db.query(
              `INSERT INTO sent_emails (user_id, recipient_email, provider, status)
               VALUES ($1, $2, $3, 'sent')`,
              [senderId, job.recipient_email, cred.provider]
            );
          } catch (error) {
            this.logger.error(`Error sending email ID=${job.id} to ${job.recipient_email}: ${error.message}`);

            // Log fail in audit table
            await this.db.query(
              `INSERT INTO sent_emails (user_id, recipient_email, provider, status)
               VALUES ($1, $2, $3, 'failed')`,
              [senderId, job.recipient_email, cred.provider]
            );

            const isRetryAllowed = job.attempts + 1 < 3;
            const newStatus = isRetryAllowed ? 'failed' : 'failed'; // Keep as failed but block if attempts >= 3

            await this.db.query(
              `UPDATE email_queue 
               SET status = $2, error_message = $3, processed_at = NOW() 
               WHERE id = $1`,
              [job.id, newStatus, error.message]
            );
          }
        })
      );
    } catch (err) {
      this.logger.error(`Failed to process emails for sender '${senderId}': ${err.message}`, err.stack);
    }
  }
}
