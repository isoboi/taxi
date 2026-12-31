import {
  ConnectedSocket,
  MessageBody,
  type OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
} from '@nestjs/websockets';
import { Logger } from '@nestjs/common';
import { roomOf, type Watch, watchSchema } from '@taxi/shared';
import type { DefaultEventsMap, Server, Socket } from 'socket.io';
import { z } from 'zod';
import {
  LiveService,
  sessionRoom,
  STAFF_ROOM,
  userRoom,
  workerRoom,
} from '../../common/live.service.js';
import { Public } from '../auth/auth.guard.js';
import { SessionsService } from '../auth/sessions.service.js';
import { StaffSessionsService } from '../auth/staff-sessions.service.js';
import { TokensService } from '../auth/tokens.service.js';
import { SeatsService } from '../trips/seats.service.js';

interface SocketData {
  /** null: сотрудник. Он только слушает, подписок у него нет. */
  userId: string | null;
  /** Просьбы одного телефона идут по очереди: «не слушать» не обгонит «слушать». */
  queue: Promise<unknown>;
}
type LiveSocket = Socket<DefaultEventsMap, DefaultEventsMap, DefaultEventsMap, SocketData>;

/** Экранов в приложении открыто немного. Больше просит только тот, кто нас проверяет. */
const MAX_ROOMS = 30;
const authSchema = z.object({ token: z.string() });

// AuthGuard читает заголовок запроса, а здесь его нет: вход уже проверен при подключении, в enter()
@Public()
@WebSocketGateway({
  // без опроса по HTTP: он требует, чтобы телефон попадал всегда на один и тот же сервер
  transports: ['websocket'],
  serveClient: false,
  maxHttpBufferSize: 10_000,
})
export class LiveGateway implements OnGatewayInit<Server> {
  private readonly logger = new Logger(LiveGateway.name);

  constructor(
    private readonly live: LiveService,
    private readonly sessions: SessionsService,
    private readonly seats: SeatsService,
    private readonly tokens: TokensService,
    private readonly staffSessions: StaffSessionsService,
  ) {}

  afterInit(server: Server): void {
    server.use((socket: LiveSocket, next) => {
      this.enter(socket).then(
        (isAllowed) => next(isAllowed ? undefined : new Error('UNAUTHORIZED')),
        (error: unknown) => {
          this.logger.error(`Вход в WebSocket не проверен: ${String(error)}`);
          next(new Error('INTERNAL'));
        },
      );
    });
    this.live.attach(server);
  }

  /** true: о переменах сообщим. false: сюда нельзя, приложение спрашивает само. */
  @SubscribeMessage('watch')
  watch(@ConnectedSocket() socket: LiveSocket, @MessageBody() body: unknown): Promise<boolean> {
    return this.inTurn(socket, async () => {
      const { data: watch } = watchSchema.safeParse(body);
      if (!watch || socket.rooms.size >= MAX_ROOMS) return false;
      if (!(await this.canWatch(watch, socket.data.userId))) return false;
      await socket.join(roomOf(watch));
      return true;
    });
  }

  @SubscribeMessage('unwatch')
  unwatch(@ConnectedSocket() socket: LiveSocket, @MessageBody() body: unknown): Promise<boolean> {
    return this.inTurn(socket, async () => {
      const { data: watch } = watchSchema.safeParse(body);
      if (watch) await socket.leave(roomOf(watch));
      return watch !== undefined;
    });
  }

  private async enter(socket: LiveSocket): Promise<boolean> {
    const auth = authSchema.safeParse(socket.handshake.auth);
    if (!auth.success) return false;
    const { token } = auth.data;
    const staffSessionId = await this.tokens.verifyLive(token);
    if (staffSessionId) return this.enterStaff(socket, staffSessionId);
    const claims = await this.sessions.check(token);
    if (!claims) return false;
    socket.data = { userId: claims.userId, queue: Promise.resolve() };
    await socket.join([userRoom(claims.userId), sessionRoom(claims.sessionId)]);
    // вышли, пока мы проверяли: отключение этот телефон ещё не застало
    return (await this.sessions.check(token)) !== null;
  }

  private async enterStaff(socket: LiveSocket, id: string): Promise<boolean> {
    const find = async () => {
      const current = await this.staffSessions.find({ id });
      return current?.next === null ? current.staff : null;
    };
    const staff = await find();
    if (!staff) return false;
    socket.data = { userId: null, queue: Promise.resolve() };
    await socket.join([STAFF_ROOM, workerRoom(staff.id)]);
    // вышли, пока мы проверяли
    return (await find()) !== null;
  }

  /** Список машин видит любой вошедший, поездку те же, кому её отдаёт GET /trips/:id. */
  private async canWatch(watch: Watch, userId: string | null): Promise<boolean> {
    if (userId === null) return false;
    return watch.kind === 'cars' || this.seats.canView(watch.tripId, userId);
  }

  private inTurn(socket: LiveSocket, job: () => Promise<boolean>): Promise<boolean> {
    const result = socket.data.queue.then(job).catch((error: unknown) => {
      this.logger.error(`Подписка не удалась: ${String(error)}`);
      return false;
    });
    socket.data.queue = result;
    return result;
  }
}
