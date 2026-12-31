import { Controller, HttpCode, Post } from '@nestjs/common';
import type { LiveTicket } from '@taxi/shared';
import { CurrentStaff, Roles } from '../auth/auth.guard.js';
import type { AuthStaff } from '../auth/staff-sessions.service.js';
import { TokensService } from '../auth/tokens.service.js';

/** Cookie входа выдана только для /v1/admin, поэтому для WebSocket нужен отдельный пропуск. */
@Controller('admin/live')
export class AdminLiveController {
  constructor(private readonly tokens: TokensService) {}

  @Post()
  @HttpCode(200)
  @Roles('dispatcher', 'moderator', 'admin')
  async ticket(@CurrentStaff() { sessionId }: AuthStaff): Promise<LiveTicket> {
    return { token: await this.tokens.signLive(sessionId) };
  }
}
