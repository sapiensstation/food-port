import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import jwksRsa from 'jwks-rsa';
import { decode as jwtDecode, type Algorithm } from 'jsonwebtoken';
import { PrismaService } from '../../database/prisma.service';

interface SupabaseJwtPayload {
  sub: string;        // Supabase user UUID
  email: string;
  role?: string;
  aud: string;
}

// Algorithms accepted per key source. `none` is absent from both, so an unsigned
// token can never satisfy either path.
const SYMMETRIC_ALGS: Algorithm[] = ['HS256'];
const ASYMMETRIC_ALGS: Algorithm[] = ['ES256', 'RS256'];

function isAccepted(alg: string, accepted: Algorithm[]): boolean {
  return (accepted as string[]).includes(alg);
}

function jwtDecodeHeader(token: string): { kid?: string; alg?: string } | null {
  try {
    const decoded = jwtDecode(token, { complete: true });
    return decoded?.header ?? null;
  } catch {
    // A malformed token must be a clean 401, not a 500 out of the key provider.
    return null;
  }
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    private config: ConfigService,
    private prisma: PrismaService,
  ) {
    const localSecret = config.get<string>('supabase.jwtSecret') ?? '';
    const supabaseUrl = config.get<string>('supabase.url') ?? '';
    const jwksClient = supabaseUrl
      ? jwksRsa({
          jwksUri: `${supabaseUrl}/auth/v1/.well-known/jwks.json`,
          cache: true,
          cacheMaxAge: 10 * 60 * 1000,
          rateLimit: true,
        })
      : null;

    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      // The union of both key paths. `algorithms` is global to passport-jwt, so it
      // cannot by itself keep the symmetric algorithm away from the asymmetric key —
      // secretOrKeyProvider below narrows it per key source.
      algorithms: [...SYMMETRIC_ALGS, ...ASYMMETRIC_ALGS],
      // Locally-issued tokens (PIN logins, local-dev login) are signed HS256 with our
      // shared secret and carry no `kid`. Real Supabase-issued tokens are signed with
      // the project's asymmetric key (ES256/RS256) and are verified against Supabase's
      // JWKS endpoint instead — the legacy HS256 secret cannot verify those.
      //
      // The algorithm is pinned to the key source to close algorithm confusion: without
      // this, an attacker could fetch Supabase's *public* key from the JWKS endpoint,
      // sign an HS256 token using it as the HMAC secret, attach a real `kid`, and be
      // verified as any user. A `kid` therefore only ever reaches an asymmetric
      // verification, and the shared secret only ever verifies HS256.
      secretOrKeyProvider: (_request, rawJwtToken, done) => {
        const header = jwtDecodeHeader(rawJwtToken);
        if (!header?.alg) {
          return done(new Error('Token header carries no algorithm'), undefined);
        }

        if (!header.kid) {
          if (!isAccepted(header.alg, SYMMETRIC_ALGS)) {
            return done(
              new Error(`Algorithm ${header.alg} is not accepted for locally-issued tokens`),
              undefined,
            );
          }
          if (!localSecret) {
            return done(new Error('Local JWT secret not configured'), undefined);
          }
          return done(null, localSecret);
        }

        if (!isAccepted(header.alg, ASYMMETRIC_ALGS)) {
          return done(
            new Error(`Algorithm ${header.alg} is not accepted for Supabase-issued tokens`),
            undefined,
          );
        }
        if (!jwksClient) {
          return done(new Error('Supabase URL not configured'), undefined);
        }
        jwksClient.getSigningKey(header.kid, (err, key) => {
          if (err) return done(err, undefined);
          const publicKey = key?.getPublicKey();
          if (!publicKey) return done(new Error('Signing key not found'), undefined);
          done(null, publicKey);
        });
      },
    });
  }

  async validate(payload: SupabaseJwtPayload) {
    // PIN-based staff token: sub = "pin:<staffPinId>"
    if (payload.sub.startsWith('pin:')) {
      const pinId = payload.sub.slice(4);
      const staffPin = await this.prisma.staffPin.findUnique({ where: { id: pinId } });
      if (!staffPin || !staffPin.is_active) {
        throw new UnauthorizedException('Staff PIN not found or inactive');
      }
      return {
        id: staffPin.id,
        supabase_id: payload.sub,
        email: `pin:${pinId}`,
        role: staffPin.role,
        vendor_id: staffPin.vendor_id,
        full_name: staffPin.label,
      };
    }

    const user = await this.prisma.user.findUnique({
      where: { supabase_id: payload.sub },
    });

    if (!user || !user.is_active) {
      throw new UnauthorizedException('User not found or inactive');
    }

    return {
      id: user.id,
      supabase_id: user.supabase_id,
      email: user.email,
      role: user.role,
      vendor_id: user.vendor_id,
      full_name: user.full_name,
    };
  }
}
