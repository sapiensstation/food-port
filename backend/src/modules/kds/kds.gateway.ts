import {
  WebSocketGateway,
  WebSocketServer,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  ConnectedSocket,
} from '@nestjs/websockets';
import { Logger } from '@nestjs/common';
import { Server, Socket } from 'socket.io';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../../database/prisma.service';

/** What a verified connection is allowed to see. Attached to the socket on connect. */
interface SocketPrincipal {
  vendorId: string;
  role: string;
}

/**
 * The KDS live feed.
 *
 * This namespace used to run with `cors: { origin: '*' }`, no authentication at all, and
 * joined whatever `vendor_id` the client asked for — over the handshake query or the
 * `join_vendor` message. Any page on the internet could subscribe to any booth's live
 * order feed, customers' special instructions included.
 *
 * A connection is now rejected unless it carries a bearer token, and the room it joins is
 * derived from that token, never from the client's request.
 */
@WebSocketGateway({
  cors: {
    origin: (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
      if (!origin) return callback(null, true);
      try {
        callback(null, allowedOrigins().has(new URL(origin).origin));
      } catch {
        callback(null, false);
      }
    },
    credentials: true,
  },
  namespace: '/kds',
})
export class KdsGateway implements OnGatewayConnection, OnGatewayDisconnect {
  private readonly logger = new Logger(KdsGateway.name);
  private readonly principals = new WeakMap<Socket, SocketPrincipal>();

  @WebSocketServer()
  server: Server;

  constructor(
    private jwtService: JwtService,
    private prisma: PrismaService,
  ) {}

  async handleConnection(client: Socket) {
    try {
      const principal = await this.authenticate(client);
      this.principals.set(client, principal);
      // The room comes from the token, not from the handshake query.
      await client.join(`vendor:${principal.vendorId}`);
    } catch (err) {
      this.logger.warn(
        `Rejected KDS socket ${client.id}: ${err instanceof Error ? err.message : 'unauthorised'}`,
      );
      client.emit('unauthorized', { message: 'Authentication required' });
      client.disconnect(true);
    }
  }

  handleDisconnect(client: Socket) {
    this.principals.delete(client);
  }

  /**
   * Kept so an existing client can re-assert its room after a reconnect, but it can only
   * ever rejoin its own: the vendor id in the message is ignored.
   */
  @SubscribeMessage('join_vendor')
  async handleJoin(@ConnectedSocket() client: Socket) {
    const principal = this.principals.get(client);
    if (!principal) {
      client.disconnect(true);
      return;
    }
    await client.join(`vendor:${principal.vendorId}`);
    return { vendor_id: principal.vendorId };
  }

  emitNewOrder(vendorId: string, order: unknown) {
    this.server?.to(`vendor:${vendorId}`).emit('new_order', order);
  }

  emitOrderUpdate(vendorId: string, update: unknown) {
    this.server?.to(`vendor:${vendorId}`).emit('order_update', update);
  }

  /** Verifies the handshake's bearer token and resolves the booth it belongs to. */
  private async authenticate(client: Socket): Promise<SocketPrincipal> {
    const token = extractToken(client);
    if (!token) throw new Error('no bearer token');

    // Locally-issued tokens only (PIN and local login): the KDS signs in with a PIN.
    const payload = await this.jwtService.verifyAsync<{ sub: string; vendor_id?: string }>(token, {
      algorithms: ['HS256'],
    });

    if (payload.sub?.startsWith('pin:')) {
      const pin = await this.prisma.staffPin.findUnique({
        where: { id: payload.sub.slice(4) },
        select: { vendor_id: true, role: true, is_active: true },
      });
      if (!pin?.is_active) throw new Error('staff PIN inactive');
      return { vendorId: pin.vendor_id, role: pin.role };
    }

    const user = await this.prisma.user.findUnique({
      where: { supabase_id: payload.sub },
      select: { vendor_id: true, role: true, is_active: true },
    });
    if (!user?.is_active) throw new Error('user inactive');
    if (!user.vendor_id) throw new Error('account has no booth');
    return { vendorId: user.vendor_id, role: user.role };
  }
}

/** Same allowlist as the HTTP API: FRONTEND_URL plus CORS_ORIGINS, no wildcard. */
function allowedOrigins(): Set<string> {
  return new Set(
    [
      process.env.FRONTEND_URL ?? 'http://localhost:3000',
      ...(process.env.CORS_ORIGINS ?? '')
        .split(',')
        .map((o) => o.trim())
        .filter(Boolean),
    ].flatMap((value) => {
      try {
        return [new URL(value).origin];
      } catch {
        return [];
      }
    }),
  );
}

/** Reads the token from the socket.io auth payload, the Authorization header, or the query. */
function extractToken(client: Socket): string | null {
  const auth = client.handshake.auth as { token?: unknown } | undefined;
  if (typeof auth?.token === 'string' && auth.token) return stripBearer(auth.token);

  const header = client.handshake.headers.authorization;
  if (typeof header === 'string' && header) return stripBearer(header);

  const queryToken = client.handshake.query.token;
  if (typeof queryToken === 'string' && queryToken) return stripBearer(queryToken);

  return null;
}

function stripBearer(value: string): string {
  return value.replace(/^Bearer\s+/i, '');
}
