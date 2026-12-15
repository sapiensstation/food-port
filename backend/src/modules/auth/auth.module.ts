import { Module } from '@nestjs/common';
import { PassportModule } from '@nestjs/passport';
import { JwtModule } from '@nestjs/jwt';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { JwtStrategy } from './jwt.strategy';
import { PrismaService } from '../../database/prisma.service';

@Module({
  imports: [
    PassportModule.register({ defaultStrategy: 'jwt' }),
    JwtModule.registerAsync({
      imports: [ConfigModule],
      useFactory: (config: ConfigService) => {
        const secret = config.get<string>('supabase.jwtSecret');
        // validateEnv already enforces this at boot; the guard here keeps an empty
        // secret from ever reaching the signer if the module is used in isolation.
        if (!secret) {
          throw new Error('SUPABASE_JWT_SECRET is not configured — refusing to sign tokens');
        }
        return { secret, signOptions: { expiresIn: '15m' } };
      },
      inject: [ConfigService],
    }),
  ],
  controllers: [AuthController],
  providers: [AuthService, JwtStrategy, PrismaService],
  // JwtModule is re-exported so other modules can inject JwtService — the KDS gateway
  // verifies the socket handshake's bearer token with it.
  exports: [JwtStrategy, PassportModule, JwtModule],
})
export class AuthModule {}
