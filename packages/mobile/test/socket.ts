/** Вместо socket.io-client в тестах приложений: сервером событий управляет сам тест. */
type Handler = (...args: never[]) => void;

export const server = {
  /** Пускать ли. Строка: отказ с этим кодом. По умолчанию связи нет, работает опрос. */
  answer: 'НЕТ СВЯЗИ' as true | string,
  canWatch: true,
  sockets: [] as FakeSocket[],
  tokens: [] as unknown[],
  asked: [] as [string, unknown][],
  reset() {
    Object.assign(server, { answer: 'НЕТ СВЯЗИ', canWatch: true });
    for (const list of [server.sockets, server.tokens, server.asked]) list.length = 0;
  },
  send(name: string, data: unknown) {
    for (const socket of server.sockets) if (socket.connected) socket.fire(name, data);
  },
  /** Сервер закрыл вход. */
  kick() {
    for (const socket of server.sockets) socket.drop();
  },
};

class FakeSocket {
  connected = false;
  active = false;
  private readonly handlers = new Map<string, Handler>();

  constructor(private readonly auth: (done: (data: { token: unknown }) => void) => void) {}

  on(name: string, handler: Handler) {
    this.handlers.set(name, handler);
  }
  fire(name: string, ...args: unknown[]) {
    this.handlers.get(name)?.(...(args as never[]));
  }
  connect() {
    this.auth(({ token }) => server.tokens.push(token));
    this.connected = server.answer === true;
    if (this.connected) this.fire('connect');
    // нет сети: настоящая библиотека повторяет сама
    this.active = server.answer === 'НЕТ СВЯЗИ';
    if (!this.connected) this.fire('connect_error', new Error(String(server.answer)));
  }
  drop() {
    if (!this.connected) return;
    this.connected = false;
    this.fire('disconnect', 'io server disconnect');
  }
  disconnect() {
    this.connected = false;
  }
  removeAllListeners() {
    this.handlers.clear();
  }
  timeout() {
    return this;
  }
  emit(name: string, body: unknown, done?: (error: null, isAllowed: boolean) => void) {
    server.asked.push([name, body]);
    done?.(null, server.canWatch);
  }
}

export function io(_url: string, { auth }: { auth: ConstructorParameters<typeof FakeSocket>[0] }) {
  const socket = new FakeSocket(auth);
  server.sockets.push(socket);
  return socket;
}
