import { Controller, Get, SetMetadata } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { SettingsService } from './settings.service';

const Public = () => SetMetadata('isPublic', true);

/**
 * Public food court settings. The customer cart needs the tax rate to quote a total
 * that matches what the API will charge; it previously carried its own hard-coded
 * 0.0825 and a hard-coded "Tax (8.25%)" label.
 */
@SkipThrottle({ auth: true, order: true })
@ApiTags('Settings')
@Controller('settings')
export class SettingsController {
  constructor(private settingsService: SettingsService) {}

  @Public()
  @Get()
  getSettings() {
    return this.settingsService.getSettings();
  }
}
