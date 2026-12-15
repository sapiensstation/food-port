import { Injectable, NotFoundException, ConflictException, BadRequestException, ForbiddenException } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { CreateOrderDto, CartItemDto } from './dto/create-order.dto';
import { OrderStatus, OrderItemStatus, Prisma } from '@prisma/client';
import { SettingsService } from '../settings/settings.service';
import { businessDate } from '../../common/utils/business-day';
import { JwtUser } from '../../common/decorators/current-user.decorator';

// Valid state machine transitions for order items
const ITEM_TRANSITIONS: Record<OrderItemStatus, OrderItemStatus[]> = {
  pending: ['accepted', 'rejected'],
  accepted: ['preparing', 'rejected'],
  preparing: ['ready'],
  ready: ['completed'],
  completed: [],
  rejected: [],
};

/**
 * True when the error is a Prisma unique-constraint violation, optionally on a named
 * field, so a race can be recovered from instead of surfacing as a 500.
 */
function isUniqueViolation(err: unknown, field?: string): boolean {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== 'P2002') {
    return false;
  }
  if (!field) return true;
  const target = err.meta?.target;
  const fields = Array.isArray(target) ? target.map(String) : [String(target ?? '')];
  return fields.some((f) => f.includes(field));
}

/** Money is stored as Float, so every computed amount is rounded to cents once. */
function money(value: number): number {
  return Math.round(value * 100) / 100;
}

@Injectable()
export class OrdersService {
  constructor(
    private prisma: PrismaService,
    private settings: SettingsService,
  ) {}

  async create(dto: CreateOrderDto) {
    // Fast path for a repeat of a request already stored. This lookup is not the
    // idempotency guarantee — two requests racing with the same key both miss it. The
    // guarantee is the unique constraint, caught below.
    const existing = await this.findByIdempotencyKey(dto.idempotency_key);
    if (existing) return this.formatOrder(existing);

    try {
      return await this.createOrder(dto);
    } catch (err) {
      // Double-tapping PLACE ORDER sends two requests with the same key; the second used
      // to hit the unique constraint and show the customer a 500 while the first order
      // stood. Return the order that won instead.
      if (isUniqueViolation(err, 'idempotency_key')) {
        const settled = await this.findByIdempotencyKey(dto.idempotency_key);
        if (settled) return this.formatOrder(settled);
      }
      throw err;
    }
  }

  private findByIdempotencyKey(key: string) {
    return this.prisma.order.findUnique({
      where: { idempotency_key: key },
      include: { items: { include: { modifiers: true, vendor: true } } },
    });
  }

