import { ApiProperty } from '@nestjs/swagger';

export class CreateCredentialDto {
  @ApiProperty({ example: 'recruiter@abc.com', description: 'Unique user identifier or email' })
  userId: string;

  @ApiProperty({ example: 'google', enum: ['google', 'microsoft'], description: 'OAuth Provider name' })
  provider: 'google' | 'microsoft';

  @ApiProperty({ example: 'recruiter@abc.com', description: 'Recruiter email address registered with provider' })
  email: string;

  @ApiProperty({ example: 'ya29.a0AfH6SM...', description: 'Active OAuth access token' })
  accessToken: string;

  @ApiProperty({ example: '1//0gX_...', description: 'OAuth refresh token' })
  refreshToken: string;

  @ApiProperty({ example: 3600, description: 'Token expiration window in seconds' })
  expiresIn: number;
}
