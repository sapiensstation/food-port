import { IsString, IsArray, IsUUID, IsOptional, ValidateNested, IsInt, Min, MaxLength, ArrayMinSize } from 'class-validator';
import { Type } from 'class-transformer';

export class CartModifierDto {
  @IsUUID()
  modifier_id: string;

  @IsInt()
  @Min(1)
  quantity: number;
}

export class CartItemDto {
  @IsUUID()
  menu_item_id: string;

  @IsUUID()
  vendor_id: string;

  @IsInt()
  @Min(1)
  quantity: number;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CartModifierDto)
  modifiers: CartModifierDto[];

  @IsOptional()
  @IsString()
  @MaxLength(200)
  special_instructions?: string;
}

export class CreateOrderDto {
  @IsUUID()
  session_id: string;

  @IsOptional()
  @IsString()
  table_id?: string;

  @IsOptional()
  @IsUUID()
  waiter_id?: string;

  @IsString()
  idempotency_key: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CartItemDto)
  items: CartItemDto[];

  /**
   * The promotion the cart validated. The cart always sent this field while the DTO did
   * not declare it, and the global pipe runs with `forbidNonWhitelisted: true` — so every
   * order placed with a promo code came back 400 "property promotion_id should not exist"
   * and the customer could only get through by removing the code.
   *
   * Only the id travels: the discount is recomputed server-side in OrdersService.create.
   */
  @IsOptional()
  @IsUUID()
  promotion_id?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  special_notes?: string;
}
