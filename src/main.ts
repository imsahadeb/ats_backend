import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

// Load .env file programmatically using Node's native built-in API (since Node.js v20.12+)
try {
  if (typeof process.loadEnvFile === 'function') {
    process.loadEnvFile();
  }
} catch (error) {
  // Ignore error if file doesn't exist (e.g. in production/Docker where env vars are already set)
}

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  // Enable CORS so the recruiter dashboard front-end can communicate with backend endpoints
  app.enableCors();

  // Configure Swagger OpenAPI document metadata
  const config = new DocumentBuilder()
    .setTitle('ATS Sourcing & Core API')
    .setDescription(
      'The Applicant Tracking System (ATS) core REST backend containing candidate management, talent sourcing, and partner integrations (Dice / Monster).',
    )
    .setVersion('1.0')
    .addTag('Talent Sourcing & Job Board Integrations')
    .build();

  const document = SwaggerModule.createDocument(app, config);
  
  // Expose interactive Swagger client UI docs at /docs
  SwaggerModule.setup('docs', app, document);

  // Bind to port 5000 as configured in docker-compose.yml
  const port = process.env.PORT ?? 5000;
  await app.listen(port);
  
  console.log(`[ATS BACKEND] NestJS Core API server started on port ${port}`);
  console.log(`[ATS BACKEND] Swagger UI Documentation available at http://localhost:${port}/docs`);
}
bootstrap();
