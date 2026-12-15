import { NestFactory, Reflector } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { AppModule } from './app.module';

/** Reduce an origin to scheme + host + port so a stray trailing slash is not a mismatch. */
function normalizeOrigin(value: string): string {
  const url = new URL(value);
  return url.origin;
}

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  app.setGlobalPrefix('api');

  // An explicit allowlist. The previous `*.vercel.app` wildcard trusted every preview
  // deployment on the platform — anyone's — with credentials: true, so any such page
  // could call this API from a browser carrying the user's token.
  const allowedOrigins = new Set(
    [
      process.env.FRONTEND_URL ?? 'http://localhost:3000',
      ...(process.env.CORS_ORIGINS ?? '')
        .split(',')
        .map((o) => o.trim())
        .filter(Boolean),
    ].map(normalizeOrigin),
  );

  app.enableCors({
    origin: (origin, callback) => {
      // No Origin header: same-origin, curl, or a server-side call. Nothing to check.
      if (!origin) return callback(null, true);
      // A malformed Origin must be refused, not thrown: `new URL(origin)` on garbage
      // used to raise inside this callback and surface as a 500.
      let normalized: string;
      try {
        normalized = normalizeOrigin(origin);
      } catch {
        return callback(new Error('Not allowed by CORS'));
      }
      if (allowedOrigins.has(normalized)) return callback(null, true);
      callback(new Error('Not allowed by CORS'));
    },
    credentials: true,
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );

  const config = new DocumentBuilder()
    .setTitle('Food Port POS API')
    .setDescription('API for Food Port multi-vendor POS system')
    .setVersion('1.0')
    .addBearerAuth()
    .build();
  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('api/docs', app, document);

  const port = process.env.PORT ?? 3001;
  await app.listen(port);
  console.log(`🍔 Food Port API running on http://localhost:${port}/api`);
  console.log(`📚 Swagger docs: http://localhost:${port}/api/docs`);
}
bootstrap();
