import { Injectable, NotFoundException, ConflictException, BadRequestException, ForbiddenException } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { PrismaService } from '../../database/prisma.service';
import { JwtUser } from '../../common/decorators/current-user.decorator';
import { SettingsService } from '../settings/settings.service';
import {
  CreateVendorDto, UpdateVendorDto, VendorStatusDto,
  CreateStaffDto, UpdateOrderStatusDto, CancelOrderDto,
  CreatePromotionDto, UpdatePromotionDto, CashLogDto,
  CreateUserDto, UpdateUserDto, SystemSettingsDto,
} from './dto/admin.dto';

/** Money is stored as Float, so every computed amount is rounded to cents once. */
function money(value: number): number {
  return Math.round(value * 100) / 100;
}

@Injectable()
export class AdminService {
  private supabase: SupabaseClient;

  constructor(
    private prisma: PrismaService,
    private config: ConfigService,
    private settings: SettingsService,
  ) {
    this.supabase = createClient(
      config.get<string>('supabase.url') ?? '',
      config.get<string>('supabase.serviceRoleKey') ?? '',
    );
  }

  private isLocalDev(): boolean {
    const url = this.config.get<string>('supabase.url') ?? '';
    return url.includes('localhost') || url.includes('127.0.0.1');
  }

  /**
   * Only a super admin may create or grant the `super_admin` role, and nobody may raise
   * their own. Both user DTOs accept the role verbatim and both routes are open to
   * `admin`, so without this an admin could mint a super admin — or promote themselves —
   * with a single request. The UI hiding the option is not a control.
   */
  private assertRoleGrantAllowed(actor: JwtUser, role: string | undefined, targetUserId?: string) {
    if (!role) return;
    if (role === 'super_admin' && actor.role !== 'super_admin') {
      throw new ForbiddenException('Only a super admin can grant the super_admin role');
    }
    if (targetUserId && targetUserId === actor.id && role !== actor.role) {
      throw new ForbiddenException('You cannot change your own role');
    }
  }

  /** A randomly generated initial password: never a PIN, never a shared default. */
  private generateInitialPassword(): string {
    // 24 url-safe characters — well past any policy minimum, and not guessable.
    return randomBytes(18).toString('base64url');
  }

