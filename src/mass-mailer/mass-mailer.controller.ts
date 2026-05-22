import { Controller, Get, Post, Body, Query, Res, HttpCode, HttpStatus, HttpException } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiQuery } from '@nestjs/swagger';
import { Response } from 'express';
import { MassMailerService } from './mass-mailer.service';
import { CreateCredentialDto } from './dtos/create-credential.dto';
import { SendEmailDto, SendBatchEmailDto } from './dtos/send-email.dto';
import { SentEmailLog } from './interfaces/mass-mailer.interfaces';

@ApiTags('MassMailer SSO & Queue')
@Controller()
export class MassMailerController {
  constructor(private readonly mailerService: MassMailerService) {}

  // ------------------ OAUTH FLOW ENDPOINTS ------------------

  @Get('api/v1/auth/login/google')
  @ApiOperation({
    summary: 'Initiate Google OAuth Consent Redirect',
    description: 'Redirects recruiter to the Google Account permission consent page to grant Gmail scopes.',
  })
  loginGoogle(@Res() res: any) {
    const authUrl = this.mailerService.getGoogleAuthUrl();
    return res.redirect(authUrl);
  }

  @Get('api/v1/auth/callback')
  @ApiOperation({
    summary: 'Google OAuth Redirect Callback Handler',
    description: 'Intercepts authorization code from Google, exchanges it for persistent tokens, and redirects back to Next.js.',
  })
  @ApiQuery({ name: 'code', description: 'The Google authorization code string', type: String })
  async authCallbackGoogle(@Query('code') code: string, @Res() res: any) {
    try {
      const email = await this.mailerService.handleGoogleCallback(code);
      // Redirect back to Next.js frontend (port 3000 in dev) with success metadata
      const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
      return res.redirect(`${frontendUrl}/en/mass-mail-test?auth_success=true&email=${email}&user_id=${email}&provider=google`);
    } catch (err) {
      const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
      return res.redirect(`${frontendUrl}/en/mass-mail-test?auth_error=${encodeURIComponent(err.message)}`);
    }
  }

  @Get('api/v1/auth/login/microsoft')
  @ApiOperation({
    summary: 'Initiate Microsoft OAuth Consent Redirect',
    description: 'Redirects recruiter to Microsoft Entra ID (Azure AD) work/school sign-in gateway.',
  })
  loginMicrosoft(@Res() res: any) {
    const authUrl = this.mailerService.getMicrosoftAuthUrl();
    return res.redirect(authUrl);
  }

  @Get('api/v1/auth/callback/microsoft')
  @ApiOperation({
    summary: 'Microsoft OAuth Callback Handler',
    description: 'Processes Microsoft Authorization code, exchanges it for Graph API tokens, and redirects back to Next.js.',
  })
  @ApiQuery({ name: 'code', description: 'The Microsoft Graph authorization code string', type: String })
  async authCallbackMicrosoft(@Query('code') code: string, @Res() res: any) {
    try {
      const email = await this.mailerService.handleMicrosoftCallback(code);
      // Redirect back to Next.js frontend (port 3000 in dev) with success metadata
      const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
      return res.redirect(`${frontendUrl}/en/mass-mail-test?auth_success=true&email=${email}&user_id=${email}&provider=microsoft`);
    } catch (err) {
      const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
      return res.redirect(`${frontendUrl}/en/mass-mail-test?auth_error=${encodeURIComponent(err.message)}`);
    }
  }

  // ------------------ DIRECT CREDENTIAL REGISTRATION ------------------

  @Post('api/v1/credentials')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Directly Upsert Recruiter OAuth Credentials',
    description: 'Fallback direct endpoint to save tokens fetched in custom ATS systems.',
  })
  @ApiResponse({ status: 200, description: 'Credentials successfully stored and tracked in Supabase.' })
  async saveCredentials(@Body() dto: CreateCredentialDto) {
    await this.mailerService.saveOrUpdateCredentials(dto);
    return { status: 'success', message: 'Credentials saved successfully' };
  }

  @Post('api/v1/auth/smtp')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Save Custom SMTP Credentials',
    description: 'Saves host, port, username, and password for a custom SMTP email integration.',
  })
  @ApiResponse({ status: 200, description: 'SMTP Config saved successfully.' })
  async saveSmtpConfig(@Body() body: any) {
    if (!body.email || !body.host || !body.port || !body.username || !body.password) {
      throw new HttpException('Missing required SMTP configuration fields.', HttpStatus.BAD_REQUEST);
    }
    await this.mailerService.saveSmtpCredentials({
      email: body.email,
      host: body.host,
      port: Number(body.port),
      username: body.username,
      password: body.password,
      secure: body.secure !== undefined ? Boolean(body.secure) : true
    });
    return { status: 'success', message: 'SMTP credentials saved successfully', provider: 'smtp', email: body.email };
  }

  // ------------------ EMAIL DISPATCH & QUEUING ------------------

  @Post('api/v1/emails/send')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Queue Individual Email for Dispatch',
    description: 'Queues a single SSO email. Worker schedules send according to rate-limits and quotas.',
  })
  @ApiResponse({ status: 202, description: 'Email successfully queued in Supabase background queues.' })
  async sendEmail(@Body() dto: SendEmailDto) {
    const jobId = await this.mailerService.enqueueEmail(
      dto.senderUserId,
      dto.recipientEmail,
      dto.subject,
      dto.htmlContent
    );
    return { status: 'queued', job_id: jobId };
  }

  @Post('api/v1/emails/batch')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Queue Bulk Batch Emails',
    description: 'Accepts an array of email objects and bulk-inserts them into the queue database.',
  })
  @ApiResponse({ status: 202, description: 'Batch successfully queued.' })
  async sendBatchEmails(@Body() dto: SendBatchEmailDto) {
    const jobIds: number[] = [];
    for (const emailReq of dto.emails) {
      const id = await this.mailerService.enqueueEmail(
        emailReq.senderUserId,
        emailReq.recipientEmail,
        emailReq.subject,
        emailReq.htmlContent
      );
      jobIds.push(id);
    }
    return {
      status: 'queued',
      batch_size: dto.emails.length,
      queued_jobs: jobIds,
    };
  }

  @Get('api/v1/emails/logs')
  @ApiOperation({
    summary: 'Fetch Email Dispatch Audit Logs',
    description: 'Retrieves the list of sent and failed email dispatches with timestamps for the monitoring dashboard.',
  })
  @ApiResponse({ status: 200, description: 'Logs retrieved successfully.' })
  async getEmailLogs(@Query('limit') limit = 50): Promise<SentEmailLog[]> {
    return this.mailerService.getEmailLogs(Number(limit));
  }
}
