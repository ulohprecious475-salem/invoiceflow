import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { json, urlencoded, raw } from 'express';

import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    bodyParser: false,
  });

  // Capture webhook requests as raw Buffer data.
  app.use(
    '/webhooks/provider',
    raw({
      type: 'application/json',
      limit: '1mb',
    }),
  );

  // Parse JSON for all other application endpoints.
  app.use(json({ limit: '1mb' }));
  app.use(urlencoded({ extended: true }));

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  app.enableCors();

  const swaggerConfig = new DocumentBuilder()
  .setTitle('InvoiceFlow API')
  .setDescription(
    'Invoicing and payment backend with simulated NRS registration and payment provider',
  )
  .setVersion('1.0')
  .build();
SwaggerModule.setup('docs', app, SwaggerModule.createDocument(app, swaggerConfig));

  const port = process.env.PORT ?? 3000;

  await app.listen(port);

  console.log(`InvoiceFlow running on port ${port}`);
}

bootstrap().catch((error) => {
  console.error('Application failed to start:', error);
  process.exit(1);
});