import { IsString, IsUUID, Matches } from 'class-validator';

export class PinLoginDto {
  @IsUUID()
  vendor_id: string;

  // Must agree with VendorService.createStaffPin, which accepts 4–6 digits. Pinning
  // this to exactly 4 locked out every booth that set a 5- or 6-digit PIN.
  @IsString()
  @Matches(/^\d{4,6}$/, { message: 'pin must be 4 to 6 digits' })
  pin: string;
}
