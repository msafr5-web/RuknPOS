import { Controller, Get } from '@nestjs/common';

@Controller()
export class AppController {
  @Get()
  root() {
    return { name: 'RuknPOS API', status: 'ok' };
  }

  @Get('health')
  health() {
    return { status: 'ok' };
  }
}
