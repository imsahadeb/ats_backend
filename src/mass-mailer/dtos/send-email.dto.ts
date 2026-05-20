import { ApiProperty } from '@nestjs/swagger';

export class SendEmailDto {
  @ApiProperty({ example: 'recruiter@abc.com', description: 'Sender user_id to resolve credentials' })
  senderUserId: string;

  @ApiProperty({ example: 'candidate@example.com', description: 'Recipient email address' })
  recipientEmail: string;

  @ApiProperty({ example: 'Exciting Opportunity at Enfycon!', description: 'Email subject header' })
  subject: string;

  @ApiProperty({ example: '<p>Hi Candidate, we loved your profile...</p>', description: 'HTML formatted body content' })
  htmlContent: string;
}

export class SendBatchEmailDto {
  @ApiProperty({
    type: [SendEmailDto],
    description: 'Array of individual email request objects'
  })
  emails: SendEmailDto[];
}