  /**
   * Creates a real Supabase Auth account so the user can actually log in.
   * Falls back to a placeholder id only against a local Supabase instance,
   * where auth.service.ts's localLogin bypasses Supabase Auth entirely.
   */
  private async provisionSupabaseAuthUser(email: string, password: string, prefix: string): Promise<string> {
    if (this.isLocalDev()) {
      return `${prefix}-${Date.now()}`;
    }
    const { data, error } = await this.supabase.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });
    if (error || !data.user) {
      throw new BadRequestException(`Failed to create auth account: ${error?.message ?? 'unknown error'}`);
    }
    return data.user.id;
  }

  /** Best-effort rollback of a provisioned auth account when the local insert fails. */
  private async deleteSupabaseAuthUser(supabaseId: string): Promise<void> {
    if (this.isLocalDev()) return;
    try {
      await this.supabase.auth.admin.deleteUser(supabaseId);
    } catch {
      // Swallowed on purpose: the caller is already failing, and the original error is
      // the one the admin needs to see.
    }
  }

  // ─── Overview ────────────────────────────────────────────────────────────────

  async getOverview() {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const weekAgo = new Date(today);
    weekAgo.setDate(weekAgo.getDate() - 6);

    const [todayOrders, weekOrders, activeVendors, completedItemsToday] = await Promise.all([
      this.prisma.order.findMany({
        where: { created_at: { gte: today }, status: { not: 'cancelled' } },
        select: { total: true, status: true },
      }),
      this.prisma.order.findMany({
        where: { created_at: { gte: weekAgo }, status: { not: 'cancelled' } },
        select: { total: true },
      }),
      this.prisma.vendor.count({ where: { status: 'online' } }),
      this.prisma.orderItem.findMany({
        where: { status: 'completed', completed_at: { gte: today } },
        select: { estimated_prep_time: true, accepted_at: true, completed_at: true },
      }),
    ]);

    const revenue_today = todayOrders.reduce((s, o) => s + o.total, 0);
    const revenue_this_week = weekOrders.reduce((s, o) => s + o.total, 0);

    const avgPrepTime = completedItemsToday.length > 0
      ? Math.round(completedItemsToday.reduce((s, i) => s + i.estimated_prep_time, 0) / completedItemsToday.length)
      : 0;

    return {
      orders_today: todayOrders.length,
      revenue_today,
      orders_this_week: weekOrders.length,
      revenue_this_week,
      active_vendors: activeVendors,
      avg_prep_time: avgPrepTime,
    };
  }

  // ─── Analytics ───────────────────────────────────────────────────────────────

  async getRevenueAnalytics(from?: string, to?: string, interval: 'day' | 'hour' = 'day') {
    const start = from ? new Date(from) : (() => { const d = new Date(); d.setDate(d.getDate() - 29); return d; })();
    const end = to ? new Date(to) : new Date();

    const orders = await this.prisma.order.findMany({
      where: { created_at: { gte: start, lte: end }, status: { not: 'cancelled' } },
      select: { total: true, created_at: true },
      orderBy: { created_at: 'asc' },
    });

    const map = new Map<string, { revenue: number; order_count: number }>();
    for (const o of orders) {
      const key = interval === 'hour'
        ? `${o.created_at.toISOString().slice(0, 13)}:00`
        : o.created_at.toISOString().slice(0, 10);
      const existing = map.get(key) ?? { revenue: 0, order_count: 0 };
      existing.revenue += o.total;
      existing.order_count += 1;
      map.set(key, existing);
    }

    return Array.from(map.entries()).map(([date, v]) => ({ date, ...v }));
  }

  async getVendorAnalytics(from?: string, to?: string) {
    const start = from ? new Date(from) : (() => { const d = new Date(); d.setDate(d.getDate() - 29); return d; })();
    const end = to ? new Date(to) : new Date();

    const vendors = await this.prisma.vendor.findMany({
      include: {
        order_items: {
          where: { created_at: { gte: start, lte: end }, status: { not: 'rejected' } },
          select: { total_price: true, estimated_prep_time: true },
        },
      },
      orderBy: { name: 'asc' },
    });

    return vendors.map((v) => ({
      vendor_id: v.id,
      vendor_name: v.name,
      booth_color: v.booth_color,
      order_count: v.order_items.length,
      revenue: v.order_items.reduce((s, i) => s + i.total_price, 0),
      avg_prep_time: v.order_items.length > 0
        ? Math.round(v.order_items.reduce((s, i) => s + i.estimated_prep_time, 0) / v.order_items.length)
        : 0,
    })).sort((a, b) => b.revenue - a.revenue);
  }

  async getPeakHours(from?: string, to?: string) {
    const start = from ? new Date(from) : (() => { const d = new Date(); d.setDate(d.getDate() - 29); return d; })();
    const end = to ? new Date(to) : new Date();

    const orders = await this.prisma.order.findMany({
      where: { created_at: { gte: start, lte: end } },
      select: { created_at: true },
    });

    const map = new Map<string, number>();
    for (const o of orders) {
      const hour = o.created_at.getHours();
      const day = o.created_at.getDay();
      const key = `${day}:${hour}`;
      map.set(key, (map.get(key) ?? 0) + 1);
    }

    return Array.from(map.entries()).map(([key, count]) => {
      const [day, hour] = key.split(':').map(Number);
      return { day_of_week: day, hour, count };
    });
  }

  async getTopItems(from?: string, to?: string, vendorId?: string, limit = 10) {
    const start = from ? new Date(from) : (() => { const d = new Date(); d.setDate(d.getDate() - 29); return d; })();
    const end = to ? new Date(to) : new Date();

    const items = await this.prisma.orderItem.findMany({
      where: {
        created_at: { gte: start, lte: end },
        status: { not: 'rejected' },
        ...(vendorId ? { vendor_id: vendorId } : {}),
      },
      select: { item_name: true, total_price: true, vendor: { select: { name: true } } },
    });

    const map = new Map<string, { count: number; revenue: number; vendor_name: string }>();
    for (const i of items) {
      const existing = map.get(i.item_name) ?? { count: 0, revenue: 0, vendor_name: i.vendor.name };
      existing.count += 1;
      existing.revenue += i.total_price;
      map.set(i.item_name, existing);
    }

    return Array.from(map.entries())
      .map(([item_name, v]) => ({ item_name, ...v }))
      .sort((a, b) => b.count - a.count)
      .slice(0, limit);
  }

  async getPrepTimeReport(from?: string, to?: string, vendorId?: string) {
    const start = from ? new Date(from) : (() => { const d = new Date(); d.setDate(d.getDate() - 29); return d; })();
    const end = to ? new Date(to) : new Date();

    const vendors = await this.prisma.vendor.findMany({
      where: vendorId ? { id: vendorId } : {},
      include: {
        order_items: {
          where: { created_at: { gte: start, lte: end }, status: 'completed' },
          select: { estimated_prep_time: true },
        },
      },
    });

    return vendors.map((v) => {
      const times = v.order_items.map((i) => i.estimated_prep_time).sort((a, b) => a - b);
      const avg = times.length > 0 ? Math.round(times.reduce((s, t) => s + t, 0) / times.length) : 0;
      const p50 = times.length > 0 ? times[Math.floor(times.length * 0.5)] : 0;
      const p90 = times.length > 0 ? times[Math.floor(times.length * 0.9)] : 0;
      return { vendor_id: v.id, vendor_name: v.name, avg_prep_time: avg, p50, p90, sample_count: times.length };
    });
  }

  async getByCuisine(from?: string, to?: string) {
    const start = from ? new Date(from) : (() => { const d = new Date(); d.setDate(d.getDate() - 29); return d; })();
    const end = to ? new Date(to) : new Date();

    const vendors = await this.prisma.vendor.findMany({
      include: {
        order_items: {
          where: { created_at: { gte: start, lte: end }, status: { not: 'rejected' } },
          select: { total_price: true },
        },
      },
    });

    const map = new Map<string, { order_count: number; revenue: number }>();
    for (const v of vendors) {
      const existing = map.get(v.cuisine_type) ?? { order_count: 0, revenue: 0 };
      existing.order_count += v.order_items.length;
      existing.revenue += v.order_items.reduce((s, i) => s + i.total_price, 0);
      map.set(v.cuisine_type, existing);
    }

    return Array.from(map.entries())
      .map(([cuisine_type, v]) => ({ cuisine_type, ...v }))
      .sort((a, b) => b.revenue - a.revenue);
  }

  async getLiveOrders() {
    const orders = await this.prisma.orderItem.findMany({
      where: { status: { in: ['pending', 'accepted', 'preparing', 'ready'] } },
      include: {
        order: { select: { token_number: true, table: { select: { table_number: true } } } },
        vendor: { select: { name: true, booth_color: true } },
        modifiers: { select: { modifier_name: true } },
      },
      orderBy: { created_at: 'asc' },
      take: 20,
    });

    return orders.map((i) => ({
      order_item_id: i.id,
      order_id: i.order_id,
      token_number: i.order.token_number,
      table_number: i.order.table ? String(i.order.table.table_number) : null,
      vendor_name: i.vendor.name,
      booth_color: i.vendor.booth_color,
      item_name: i.item_name,
      quantity: i.quantity,
      status: i.status,
      created_at: i.created_at,
    }));
  }

  // ─── Orders ──────────────────────────────────────────────────────────────────

  async getOrders(from?: string, to?: string, status?: string, vendorId?: string, page = 1, limit = 20) {
    const start = from ? new Date(from) : undefined;
    const end = to ? new Date(to) : undefined;

    const where: Record<string, unknown> = {};
    if (start || end) where.created_at = { ...(start ? { gte: start } : {}), ...(end ? { lte: end } : {}) };
    if (status) where.status = status;
    if (vendorId) where.items = { some: { vendor_id: vendorId } };

    const [total, orders] = await Promise.all([
      this.prisma.order.count({ where }),
      this.prisma.order.findMany({
        where,
        include: {
          table: { select: { table_number: true } },
          items: {
            select: {
              id: true, item_name: true, quantity: true, total_price: true,
              status: true, vendor: { select: { name: true, booth_color: true } },
            },
          },
        },
        orderBy: { created_at: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    return {
      orders: orders.map((o) => ({
        id: o.id,
        token_number: o.token_number,
        table_number: o.table?.table_number ?? null,
        status: o.status,
        subtotal: o.subtotal,
        tax: o.tax_amount,
        total: o.total,
        item_count: o.items.length,
        items: o.items,
        created_at: o.created_at,
      })),
      total,
      page,
      pages: Math.ceil(total / limit),
    };
  }

  async getOrder(id: string) {
    const order = await this.prisma.order.findUnique({
      where: { id },
      include: {
        table: { select: { table_number: true } },
        items: {
          include: {
            vendor: { select: { id: true, name: true, booth_color: true } },
            modifiers: true,
          },
        },
        history: { orderBy: { created_at: 'asc' } },
        promotions: { include: { promotion: true } },
      },
    });
    if (!order) throw new NotFoundException('Order not found');
    return order;
  }

  async updateOrderStatus(actor: JwtUser, id: string, dto: UpdateOrderStatusDto) {
    const order = await this.prisma.order.findUnique({ where: { id } });
    if (!order) throw new NotFoundException('Order not found');

    const updated = await this.prisma.order.update({
      where: { id },
      data: { status: dto.status as never },
    });

    await this.logAudit(actor, 'order.status_update', 'order', id, { from: order.status, to: dto.status, reason: dto.reason });
    return updated;
  }

  async cancelOrder(actor: JwtUser, id: string, dto: CancelOrderDto) {
    const order = await this.prisma.order.findUnique({ where: { id } });
    if (!order) throw new NotFoundException('Order not found');
    if (order.status === 'completed') throw new BadRequestException('Cannot cancel completed order');

    await this.prisma.order.update({ where: { id }, data: { status: 'cancelled' } });
    await this.prisma.orderItem.updateMany({ where: { order_id: id, status: { not: 'completed' } }, data: { status: 'rejected', reject_reason: dto.reason } });
    await this.logAudit(actor, 'order.cancel', 'order', id, { reason: dto.reason });
    return { id, status: 'cancelled' };
  }

  async exportOrders(from?: string, to?: string, status?: string) {
    const { orders } = await this.getOrders(from, to, status, undefined, 1, 10000);
    const header = 'token,table,status,subtotal,tax,total,items,created_at\n';
    const rows = orders.map((o) =>
      `${o.token_number},${o.table_number ?? ''},${o.status},${o.subtotal.toFixed(2)},${(o.tax ?? 0).toFixed(2)},${o.total.toFixed(2)},${o.item_count},"${o.created_at}"`
    );
    return header + rows.join('\n');
  }

  // ─── Vendors (Admin) ─────────────────────────────────────────────────────────

  async getVendors(status?: string, page = 1, limit = 20) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const vendors = await this.prisma.vendor.findMany({
      where: status ? { status: status as never } : {},
      include: {
        order_items: {
          where: { created_at: { gte: today } },
          select: { total_price: true, status: true },
        },
        _count: { select: { users: true } },
      },
      orderBy: { booth_number: 'asc' },
      skip: (page - 1) * limit,
      take: limit,
    });

    return vendors.map((v) => ({
      id: v.id,
      name: v.name,
      cuisine_type: v.cuisine_type,
      booth_number: v.booth_number,
      booth_color: v.booth_color,
      status: v.status,
      is_accepting_orders: v.is_accepting_orders,
      staff_count: v._count.users,
      revenue_today: v.order_items.reduce((s, i) => s + i.total_price, 0),
      order_count_today: v.order_items.length,
    }));
  }

  async createVendor(actor: JwtUser, dto: CreateVendorDto) {
    const existing = await this.prisma.vendor.findFirst({ where: { booth_number: dto.booth_number } });
    if (existing) throw new ConflictException('Booth number already in use');

    const slug = dto.name.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');

    const vendor = await this.prisma.vendor.create({
      data: {
        name: dto.name,
        slug: `${slug}-${dto.booth_number}`,
        cuisine_type: dto.cuisine_type,
        booth_number: dto.booth_number,
        booth_color: dto.booth_color,
      },
    });

    await this.logAudit(actor, 'vendor.create', 'vendor', vendor.id, { name: dto.name });
    return vendor;
  }

  async updateVendor(actor: JwtUser, id: string, dto: UpdateVendorDto) {
    const vendor = await this.prisma.vendor.findUnique({ where: { id } });
    if (!vendor) throw new NotFoundException('Vendor not found');
    const updated = await this.prisma.vendor.update({ where: { id }, data: dto as Record<string, unknown> });
    await this.logAudit(actor, 'vendor.update', 'vendor', id, dto as unknown as Record<string, unknown>);
    return updated;
  }

  async setVendorStatus(actor: JwtUser, id: string, dto: VendorStatusDto) {
    const vendor = await this.prisma.vendor.findUnique({ where: { id } });
    if (!vendor) throw new NotFoundException('Vendor not found');
    const updated = await this.prisma.vendor.update({
      where: { id },
      data: { status: dto.status, is_accepting_orders: dto.status === 'online' },
    });
    await this.logAudit(actor, 'vendor.status_change', 'vendor', id, { status: dto.status });
    return { id: updated.id, status: updated.status };
  }

  async deleteVendor(actor: JwtUser, id: string) {
    await this.prisma.vendor.update({ where: { id }, data: { status: 'suspended' } });
    await this.logAudit(actor, 'vendor.delete', 'vendor', id, {});
    return { success: true };
  }

  async getVendorStaff(vendorId: string) {
    const users = await this.prisma.user.findMany({
      where: { vendor_id: vendorId },
      select: { id: true, full_name: true, email: true, role: true, is_active: true, created_at: true },
    });
    const pins = await this.prisma.staffPin.findMany({
      where: { vendor_id: vendorId },
      select: { id: true, label: true, role: true, is_active: true },
    });
    return { users, pins };
  }

  async removeStaff(actor: JwtUser, vendorId: string, userId: string) {
    // This used to deactivate whatever `userId` was passed, without checking that the
    // user belonged to the named booth, was not a super admin, or even existed — so one
    // request could lock out every other account in the system.
    if (userId === actor.id) {
      throw new ForbiddenException('You cannot remove your own account');
    }

    const staff = await this.prisma.user.findFirst({
      where: { id: userId, vendor_id: vendorId },
      select: { id: true, role: true },
    });
    if (!staff) {
      throw new NotFoundException('Staff member not found for this vendor');
    }
    if (staff.role === 'super_admin') {
      throw new ForbiddenException('A super admin cannot be removed as booth staff');
    }

    await this.prisma.user.update({
      // Scoped to the pair, so a concurrent reassignment cannot widen the write.
      where: { id: userId, vendor_id: vendorId },
      data: { is_active: false },
    });
    await this.logAudit(actor, 'staff.remove', 'user', userId, { vendor_id: vendorId });
    return { success: true };
  }

  // ─── Finance ─────────────────────────────────────────────────────────────────

  async getDailySummary(from?: string, to?: string) {
    const start = from ? new Date(from) : (() => { const d = new Date(); d.setDate(d.getDate() - 29); return d; })();
    const end = to ? new Date(to) : new Date();

    const orders = await this.prisma.order.findMany({
      where: { created_at: { gte: start, lte: end }, status: { not: 'cancelled' } },
      select: { subtotal: true, tax_amount: true, total: true, created_at: true },
    });

    const map = new Map<string, { total_orders: number; gross_revenue: number; tax_collected: number; net_revenue: number }>();
    for (const o of orders) {
      const date = o.created_at.toISOString().slice(0, 10);
      const existing = map.get(date) ?? { total_orders: 0, gross_revenue: 0, tax_collected: 0, net_revenue: 0 };
      existing.total_orders += 1;
      existing.gross_revenue += o.total;
      existing.tax_collected += o.tax_amount;
      existing.net_revenue += o.subtotal;
      map.set(date, existing);
    }

    return Array.from(map.entries())
      .map(([date, v]) => ({ date, ...v }))
      .sort((a, b) => a.date.localeCompare(b.date));
  }

  async getRevenueByVendor(from?: string, to?: string) {
    const start = from ? new Date(from) : (() => { const d = new Date(); d.setDate(d.getDate() - 29); return d; })();
    const end = to ? new Date(to) : new Date();

    // Item totals are tax-exclusive. This method used to report `tax = revenue * 0.0825`
    // and `net = revenue * (1 - 0.0825)` from a hard-coded constant, so it understated
    // every booth's takings by the tax rate and double-counted tax against the daily
    // summary, which uses the stored `tax_amount`. The stored tax is apportioned across
    // the order's items instead, so the by-vendor tab reconciles with the daily tab.
    const items = await this.prisma.orderItem.findMany({
      where: {
        created_at: { gte: start, lte: end },
        status: { not: 'rejected' },
        order: { status: { not: 'cancelled' } },
      },
      select: {
        total_price: true,
        vendor_id: true,
        vendor: { select: { name: true } },
        order: { select: { subtotal: true, tax_amount: true, id: true } },
      },
    });

    const byVendor = new Map<
      string,
      { vendor_id: string; vendor_name: string; order_ids: Set<string>; net: number; tax: number }
    >();

    for (const item of items) {
      const entry = byVendor.get(item.vendor_id) ?? {
        vendor_id: item.vendor_id,
        vendor_name: item.vendor.name,
        order_ids: new Set<string>(),
        net: 0,
        tax: 0,
      };
      entry.order_ids.add(item.order.id);
      entry.net += item.total_price;
      // Share of the order's stored tax, by this line's share of the order subtotal.
      if (item.order.subtotal > 0) {
        entry.tax += item.order.tax_amount * (item.total_price / item.order.subtotal);
      }
      byVendor.set(item.vendor_id, entry);
    }

    return Array.from(byVendor.values())
      .map((v) => {
        const net = money(v.net);
        const tax = money(v.tax);
        return {
          vendor_id: v.vendor_id,
          vendor_name: v.vendor_name,
          // Distinct orders the booth appeared in, not order lines.
          orders: v.order_ids.size,
          revenue: money(net + tax),
          tax,
          net,
        };
      })
      .sort((a, b) => b.revenue - a.revenue);
  }

  async getCashLog(date?: string, page = 1, limit = 20, from?: string, to?: string) {
    let where: Record<string, unknown> = {};
    if (from || to) {
      where = { created_at: { ...(from ? { gte: new Date(from) } : {}), ...(to ? { lte: new Date(to + 'T23:59:59') } : {}) } };
    } else if (date) {
      where = { created_at: { gte: new Date(date), lt: new Date(new Date(date).getTime() + 86400000) } };
    }

    const [total, logs] = await Promise.all([
      this.prisma.cashLog.count({ where }),
      this.prisma.cashLog.findMany({
        where,
        include: { order: { select: { token_number: true } } },
        orderBy: { created_at: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    return {
      logs: logs.map((l) => ({ id: l.id, order_id: l.order_id, token_number: l.order.token_number, amount: l.amount, collected_by: l.collected_by, notes: l.notes, created_at: l.created_at })),
      total,
      page,
      pages: Math.ceil(total / limit),
    };
  }

  async createCashLog(actor: JwtUser, dto: CashLogDto) {
    const order = await this.prisma.order.findUnique({ where: { id: dto.order_id } });
    if (!order) throw new NotFoundException('Order not found');
    const log = await this.prisma.cashLog.create({ data: dto });
    await this.logAudit(actor, 'cash.log', 'cash_log', log.id, { order_id: dto.order_id, amount: dto.amount });
    return log;
  }

  // ─── Promotions ──────────────────────────────────────────────────────────────

  async getPromotions(active?: boolean, page = 1, limit = 20) {
    const where = active !== undefined ? { is_active: active } : {};
    const [total, promotions] = await Promise.all([
      this.prisma.promotion.count({ where }),
      this.prisma.promotion.findMany({
        where,
        orderBy: { created_at: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);
    return { promotions, total, page, pages: Math.ceil(total / limit) };
  }

  async createPromotion(actor: JwtUser, dto: CreatePromotionDto) {
    const existing = await this.prisma.promotion.findFirst({ where: { code: dto.code.toUpperCase() } });
    if (existing) throw new ConflictException('Promo code already exists');
    const promo = await this.prisma.promotion.create({
      data: { ...dto, code: dto.code.toUpperCase(), valid_from: new Date(dto.valid_from), valid_to: new Date(dto.valid_to) },
    });
    await this.logAudit(actor, 'promotion.create', 'promotion', promo.id, { code: promo.code });
    return promo;
  }

  async updatePromotion(actor: JwtUser, id: string, dto: UpdatePromotionDto) {
    const promo = await this.prisma.promotion.findUnique({ where: { id } });
    if (!promo) throw new NotFoundException('Promotion not found');
    const data: Record<string, unknown> = { ...dto };
    if (dto.valid_from) data.valid_from = new Date(dto.valid_from);
    if (dto.valid_to) data.valid_to = new Date(dto.valid_to);
    const updated = await this.prisma.promotion.update({ where: { id }, data });
    await this.logAudit(actor, 'promotion.update', 'promotion', id, dto as unknown as Record<string, unknown>);
    return updated;
  }

  async togglePromotion(actor: JwtUser, id: string) {
    const promo = await this.prisma.promotion.findUnique({ where: { id } });
    if (!promo) throw new NotFoundException('Promotion not found');
    const updated = await this.prisma.promotion.update({ where: { id }, data: { is_active: !promo.is_active } });
    await this.logAudit(actor, 'promotion.toggle', 'promotion', id, { is_active: updated.is_active });
    return { id: updated.id, is_active: updated.is_active };
  }

  async deletePromotion(actor: JwtUser, id: string) {
    await this.prisma.promotion.delete({ where: { id } });
    await this.logAudit(actor, 'promotion.delete', 'promotion', id, {});
    return { success: true };
  }

  async getPromotionStats(id: string) {
    const promo = await this.prisma.promotion.findUnique({ where: { id } });
    if (!promo) throw new NotFoundException('Promotion not found');
    const uses = await this.prisma.orderPromotion.findMany({
      where: { promotion_id: id },
      include: { order: { select: { token_number: true, total: true, created_at: true } } },
    });
    return {
      uses: uses.length,
      total_discount: uses.reduce((s, u) => s + u.discount_amount, 0),
      orders: uses.map((u) => ({ order_id: u.order_id, token_number: u.order.token_number, discount: u.discount_amount, order_total: u.order.total, date: u.order.created_at })),
    };
  }

  // validatePromoCode lived here as a second implementation of the promo rules, behind
  // a route the global guard made unreachable. The menu module's POST /promos/validate is
  // the one public validator; OrdersService.create re-checks the same rules when the
  // order is placed.

  // ─── Audit Log ───────────────────────────────────────────────────────────────

  async getAuditLog(from?: string, to?: string, actorId?: string, action?: string, page = 1, limit = 30) {
    const where: Record<string, unknown> = {};
    if (from || to) where.created_at = { ...(from ? { gte: new Date(from) } : {}), ...(to ? { lte: new Date(to) } : {}) };
    if (actorId) where.actor_id = actorId;
    if (action) where.action = { contains: action };

    const [total, logs] = await Promise.all([
      this.prisma.auditLog.count({ where }),
      this.prisma.auditLog.findMany({
        where,
        orderBy: { created_at: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    return { logs, total, page, pages: Math.ceil(total / limit) };
  }

  // ─── User Management ─────────────────────────────────────────────────────────

  async getUsers(role?: string, page = 1, limit = 20) {
    // super_admin accounts are never listed here, even if explicitly requested
    const where: Record<string, unknown> = { role: { not: 'super_admin' } };
    if (role && role !== 'super_admin') where.role = role;

    const [users, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        select: { id: true, full_name: true, email: true, role: true, is_active: true, vendor_id: true, created_at: true,
          vendor: { select: { name: true, booth_number: true } } },
        orderBy: { created_at: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.user.count({ where }),
    ]);

    return { users, total, page, pages: Math.ceil(total / limit) };
  }

  async createUser(actor: JwtUser, dto: CreateUserDto) {
    this.assertRoleGrantAllowed(actor, dto.role);

    const exists = await this.prisma.user.findUnique({ where: { email: dto.email } });
    if (exists) throw new ConflictException('Email already in use');

    const bcrypt = await import('bcrypt');
    const password_hash = await bcrypt.hash(dto.password, 10);
    const supabase_id = await this.provisionSupabaseAuthUser(dto.email, dto.password, 'admin-created');

    // If the local insert fails the Supabase auth account would be left orphaned, and
    // the next attempt with the same e-mail would fail there instead, with a message the
    // admin cannot act on. Roll the auth account back on failure.
    try {
      const user = await this.prisma.user.create({
        data: { full_name: dto.full_name, email: dto.email, password_hash, role: dto.role as never, vendor_id: dto.vendor_id ?? null, is_active: true, supabase_id },
        select: { id: true, full_name: true, email: true, role: true, is_active: true, created_at: true },
      });
      await this.logAudit(actor, 'user.create', 'user', user.id, { email: user.email, role: user.role });
      return user;
    } catch (err) {
      await this.deleteSupabaseAuthUser(supabase_id);
      throw err;
    }
  }

  async updateUser(actor: JwtUser, userId: string, dto: UpdateUserDto) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');

    this.assertRoleGrantAllowed(actor, dto.role, userId);
    // An existing super admin may only be edited by another super admin.
    if (user.role === 'super_admin' && actor.role !== 'super_admin') {
      throw new ForbiddenException('Only a super admin can modify a super admin account');
    }

    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: { ...(dto.full_name ? { full_name: dto.full_name } : {}), ...(dto.role ? { role: dto.role as never } : {}), ...(dto.is_active !== undefined ? { is_active: dto.is_active } : {}) },
      select: { id: true, full_name: true, email: true, role: true, is_active: true },
    });
    await this.logAudit(actor, 'user.update', 'user', userId, dto as Record<string, unknown>);
    return updated;
  }

  async createStaffForVendor(actor: JwtUser, vendorId: string, dto: CreateStaffDto) {
    const vendor = await this.prisma.vendor.findUnique({ where: { id: vendorId } });
    if (!vendor) throw new NotFoundException('Vendor not found');

    const exists = await this.prisma.user.findUnique({ where: { email: dto.email } });
    if (exists) throw new ConflictException('Email already in use');

    this.assertRoleGrantAllowed(actor, dto.role);

    const bcrypt = await import('bcrypt');
    // The account password used to be the shared default `changeme123` or — worse — the
    // 4–6 digit PIN typed into the same form, leaving the booth's e-mail login guessable
    // in ten thousand tries. The PIN is for the KDS pad only; it is never a password.
    const password = this.generateInitialPassword();
    const password_hash = await bcrypt.hash(password, 10);
    const supabase_id = await this.provisionSupabaseAuthUser(dto.email, password, 'staff-created');

    let user;
    try {
      user = await this.prisma.user.create({
        data: { full_name: dto.name, email: dto.email, password_hash, role: dto.role as never, vendor_id: vendorId, is_active: true, supabase_id },
        select: { id: true, full_name: true, email: true, role: true, is_active: true },
      });
    } catch (err) {
      await this.deleteSupabaseAuthUser(supabase_id);
      throw err;
    }

    // The staff member sets their own password from the e-mailed link. The generated
    // one is never returned to the admin and never shown on screen.
    await this.sendPasswordSetupEmail(dto.email);

    await this.logAudit(actor, 'staff.create', 'user', user.id, { vendor_id: vendorId, role: dto.role });
    return user;
  }

  /**
   * Sends a set-password link so a new account is never usable with a password the
   * admin chose or a PIN. On local dev there is no mailer, so this is a no-op and the
   * seeded local password path is used instead.
   */
  private async sendPasswordSetupEmail(email: string): Promise<void> {
    if (this.isLocalDev()) return;
    const redirectTo = `${this.config.get<string>('frontendUrl') ?? ''}/vendor/login`;
    const { error } = await this.supabase.auth.resetPasswordForEmail(email, { redirectTo });
    if (error) {
      // The account exists and is valid; failing to mail is not a reason to roll it back.
      // The admin can re-send from the staff list.
      console.error(`Failed to send password setup e-mail to ${email}: ${error.message}`);
    }
  }

  // ─── System Settings ─────────────────────────────────────────────────────────

  async getSystemSettings() {
    const config = await this.prisma.foodVillage.findFirst();
    return config ?? { name: 'Food Port', tax_rate: 0.0825 };
  }

  async updateSystemSettings(actor: JwtUser, dto: SystemSettingsDto) {
    const config = await this.prisma.foodVillage.findFirst();
    const data: Record<string, unknown> = {};
    if (dto.food_village_name) data.name = dto.food_village_name;
    if (dto.tax_rate !== undefined) data.tax_rate = dto.tax_rate;

    let updated;
    if (config) {
      updated = await this.prisma.foodVillage.update({ where: { id: config.id }, data });
    } else {
      updated = await this.prisma.foodVillage.create({ data: { name: dto.food_village_name ?? 'Food Port', tax_rate: dto.tax_rate ?? 0.0825 } });
    }
    // Drop the cached tax rate so the next order prices with the new one.
    this.settings.invalidate();
    await this.logAudit(actor, 'settings.update', 'config', updated.id, dto as Record<string, unknown>);
    return updated;
  }

  // ─── Vendor Detail (deep dive) ────────────────────────────────────────────────

  async getVendorDetail(id: string) {
    const vendor = await this.prisma.vendor.findUnique({
      where: { id },
      include: {
        categories: { include: { items: { where: { is_deleted: false }, select: { id: true, name: true, price: true, is_available: true } } } },
        users: { select: { id: true, full_name: true, email: true, role: true, is_active: true } },
        staff_pins: { select: { id: true, label: true, role: true, is_active: true } },
      },
    });
    if (!vendor) throw new NotFoundException('Vendor not found');

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const [ordersToday, revenueData, totalOrders] = await Promise.all([
      this.prisma.order.count({ where: { items: { some: { vendor_id: id } }, created_at: { gte: today } } }),
      this.prisma.orderItem.aggregate({
        where: { vendor_id: id },
        _sum: { total_price: true },
      }),
      this.prisma.order.count({ where: { items: { some: { vendor_id: id } } } }),
    ]);

    const { staff_pins, ...rest } = vendor;
    return {
      ...rest,
      staffPins: staff_pins,
      stats: {
        orders_today: ordersToday,
        total_orders: totalOrders,
        total_revenue: Math.round((revenueData._sum.total_price ?? 0) * 100) / 100,
      },
    };
  }

  // ─── Health ──────────────────────────────────────────────────────────────────

  async getHealth() {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return { status: 'ok', db: 'ok', timestamp: new Date().toISOString() };
    } catch {
      return { status: 'degraded', db: 'error', timestamp: new Date().toISOString() };
    }
  }

  // ─── Private helpers ─────────────────────────────────────────────────────────

  private async logAudit(actor: JwtUser, action: string, entityType: string, entityId: string, metadata: Record<string, unknown>) {
    await this.prisma.auditLog.create({
      data: {
        actor_id: actor.id,
        actor_name: actor.full_name ?? actor.email ?? 'system',
        actor_role: actor.role,
        action,
        entity_type: entityType,
        entity_id: entityId,
        metadata: metadata as never,
      },
    });
  }
}