  private async createOrder(dto: CreateOrderDto) {
    // Table is optional — orders are identified by token, not table
    let tableId: string | null = null;
    if (dto.table_id) {
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(dto.table_id);
      const tableNumber = isUuid ? NaN : parseInt(dto.table_id, 10);
      if (!isUuid && isNaN(tableNumber)) throw new NotFoundException('Table not found');
      const table = await this.prisma.table.findFirst({
        where: isUuid
          ? { id: dto.table_id, is_active: true }
          : { table_number: tableNumber, is_active: true },
      });
      if (!table) throw new NotFoundException('Table not found');
      tableId = table.id;
    }

    // Validate & price all cart items
    const priced = await this.priceCartItems(dto.items);

    const subtotal = money(priced.reduce((sum, i) => sum + i.totalPrice, 0));

    // Revalidated server-side: the client sends only the promotion id, never the amount.
    // A validated code used to be discarded here entirely — `create` computed the total
    // from items and tax alone, wrote no OrderPromotion row, and charged the customer the
    // undiscounted amount they had just been told was reduced.
    const promo = await this.resolvePromotion(dto.promotion_id, subtotal, priced);
    const discount = promo?.discount_amount ?? 0;
    const taxableAmount = money(Math.max(0, subtotal - discount));

    // Tax follows the discounted amount, and the rate comes from the food court config
    // rather than a constant compiled into the service.
    const taxRate = await this.settings.getTaxRate();
    const taxAmount = money(taxableAmount * taxRate);
    const total = money(taxableAmount + taxAmount);

    // The token day is the food court's day, not UTC. Taken from the UTC calendar date,
    // the evening service restarted at token #1 against the morning's numbers.
    const tokenDate = businessDate();

    const order = await this.prisma.$transaction(async (tx) => {
      // Token numbers are handed out under a per-day advisory lock held for the length of
      // this transaction. The previous read-then-write carried no lock while
      // @@unique([token_number, token_date]) enforced uniqueness, so two orders placed in
      // the same second read the same last token and the second insert failed with a 500 —
      // on the busy-lunch path, every time.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`order_token:${tokenDate}`}))`;
      const tokenNumber = await this.nextTokenNumber(tokenDate, tx);

      const created = await tx.order.create({
      data: {
        token_number: tokenNumber,
        token_date: tokenDate,
        table_id: tableId,
        session_id: dto.session_id,
        waiter_id: dto.waiter_id ?? null,
        idempotency_key: dto.idempotency_key,
        special_notes: dto.special_notes ?? null,
        subtotal,
        tax_amount: taxAmount,
        total,
        status: 'pending',
        ...(promo
          ? {
              promotions: {
                create: { promotion_id: promo.id, discount_amount: discount },
              },
            }
          : {}),
        items: {
          create: priced.map((pi) => ({
            vendor_id: pi.vendorId,
            menu_item_id: pi.menuItemId,
            item_name: pi.itemName,
            quantity: pi.quantity,
            unit_price: pi.unitPrice,
            modifier_price: pi.modifierPrice,
            total_price: pi.totalPrice,
            special_instructions: pi.specialInstructions ?? null,
            estimated_prep_time: pi.prepTime,
            modifiers: {
              create: pi.modifierDetails.map((md) => ({
                modifier_id: md.id,
                modifier_name: md.name,
                price_at_order: md.price,
                quantity: md.quantity,
              })),
            },
          })),
        },
        history: {
          create: { from_status: null, to_status: 'pending' },
        },
      },
        include: {
          items: {
            include: {
              modifiers: true,
              vendor: { select: { name: true, booth_color: true } },
            },
          },
        },
      });

      if (promo) {
        // `current_uses` was never incremented anywhere in the codebase, so both
        // validators' `current_uses >= max_uses` check never tripped and a
        // "first 50 customers" code stayed good forever. The guard in the `where`
        // clause makes the increment atomic: two orders racing for the last use
        // cannot both succeed.
        const bumped = await tx.promotion.updateMany({
          where: {
            id: promo.id,
            is_active: true,
            ...(promo.max_uses !== null ? { current_uses: { lt: promo.max_uses } } : {}),
          },
          data: { current_uses: { increment: 1 } },
        });
        if (bumped.count === 0) {
          throw new ConflictException('Promo code usage limit reached');
        }
      }

      return created;
    });

    return this.formatOrder(order);
  }

  /**
   * Re-checks a promotion server-side and returns the discount to apply, or null when no
   * code was sent. Every rule is re-evaluated here: the client is only trusted for the id.
   */
  private async resolvePromotion(
    promotionId: string | undefined,
    subtotal: number,
    priced: Array<{ vendorId: string }>,
  ): Promise<{ id: string; max_uses: number | null; discount_amount: number } | null> {
    if (!promotionId) return null;

    const now = new Date();
    const promo = await this.prisma.promotion.findFirst({
      where: {
        id: promotionId,
        is_active: true,
        valid_from: { lte: now },
        valid_to: { gte: now },
      },
    });
    if (!promo) throw new BadRequestException('Invalid or expired promo code');

    if (promo.max_uses !== null && promo.current_uses >= promo.max_uses) {
      throw new BadRequestException('Promo code usage limit reached');
    }
    if (promo.min_order_amount !== null && subtotal < promo.min_order_amount) {
      throw new BadRequestException(
        `Minimum order amount of ${promo.min_order_amount.toFixed(2)} required`,
      );
    }
    // A booth-specific code only applies to an order containing that booth's items.
    if (promo.vendor_id && !priced.some((i) => i.vendorId === promo.vendor_id)) {
      throw new BadRequestException('Promo code is not valid for the booths in this order');
    }

    const discount =
      promo.type === 'percent'
        ? Math.min(subtotal * (promo.value / 100), subtotal)
        : Math.min(promo.value, subtotal);

    return {
      id: promo.id,
      max_uses: promo.max_uses,
      // Never negative, never more than the subtotal, whatever the stored value is.
      discount_amount: money(Math.max(0, discount)),
    };
  }

