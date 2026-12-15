import { Controller, Get, Post, Body, Param, Query, SetMetadata, HttpCode, HttpStatus } from '@nestjs/common';
import { ApiTags, ApiQuery } from '@nestjs/swagger';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import { MenuService } from './menu.service';
import { ValidatePromoCodeDto } from './dto/validate-promo.dto';

const Public = () => SetMetadata('isPublic', true);

@SkipThrottle({ auth: true, order: true })
@ApiTags('Menu')
@Controller()
export class MenuController {
  constructor(private menuService: MenuService) {}

  @Public()
  @Get('vendors')
  @ApiQuery({ name: 'status', required: false })
  getVendors(@Query('status') status?: string) {
    return this.menuService.getVendors(status);
  }

  @Public()
  @Get('vendors/:vendorId/menu')
  @ApiQuery({ name: 'available', required: false, type: Boolean })
  getVendorMenu(
    @Param('vendorId') vendorId: string,
    @Query('available') available?: string,
  ) {
    const availableBool = available === undefined ? true : available !== 'false';
    return this.menuService.getVendorMenu(vendorId, availableBool);
  }

  @Public()
  @Get('vendors/:vendorId/categories')
  getVendorCategories(@Param('vendorId') vendorId: string) {
    return this.menuService.getVendorCategories(vendorId);
  }

  @Public()
  @Get('menu-items/:itemId')
  getMenuItemDetail(@Param('itemId') itemId: string) {
    return this.menuService.getMenuItemDetail(itemId);
  }

  // Throttled per IP: a public validator that answers "valid"/"invalid" for an arbitrary
  // string is a code-guessing oracle, and this route used to skip the limiter entirely.
  @Public()
  @SkipThrottle({ auth: false, order: true })
  @Throttle({ auth: { ttl: 60000, limit: 10 } })
  @Post('promos/validate')
  @HttpCode(HttpStatus.OK)
  validatePromo(@Body() dto: ValidatePromoCodeDto) {
    return this.menuService.validatePromoCode(dto);
  }
}
