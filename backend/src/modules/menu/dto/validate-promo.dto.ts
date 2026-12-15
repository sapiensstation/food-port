import { IsNumber, IsOptional, IsString, IsUUID, Length, Min } from 'class-validator';

/**
 * The route took an untyped body, so the global pipe validated nothing: a missing `code`
 * made `code.toUpperCase()` throw a 500, and a string `subtotal` was compared against a
 * number. Being public and unthrottled it was also a code-guessing oracle.
 */
export class ValidatePromoCodeDto {
  @IsString()
  @Length(1, 64)
  code: string;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  subtotal: number;

  /** Present when the cart holds items from a single booth, for booth-specific codes. */
  @IsOptional()
  @IsUUID()
  vendor_id?: string;
}
