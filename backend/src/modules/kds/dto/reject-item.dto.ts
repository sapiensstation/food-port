import { IsString, IsIn, MaxLength, ValidateIf } from 'class-validator';

/**
 * The reasons a kitchen can refuse an item. These must stay in step with the KDS
 * screen's own list: it offered "Item unavailable / Out of stock / Kitchen closed /
 * Other" and sent those labels verbatim, while this DTO accepted only three unrelated
 * values — so every rejection came back 400 and the kitchen could not refuse an item it
 * could not make.
 */
export const REJECT_REASONS = [
  'item_unavailable',
  'out_of_stock',
  'kitchen_closed',
  'equipment_issue',
  'custom',
] as const;

export type RejectReason = (typeof REJECT_REASONS)[number];

/** Human-readable text stored on the order item for each reason. */
export const REJECT_REASON_LABELS: Record<Exclude<RejectReason, 'custom'>, string> = {
  item_unavailable: 'Item unavailable',
  out_of_stock: 'Out of stock',
  kitchen_closed: 'Kitchen closed',
  equipment_issue: 'Equipment issue',
};

export class RejectItemDto {
  @IsIn(REJECT_REASONS as unknown as string[])
  reason: RejectReason;

  @ValidateIf((o: RejectItemDto) => o.reason === 'custom')
  @IsString()
  @MaxLength(200)
  custom_reason?: string;
}
