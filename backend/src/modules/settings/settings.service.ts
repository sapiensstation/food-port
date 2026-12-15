import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';

/** Used only when no `food_village` row exists yet — a fresh, unseeded database. */
const FALLBACK_SETTINGS = {
  name: 'Food Port',
  tagline: null as string | null,
  tax_rate: 0.0825,
  currency: 'USD',
  timezone: 'America/Chicago',
};

export interface PublicSettings {
  name: string;
  tagline: string | null;
  tax_rate: number;
  currency: string;
  timezone: string;
}

/**
 * The single source of truth for food court settings.
 *
 * The tax rate used to be a hard-coded 0.0825 in three places — OrdersService, the
 * browser cart store, and the per-vendor finance report — while `FoodVillage.tax_rate`
 * was editable from the admin Settings screen and read by nothing. Changing the rate
 * changed no order and quietly disagreed with the receipt.
 *
 * Reads are cached briefly: every order needs the rate, and it changes about once a year.
 */
@Injectable()
export class SettingsService {
  private static readonly CACHE_TTL_MS = 60_000;

  private cached: PublicSettings | null = null;
  private cachedAt = 0;

  constructor(private prisma: PrismaService) {}

  async getSettings(): Promise<PublicSettings> {
    const now = Date.now();
    if (this.cached && now - this.cachedAt < SettingsService.CACHE_TTL_MS) {
      return this.cached;
    }

    const row = await this.prisma.foodVillage.findFirst();
    this.cached = {
      name: row?.name ?? FALLBACK_SETTINGS.name,
      tagline: row?.tagline ?? FALLBACK_SETTINGS.tagline,
      tax_rate: row?.tax_rate ?? FALLBACK_SETTINGS.tax_rate,
      currency: FALLBACK_SETTINGS.currency,
      timezone: FALLBACK_SETTINGS.timezone,
    };
    this.cachedAt = now;
    return this.cached;
  }

  async getTaxRate(): Promise<number> {
    return (await this.getSettings()).tax_rate;
  }

  /** Called when the admin saves settings, so the new rate takes effect immediately. */
  invalidate(): void {
    this.cached = null;
    this.cachedAt = 0;
  }
}