  async findOne(orderId: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        items: {
          include: {
            modifiers: true,
            vendor: { select: { name: true, booth_color: true } },
          },
        },
      },
    });
    if (!order) throw new NotFoundException('Order not found');
    return this.formatOrder(order);
  }

  async getStatus(orderId: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        items: {
          include: { vendor: { select: { name: true, booth_color: true } } },
        },
      },
    });
    if (!order) throw new NotFoundException('Order not found');

    return {
      order_id: order.id,
      token_number: order.token_number,
      overall_status: order.status,
      items: order.items.map((item) => ({
        id: item.id,
        vendor_name: item.vendor.name,
        vendor_color: item.vendor.booth_color,
        item_name: item.item_name,
        status: item.status,
        estimated_prep_time_minutes: item.estimated_prep_time,
      })),
    };
  }

  /**
   * Looks a token up for today only. This used to take the most recent order with that
   * number across all time, so a customer tracking "#7" could be shown a different
   * customer's order from a previous day.
   */
  async findByToken(tokenNumber: number) {
    const order = await this.prisma.order.findFirst({
      where: { token_number: tokenNumber, token_date: businessDate() },
      orderBy: { created_at: 'desc' },
      select: { id: true, token_number: true, status: true, created_at: true },
    });
    if (!order) throw new NotFoundException('Order not found');
    return order;
  }

  async cancel(actor: JwtUser, orderId: string, reason?: string) {
    const order = await this.prisma.order.findUnique({ where: { id: orderId }, include: { items: true } });
    if (!order) throw new NotFoundException('Order not found');

    // Any authenticated principal could cancel any order by id — including a kitchen PIN
    // token from an unrelated booth. Admins may cancel anything; booth staff only an
    // order that contains their own booth's items.
    const isAdmin = actor.role === 'super_admin' || actor.role === 'admin';
    if (!isAdmin) {
      const ownsItem = actor.vendor_id
        ? order.items.some((i) => i.vendor_id === actor.vendor_id)
        : false;
      if (!ownsItem) {
        throw new ForbiddenException('You cannot cancel an order for another booth');
      }
    }

    // Guarded on the order status too: cancellation only checked that no item had left
    // `pending`, so an order already completed or cancelled could be cancelled again,
    // appending history each time.
    if (order.status === 'cancelled') {
      throw new ConflictException('Order is already cancelled');
    }
    if (order.status === 'completed') {
      throw new ConflictException('Cannot cancel a completed order');
    }

    const hasAccepted = order.items.some((i) => i.status !== 'pending');
    if (hasAccepted) {
      throw new ConflictException('Cannot cancel order — some items already accepted');
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const result = await tx.order.update({
        where: { id: orderId },
        data: {
          status: 'cancelled',
          history: { create: { from_status: order.status, to_status: 'cancelled', reason } },
        },
        include: {
          items: { include: { modifiers: true, vendor: { select: { name: true, booth_color: true } } } },
        },
      });

      // Cancelling an order left no trace of who did it.
      await tx.auditLog.create({
        data: {
          actor_id: actor.id,
          actor_name: actor.full_name ?? actor.email ?? 'system',
          actor_role: actor.role,
          action: 'order.cancel',
          entity_type: 'order',
          entity_id: orderId,
          metadata: { reason: reason ?? null, token_number: order.token_number } as never,
        },
      });

      return result;
    });

    return this.formatOrder(updated);
  }

  // Called after all order items for a vendor change status — updates aggregate order status
  async syncOrderStatus(orderId: string) {
    const items = await this.prisma.orderItem.findMany({ where: { order_id: orderId } });
    if (items.length === 0) return;

    const allCompleted = items.every((i) => i.status === 'completed' || i.status === 'rejected');
    const allReady = items.every((i) => ['ready', 'completed', 'rejected'].includes(i.status));
    const anyReady = items.some((i) => i.status === 'ready' || i.status === 'completed');
    const anyAccepted = items.some((i) => ['accepted', 'preparing', 'ready', 'completed'].includes(i.status));

    let newStatus: OrderStatus = 'pending';
    if (allCompleted) newStatus = 'completed';
    else if (allReady) newStatus = 'ready';
    else if (anyReady) newStatus = 'partially_ready';
    else if (anyAccepted) newStatus = 'confirmed';

    await this.prisma.order.update({ where: { id: orderId }, data: { status: newStatus } });
  }

  async getDisplayBoard(vendorId?: string) {
    const items = await this.prisma.orderItem.findMany({
      where: { status: { in: ['preparing', 'ready'] }, ...(vendorId ? { vendor_id: vendorId } : {}) },
      include: {
        order: { select: { token_number: true } },
        vendor: { select: { id: true, name: true, booth_color: true, logo_url: true } },
      },
      orderBy: { created_at: 'asc' },
    });

    const foodVillage = await this.prisma.foodVillage.findFirst();
    const vendorMap = new Map<string, { vendor_id: string; vendor_name: string; booth_color: string; logo_url: string | null; preparing: number[]; ready: number[] }>();

    for (const item of items) {
      if (!vendorMap.has(item.vendor_id)) {
        vendorMap.set(item.vendor_id, {
          vendor_id: item.vendor_id,
          vendor_name: item.vendor.name,
          booth_color: item.vendor.booth_color,
          logo_url: item.vendor.logo_url,
          preparing: [],
          ready: [],
        });
      }
      const v = vendorMap.get(item.vendor_id)!;
      if (item.status === 'preparing') v.preparing.push(item.order.token_number);
      else if (item.status === 'ready') v.ready.push(item.order.token_number);
    }

    return {
      food_village_name: foodVillage?.name ?? 'Food Port',
      vendors: Array.from(vendorMap.values()),
      last_updated: new Date().toISOString(),
    };
  }

  /** Call inside the transaction that inserts the order, under the per-day advisory lock. */
  private async nextTokenNumber(
    tokenDate: string,
    tx: Prisma.TransactionClient,
  ): Promise<number> {
    const last = await tx.order.findFirst({
      where: { token_date: tokenDate },
      orderBy: { token_number: 'desc' },
      select: { token_number: true },
    });
    return (last?.token_number ?? 0) + 1;
  }

  /**
   * Prices a cart against the database. Nothing from the client is trusted: the price,
   * the modifiers and the group rules are all read server-side.
   *
   * A modifier used to be looked up by id alone, never checked to belong to one of the
   * item's own modifier groups or even to the same booth — so a caller could attach any
   * modifier id, including another booth's negative price adjustment, and cut the price
   * of any item to nothing. Availability and the groups' min/max were not checked either,
   * so a pizza could be ordered with no size.
   */
  private async priceCartItems(items: CartItemDto[]) {
    return Promise.all(items.map(async (item) => {
      const menuItem = await this.prisma.menuItem.findFirst({
        where: { id: item.menu_item_id, vendor_id: item.vendor_id, is_deleted: false },
        include: {
          modifier_group_links: {
            include: {
              modifier_group: { include: { modifiers: true } },
            },
          },
        },
      });
      if (!menuItem) throw new NotFoundException(`Menu item ${item.menu_item_id} not found`);
      if (!menuItem.is_available) throw new BadRequestException(`Item "${menuItem.name}" is sold out`);

      // Only the groups actually linked to this item, and only while the group is active.
      const groups = menuItem.modifier_group_links
        .map((link) => link.modifier_group)
        .filter((group) => group.is_active);

      // id -> the modifier and the group it belongs to. A modifier outside this map is
      // not orderable with this item, whoever owns it.
      const allowed = new Map<string, { modifier: (typeof groups)[number]['modifiers'][number]; group: (typeof groups)[number] }>();
      for (const group of groups) {
        for (const modifier of group.modifiers) {
          allowed.set(modifier.id, { modifier, group });
        }
      }

      const modifierDetails: { id: string; name: string; price: number; quantity: number }[] = [];
      const perGroupCount = new Map<string, number>();
      let modifierPrice = 0;

      for (const mod of item.modifiers) {
        const match = allowed.get(mod.modifier_id);
        if (!match) {
          throw new BadRequestException(
            `Modifier ${mod.modifier_id} is not available for "${menuItem.name}"`,
          );
        }
        if (!match.modifier.is_available) {
          throw new BadRequestException(`Option "${match.modifier.name}" is sold out`);
        }

        perGroupCount.set(
          match.group.id,
          (perGroupCount.get(match.group.id) ?? 0) + mod.quantity,
        );

        modifierPrice += match.modifier.price_adjustment * mod.quantity;
        modifierDetails.push({
          id: match.modifier.id,
          name: match.modifier.name,
          price: match.modifier.price_adjustment,
          quantity: mod.quantity,
        });
      }

      // Group rules, enforced here because the customer screen does not check them.
      for (const group of groups) {
        const selected = perGroupCount.get(group.id) ?? 0;
        const min = group.is_required ? Math.max(1, group.min_selections) : group.min_selections;
        if (selected < min) {
          throw new BadRequestException(
            `"${menuItem.name}" requires at least ${min} selection(s) from "${group.name}"`,
          );
        }
        if (group.max_selections > 0 && selected > group.max_selections) {
          throw new BadRequestException(
            `"${menuItem.name}" allows at most ${group.max_selections} selection(s) from "${group.name}"`,
          );
        }
      }

      const unitTotal = menuItem.price;
      const lineTotal = money((unitTotal + modifierPrice) * item.quantity);

      return {
        vendorId: item.vendor_id,
        menuItemId: item.menu_item_id,
        itemName: menuItem.name,
        quantity: item.quantity,
        unitPrice: unitTotal,
        modifierPrice: money(modifierPrice),
        totalPrice: lineTotal,
        prepTime: menuItem.prep_time_minutes,
        specialInstructions: item.special_instructions,
        modifierDetails,
      };
    }));
  }

  private formatOrder(order: {
    id: string; token_number: number; table_id: string | null; session_id: string | null;
    status: OrderStatus; payment_method: string; payment_status: string;
    subtotal: number; tax_amount: number; total: number;
    created_at: Date; updated_at: Date;
    items: Array<{
      id: string; vendor_id: string; menu_item_id: string; item_name: string;
      quantity: number; unit_price: number; modifier_price: number; total_price: number;
      special_instructions: string | null; status: OrderItemStatus;
      estimated_prep_time: number; accepted_at: Date | null; preparing_at: Date | null;
      ready_at: Date | null; completed_at: Date | null;
      vendor: { name: string; booth_color: string };
      modifiers: Array<{ modifier_id: string; modifier_name: string; price_at_order: number; quantity: number }>;
    }>;
  }) {
    return {
      id: order.id,
      token_number: order.token_number,
      table_id: order.table_id,
      session_id: order.session_id,
      status: order.status,
      payment_method: order.payment_method,
      payment_status: order.payment_status,
      subtotal: order.subtotal,
      tax_amount: order.tax_amount,
      total: order.total,
      items: order.items.map((item) => ({
        id: item.id,
        vendor_id: item.vendor_id,
        vendor_name: item.vendor.name,
        vendor_color: item.vendor.booth_color,
        menu_item_id: item.menu_item_id,
        item_name: item.item_name,
        quantity: item.quantity,
        unit_price: item.unit_price,
        modifier_price: item.modifier_price,
        total_price: item.total_price,
        modifiers: item.modifiers.map((m) => ({ name: m.modifier_name, price: m.price_at_order })),
        special_instructions: item.special_instructions,
        status: item.status,
        estimated_prep_time_minutes: item.estimated_prep_time,
        accepted_at: item.accepted_at?.toISOString(),
        preparing_at: item.preparing_at?.toISOString(),
        ready_at: item.ready_at?.toISOString(),
        completed_at: item.completed_at?.toISOString(),
      })),
      created_at: order.created_at.toISOString(),
      updated_at: order.updated_at.toISOString(),
    };
  }

  // Exposed for KDS service to call
  getItemTransitions() { return ITEM_TRANSITIONS; }

  async rateOrder(orderId: string, rating: number, comment?: string) {
    const order = await this.prisma.order.findUnique({ where: { id: orderId }, select: { id: true, items: { select: { vendor_id: true }, take: 1 } } });
    if (!order) throw new NotFoundException('Order not found');
    const vendorId = order.items[0]?.vendor_id;
    if (!vendorId) throw new BadRequestException('Cannot rate order with no items');
    return this.prisma.orderRating.upsert({
      where: { order_id: orderId },
      create: { order_id: orderId, vendor_id: vendorId, rating, comment },
      update: { rating, comment },
    });
  }

  async getOrderRating(orderId: string) {
    return this.prisma.orderRating.findUnique({ where: { order_id: orderId } });
  }
}
