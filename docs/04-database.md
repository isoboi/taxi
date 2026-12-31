# База данных

PostgreSQL + Prisma. Здесь схема, статусы и защита от двойного занятия места. Числа правил лежат в [02-business-rules.md](02-business-rules.md).

## 1. Версии

- Используем **Prisma 7.10.1** (`prisma`, `@prisma/client`, `@prisma/adapter-pg`, все три одной версии).
- **Не ставить `prisma@latest`.** Сейчас это Prisma 8, для неё нет `@prisma/client` в стабильной версии, и устроена она иначе. Переход на 8 это отдельная задача после пилота.
- В Prisma 7 адрес базы задаётся в `prisma.config.ts`, а не в `schema.prisma`. Клиент создаётся через адаптер `PrismaPg`.

## 2. Соглашения

- Деньги: целые числа в **дирамах**. 150 сомони = `15000`. Поля с деньгами называются `price`, `amount`, `surcharge`.
- Комиссия: сотые доли процента. 8% = `800`.
- Время: `timestamptz`, в базе UTC. Показываем и считаем день по `Asia/Dushanbe` (UTC+5, без летнего времени).
- День поездки: `serviceDate`, это дата по Душанбе.
- Таджикский язык в коде `tg` (код ISO), на экране «Тоҷ».
- Номера мест: `1` спереди, `2` сзади слева, `3` в центре, `4` сзади справа. Рядом считаются 2 и 3, 3 и 4.
- Ничего не удаляем физически, кроме личных данных при удалении аккаунта, а также старых `OtpCode` и `IdempotencyKey` (`cleanup_after_days`) и `TripLocation`, `ShareLink` (`track_keep_days`). Отмена это статус.
- Удалённый аккаунт (`REG-5`): `User`, `Driver` и `Vehicle` остаются ради прошлых поездок. Имя `—`, телефон пустой, вместо номера машины `—` и часть `id`. Что именно стираем: `modules/users/accounts.service.ts`. Новое поле с личными данными добавляй и туда.

## 3. Схема Prisma

Файл `apps/api/prisma/schema.prisma`:

```prisma
generator client {
  provider = "prisma-client"
  output   = "../src/generated/prisma"
}

datasource db {
  provider = "postgresql"
}

enum Language {
  ru
  tg
}

enum StaffRole {
  dispatcher
  moderator
  admin
}

enum VerificationStatus {
  draft
  pending
  approved
  needs_photo
  rejected
}

enum DocumentType {
  passport
  driver_license
  taxi_license
  vehicle_docs
  selfie
  vehicle_photo
}

enum SeatWish {
  front
  back
  any
  whole_car
}

enum FrontFallback {
  back
  wait_front
}

enum TimeShift {
  exact
  min30
  min60
  any
}

enum TripStatus {
  gathering
  full
  assigned
  confirmed
  boarding
  in_progress
  completed
  cancelled
}

enum RequestStatus {
  searching
  grouped
  driver_found
  confirmed
  onboard
  completed
  cancelled_by_passenger
  cancelled_by_service
  no_show
}

enum SeatStatus {
  free
  held
  taken
  own
}

enum PaymentMethod {
  cash
  qr
}

enum QuestionType {
  ride_confirm
  time_offer
  surcharge
  wait_longer
  in_car
  no_driver_choice
  short_trip
}

enum QuestionStatus {
  open
  answered
  expired
  closed
}

enum CancelReason {
  vehicle_problem
  illness
  plans_changed
  no_answer
  not_arrived
  other
}

enum CommissionScope {
  general
  route
  new_drivers
  driver
}

enum LedgerType {
  topup
  commission
  correction
}

enum NotificationChannel {
  push
  sms
  telegram
}

enum NotificationStatus {
  pending
  sent
  delivered
  failed
  /// Уже не нужно: выезд прошёл, поездка изменилась
  skipped
}

enum CaseStatus {
  open
  in_work
  resolved
}

model User {
  id               String    @id @default(uuid(7)) @db.Uuid
  phone            String?   @unique
  name             String
  language         Language  @default(ru)
  passengerRating  Decimal?  @db.Decimal(3, 2)
  passengerReviews Int       @default(0)
  createdAt        DateTime  @default(now()) @db.Timestamptz(3)
  deletedAt        DateTime? @db.Timestamptz(3)

  driver         Driver?
  sessions       Session[]
  devices        Device[]
  requests       Request[]
  heldSeats      TripSeat[]     @relation("HeldBy")
  questions      Question[]
  noShows        NoShow[]
  notifications  Notification[]
  reviewsWritten Review[]       @relation("Author")
  reviewsGot     Review[]       @relation("Target")
  complaints     Complaint[]
  sosEvents      SosEvent[]
}

model OtpCode {
  id        String              @id @default(uuid(7)) @db.Uuid
  phone     String
  codeHash  String
  channel   NotificationChannel
  attempts  Int                 @default(0)
  expiresAt DateTime            @db.Timestamptz(3)
  usedAt    DateTime?           @db.Timestamptz(3)
  createdAt DateTime            @default(now()) @db.Timestamptz(3)

  @@index([phone, createdAt])
}

model Session {
  id          String    @id @default(uuid(7)) @db.Uuid
  userId      String    @db.Uuid
  app         String
  refreshHash String    @unique
  /// Прежний refresh ещё недолго принимаем: ответ с новым мог потеряться
  prevRefreshHash String?
  rotatedAt   DateTime? @db.Timestamptz(3)
  expiresAt   DateTime  @db.Timestamptz(3)
  revokedAt   DateTime? @db.Timestamptz(3)
  user        User      @relation(fields: [userId], references: [id])
  device          Device?

  @@index([userId])
}

model Device {
  id          String   @id @default(uuid(7)) @db.Uuid
  userId      String   @db.Uuid
  app         String
  platform    String
  pushToken   String   @unique
  pushEnabled Boolean  @default(true)
  /// Вышел из аккаунта или вход закрыт: push больше не шлём
  sessionId   String   @unique @db.Uuid
  updatedAt   DateTime @updatedAt @db.Timestamptz(3)
  user        User     @relation(fields: [userId], references: [id])
  session     Session  @relation(fields: [sessionId], references: [id])

  @@index([userId, app])
}

model Staff {
  id           String    @id @default(uuid(7)) @db.Uuid
  login        String    @unique
  name         String
  passwordHash String
  /// Зашифрован. До totpConfirmedAt код ещё не подключён
  totpSecret   String?
  role         StaffRole
  isActive     Boolean   @default(true)
  createdAt    DateTime  @default(now()) @db.Timestamptz(3)

  /// Пароль выдал другой человек: до смены закрыто всё остальное
  mustChangePassword Boolean   @default(true)
  totpConfirmedAt    DateTime? @db.Timestamptz(3)
  /// Последний принятый код: второй раз он не подойдёт
  totpLastStep       Int?
  failedAttempts     Int       @default(0)
  lockedUntil        DateTime? @db.Timestamptz(3)

  heldSeats TripSeat[]     @relation("HeldByStaff")
  sessions  StaffSession[]
  attention AttentionOwner[]
}

model StaffSession {
  id         String    @id @default(uuid(7)) @db.Uuid
  staffId    String    @db.Uuid
  tokenHash  String    @unique
  /// Пусто: пароль верный, код из приложения ещё не ввели
  verifiedAt DateTime? @db.Timestamptz(3)
  expiresAt  DateTime  @db.Timestamptz(3)
  revokedAt  DateTime? @db.Timestamptz(3)
  createdAt  DateTime  @default(now()) @db.Timestamptz(3)
  staff      Staff     @relation(fields: [staffId], references: [id])

  @@index([staffId])
}

model Driver {
  id               String               @id @default(uuid(7)) @db.Uuid
  userId           String               @unique @db.Uuid
  status           VerificationStatus   @default(draft)
  statusReason     String?
  approvedAt       DateTime?            @db.Timestamptz(3)
  rating           Decimal?             @db.Decimal(3, 2)
  reviews          Int                  @default(0)
  tripsDone        Int                  @default(0)
  cancelsCountFrom DateTime?            @db.Timestamptz(3)
  qrFileKey        String?
  user             User                 @relation(fields: [userId], references: [id])
  documents        DriverDocument[]
  vehicles         Vehicle[]
  trips            Trip[]
  cancellations    DriverCancellation[]
  blocks           DriverBlock[]
  ledger           LedgerEntry[]
  commissionRules  CommissionRule[]
  mutedRoutes      DriverRouteMute[]
}

/// DRV-18: маршруты, о группах которых водитель просил не писать. Строки нет: пишем
model DriverRouteMute {
  driverId String @db.Uuid
  routeId  String @db.Uuid
  driver   Driver @relation(fields: [driverId], references: [id], onDelete: Cascade)
  route    Route  @relation(fields: [routeId], references: [id], onDelete: Cascade)

  @@id([driverId, routeId])
}

model DriverDocument {
  id         String             @id @default(uuid(7)) @db.Uuid
  driverId   String             @db.Uuid
  /// DOC-4: только у документов на машину и её фото. Пусто, пока машину не указали
  vehicleId  String?            @db.Uuid
  type       DocumentType
  fileKey    String
  number     String?
  expiresAt  DateTime?          @db.Date
  status     VerificationStatus @default(pending)
  reason     String?
  reviewedBy String?            @db.Uuid
  reviewedAt DateTime?          @db.Timestamptz(3)
  createdAt  DateTime           @default(now()) @db.Timestamptz(3)
  driver     Driver             @relation(fields: [driverId], references: [id])
  vehicle    Vehicle?           @relation(fields: [vehicleId], references: [id])

  @@index([driverId, type, createdAt])
  @@index([expiresAt])
}

model Vehicle {
  id        String           @id @default(uuid(7)) @db.Uuid
  driverId  String           @db.Uuid
  plate     String           @unique
  model     String
  color     String
  isActive  Boolean          @default(true)
  driver    Driver           @relation(fields: [driverId], references: [id])
  trips     Trip[]
  documents DriverDocument[]

  @@index([driverId])
}

model City {
  id         String         @id @default(uuid(7)) @db.Uuid
  nameRu     String
  nameTg     String
  isActive   Boolean        @default(true)
  places     MeetingPlace[]
  routesFrom Route[]        @relation("FromCity")
  routesTo   Route[]        @relation("ToCity")
}

model MeetingPlace {
  id              String    @id @default(uuid(7)) @db.Uuid
  cityId          String    @db.Uuid
  nameRu          String
  nameTg          String
  lat             Float
  lng             Float
  arriveBeforeMin Int       @default(10)
  activeFrom      DateTime  @default(now()) @db.Timestamptz(3)
  activeTo        DateTime? @db.Timestamptz(3)
  city            City      @relation(fields: [cityId], references: [id])
  tripsFrom       Trip[]    @relation("FromPlace")
  tripsTo         Trip[]    @relation("ToPlace")

  @@index([cityId, activeTo])
}

model Route {
  id              String           @id @default(uuid(7)) @db.Uuid
  fromCityId      String           @db.Uuid
  toCityId        String           @db.Uuid
  priceBack       Int
  priceFront      Int
  surcharge       Int
  distanceKm      Int
  durationMin     Int
  polyline        String?
  isActive        Boolean          @default(true)
  fromCity        City             @relation("FromCity", fields: [fromCityId], references: [id])
  toCity          City             @relation("ToCity", fields: [toCityId], references: [id])
  trips           Trip[]
  requests        Request[]
  commissionRules CommissionRule[]
  mutedBy         DriverRouteMute[]

  @@unique([fromCityId, toCityId])
}

model Trip {
  id                String     @id @default(uuid(7)) @db.Uuid
  routeId           String     @db.Uuid
  serviceDate       DateTime   @db.Date
  status            TripStatus @default(gathering)
  windowStart       DateTime   @db.Timestamptz(3)
  windowEnd         DateTime   @db.Timestamptz(3)
  departsAt         DateTime?  @db.Timestamptz(3)
  isUrgent          Boolean    @default(false)
  isDriverCar       Boolean    @default(false)
  driverId          String?    @db.Uuid
  vehicleId         String?    @db.Uuid
  assignedAt        DateTime?  @db.Timestamptz(3)
  driverConfirmedAt DateTime?  @db.Timestamptz(3)
  commissionRate    Int?
  surcharge         Int        @default(0)
  alertedFor        DateTime?  // о каком выезде без водителя уже написали
  fromPlaceId       String     @db.Uuid
  toPlaceId         String     @db.Uuid
  waybillNumber     String?
  startedAt         DateTime?  @db.Timestamptz(3)
  completedAt       DateTime?  @db.Timestamptz(3)
  version           Int        @default(0)
  createdAt         DateTime   @default(now()) @db.Timestamptz(3)
  updatedAt         DateTime   @updatedAt @db.Timestamptz(3)

  route               Route                @relation(fields: [routeId], references: [id])
  driver              Driver?              @relation(fields: [driverId], references: [id])
  vehicle             Vehicle?             @relation(fields: [vehicleId], references: [id])
  fromPlace           MeetingPlace         @relation("FromPlace", fields: [fromPlaceId], references: [id])
  toPlace             MeetingPlace         @relation("ToPlace", fields: [toPlaceId], references: [id])
  seats               TripSeat[]
  requests            Request[]
  questions           Question[]
  events              TripEvent[]
  driverCancellations DriverCancellation[]
  noShows             NoShow[]
  locations           TripLocation[]
  shareLinks          ShareLink[]
  reviews             Review[]
  complaints          Complaint[]
  sosEvents           SosEvent[]
  ledger              LedgerEntry[]
  offerSkips          OfferSkip[]

  @@index([routeId, serviceDate, status])
  @@index([driverId, departsAt])
  @@index([status, departsAt])
}

model TripSeat {
  id            String         @id @default(uuid(7)) @db.Uuid
  tripId        String         @db.Uuid
  seatNo        Int
  status        SeatStatus     @default(free)
  price         Int
  requestId     String?        @db.Uuid
  isLocked      Boolean        @default(false)
  heldById      String?        @db.Uuid
  heldByStaffId String?        @db.Uuid
  holdExpiresAt DateTime?      @db.Timestamptz(3)
  boardedAt     DateTime?      @db.Timestamptz(3)
  paidBy        PaymentMethod?
  trip          Trip           @relation(fields: [tripId], references: [id])
  request       Request?       @relation(fields: [requestId], references: [id])
  heldBy        User?          @relation("HeldBy", fields: [heldById], references: [id])
  heldByStaff   Staff?         @relation("HeldByStaff", fields: [heldByStaffId], references: [id])

  @@unique([tripId, seatNo])
  @@index([requestId])
  @@index([status, holdExpiresAt])
}

model Request {
  id               String        @id @default(uuid(7)) @db.Uuid
  userId           String?       @db.Uuid
  createdByStaffId String?       @db.Uuid
  routeId          String        @db.Uuid
  serviceDate      DateTime      @db.Date
  wantedAt         DateTime      @db.Timestamptz(3)
  shift            TimeShift
  windowStart      DateTime      @db.Timestamptz(3)
  windowEnd        DateTime      @db.Timestamptz(3)
  seatsCount       Int
  seatWish         SeatWish
  frontFallback    FrontFallback @default(back)
  priceBack        Int
  priceFront       Int
  agreedSurcharge  Int?          // согласен ехать втроём с такой доплатой за место
  isUrgent         Boolean       @default(false)
  riderName        String
  riderPhone       String
  isForOther       Boolean       @default(false)
  status           RequestStatus @default(searching)
  tripId           String?       @db.Uuid
  joinedAt         DateTime?     @db.Timestamptz(3)
  confirmedAt      DateTime?     @db.Timestamptz(3)
  cancelledAt      DateTime?     @db.Timestamptz(3)
  createdAt        DateTime      @default(now()) @db.Timestamptz(3)

  user      User?      @relation(fields: [userId], references: [id])
  route     Route      @relation(fields: [routeId], references: [id])
  trip      Trip?      @relation(fields: [tripId], references: [id])
  seats     TripSeat[]
  questions Question[]
  noShows   NoShow[]
  skips     OfferSkip[]

  @@index([routeId, serviceDate, status])
  @@index([userId, status])
  @@index([tripId])
}

model Question {
  id                String         @id @default(uuid(7)) @db.Uuid
  type              QuestionType
  tripId            String?        @db.Uuid
  requestId         String?        @db.Uuid
  userId            String?        @db.Uuid
  status            QuestionStatus @default(open)
  payload           Json           @default("{}")
  answer            String?
  askedAt           DateTime       @default(now()) @db.Timestamptz(3)
  remindedAt        DateTime?      @db.Timestamptz(3)
  smsAt             DateTime?      @db.Timestamptz(3)
  expiresAt         DateTime       @db.Timestamptz(3)
  answeredAt        DateTime?      @db.Timestamptz(3)
  answeredByStaffId String?        @db.Uuid
  trip              Trip?          @relation(fields: [tripId], references: [id])
  request           Request?       @relation(fields: [requestId], references: [id])
  user              User?          @relation(fields: [userId], references: [id])

  @@index([status, expiresAt])
  @@index([tripId, type])
}

/// Кого водитель пропустил в «Нашли ещё»: в эту машину больше не предлагаем
model OfferSkip {
  tripId    String   @db.Uuid
  requestId String   @db.Uuid
  createdAt DateTime @default(now()) @db.Timestamptz(3)
  trip      Trip     @relation(fields: [tripId], references: [id])
  request   Request  @relation(fields: [requestId], references: [id])

  @@id([tripId, requestId])
  @@index([requestId])
}

model TripEvent {
  id        String   @id @default(uuid(7)) @db.Uuid
  tripId    String   @db.Uuid
  type      String
  actor     String
  data      Json     @default("{}")
  createdAt DateTime @default(now()) @db.Timestamptz(3)
  trip      Trip     @relation(fields: [tripId], references: [id])

  @@index([tripId, createdAt])
}

model DriverCancellation {
  id        String       @id @default(uuid(7)) @db.Uuid
  driverId  String       @db.Uuid
  tripId    String       @db.Uuid
  reason    CancelReason
  comment   String?
  isCounted Boolean      @default(true)
  createdAt DateTime     @default(now()) @db.Timestamptz(3)
  driver    Driver       @relation(fields: [driverId], references: [id])
  trip      Trip         @relation(fields: [tripId], references: [id])

  @@index([driverId, createdAt])
}

model DriverBlock {
  id         String    @id @default(uuid(7)) @db.Uuid
  driverId   String    @db.Uuid
  reason     String
  startsAt   DateTime  @default(now()) @db.Timestamptz(3)
  endsAt     DateTime  @db.Timestamptz(3)
  liftedAt   DateTime? @db.Timestamptz(3)
  liftedById String?   @db.Uuid
  liftReason String?
  driver     Driver    @relation(fields: [driverId], references: [id])

  @@index([driverId, endsAt])
}

model NoShow {
  id           String    @id @default(uuid(7)) @db.Uuid
  /// Пусто, если заявку по звонку создал диспетчер (CANC-15)
  userId       String?   @db.Uuid
  requestId    String    @db.Uuid
  tripId       String    @db.Uuid
  isLateCancel Boolean   @default(false)
  removedAt    DateTime? @db.Timestamptz(3)
  removeReason String?
  createdAt    DateTime  @default(now()) @db.Timestamptz(3)
  user         User?     @relation(fields: [userId], references: [id])
  request      Request   @relation(fields: [requestId], references: [id])
  trip         Trip      @relation(fields: [tripId], references: [id])

  @@index([userId, createdAt])
}

model CommissionRule {
  id            String          @id @default(uuid(7)) @db.Uuid
  scope         CommissionScope
  routeId       String?         @db.Uuid
  driverId      String?         @db.Uuid
  rate          Int
  newDriverDays Int?
  startsAt      DateTime        @db.Timestamptz(3)
  endsAt        DateTime?       @db.Timestamptz(3)
  createdById   String          @db.Uuid
  createdAt     DateTime        @default(now()) @db.Timestamptz(3)
  route         Route?          @relation(fields: [routeId], references: [id])
  driver        Driver?         @relation(fields: [driverId], references: [id])

  @@index([scope, startsAt])
}

model LedgerEntry {
  id             String     @id @default(uuid(7)) @db.Uuid
  driverId       String     @db.Uuid
  tripId         String?    @db.Uuid
  type           LedgerType
  amount         Int
  comment        String?
  createdById    String?    @db.Uuid
  idempotencyKey String     @unique
  createdAt      DateTime   @default(now()) @db.Timestamptz(3)
  driver         Driver     @relation(fields: [driverId], references: [id])
  trip           Trip?      @relation(fields: [tripId], references: [id])

  @@index([driverId, createdAt])
}

model TripLocation {
  id         BigInt   @id @default(autoincrement())
  tripId     String   @db.Uuid
  lat        Float
  lng        Float
  recordedAt DateTime @db.Timestamptz(3)
  trip       Trip     @relation(fields: [tripId], references: [id])

  @@unique([tripId, recordedAt])
}

model ShareLink {
  token     String   @id
  tripId    String   @db.Uuid
  createdAt DateTime @default(now()) @db.Timestamptz(3)
  trip      Trip     @relation(fields: [tripId], references: [id])

  @@index([tripId])
}

model Review {
  id        String   @id @default(uuid(7)) @db.Uuid
  tripId    String   @db.Uuid
  authorId  String   @db.Uuid
  targetId  String   @db.Uuid
  stars     Int
  tags      String[]
  comment   String?
  createdAt DateTime @default(now()) @db.Timestamptz(3)
  trip      Trip     @relation(fields: [tripId], references: [id])
  author    User     @relation("Author", fields: [authorId], references: [id])
  target    User     @relation("Target", fields: [targetId], references: [id])

  @@unique([tripId, authorId, targetId])
}

model Complaint {
  id         String     @id @default(uuid(7)) @db.Uuid
  tripId     String     @db.Uuid
  authorId   String     @db.Uuid
  text       String
  status     CaseStatus @default(open)
  assigneeId String?    @db.Uuid
  resolution String?
  createdAt  DateTime   @default(now()) @db.Timestamptz(3)
  trip       Trip       @relation(fields: [tripId], references: [id])
  author     User       @relation(fields: [authorId], references: [id])

  @@index([status, createdAt])
}

/// Кто взял случай из «Требует внимания» (ATT-2). Сам случай каждый раз находим по поездкам
model AttentionOwner {
  type    String
  /// Номер вопроса или поездки
  caseId  String   @db.Uuid
  staffId String   @db.Uuid
  takenAt DateTime @default(now()) @db.Timestamptz(3)
  staff   Staff    @relation(fields: [staffId], references: [id])

  @@id([type, caseId])
}

model SosEvent {
  id         String     @id @default(uuid(7)) @db.Uuid
  tripId     String?    @db.Uuid
  userId     String     @db.Uuid
  lat        Float?
  lng        Float?
  status     CaseStatus @default(open)
  assigneeId String?    @db.Uuid
  resolution String?
  createdAt  DateTime   @default(now()) @db.Timestamptz(3)
  trip       Trip?      @relation(fields: [tripId], references: [id])
  user       User       @relation(fields: [userId], references: [id])

  @@index([status, createdAt])
}

model Notification {
  id        String              @id @default(uuid(7)) @db.Uuid
  userId    String?             @db.Uuid
  phone     String?
  type      String
  channel   NotificationChannel
  language  Language            @default(ru)
  params    Json                @default("{}")
  status    NotificationStatus  @default(pending)
  dedupeKey String              @unique
  attempts  Int                 @default(0)
  error     String?
  /// Когда отправить, повторить или спросить квитанцию
  nextAttemptAt DateTime @default(now()) @db.Timestamptz(3)
  /// Номера push у Expo, пока ждём квитанцию
  tickets   Json?
  createdAt DateTime            @default(now()) @db.Timestamptz(3)
  sentAt    DateTime?           @db.Timestamptz(3)
  user      User?               @relation(fields: [userId], references: [id])

  @@index([status, nextAttemptAt])
  @@index([createdAt])
  @@index([userId, createdAt])
}

model IdempotencyKey {
  key         String   @id
  actorId     String   @db.Uuid
  requestHash String
  statusCode  Int
  response    Json
  createdAt   DateTime @default(now()) @db.Timestamptz(3)
}

model Setting {
  key         String   @id
  value       Json
  updatedById String?  @db.Uuid
  updatedAt   DateTime @updatedAt @db.Timestamptz(3)
}

model AuditLog {
  id        BigInt   @id @default(autoincrement())
  staffId   String   @db.Uuid
  action    String
  entity    String
  entityId  String
  before    Json?
  after     Json?
  reason    String?
  createdAt DateTime @default(now()) @db.Timestamptz(3)

  @@index([entity, entityId])
  @@index([staffId, createdAt])
}
```

`apps/api/prisma.config.ts`:

```ts
import { defineConfig } from 'prisma/config';
import './src/load-env.js';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations', seed: 'tsx prisma/seed.ts' },
  // не env(): он требует адрес даже для generate и validate, а базы при сборке нет
  datasource: { url: process.env.DATABASE_URL ?? '' },
});
```

## 4. Ограничения, которых нет в Prisma

Добавить руками в первую миграцию (`prisma migrate dev --create-only`, потом дописать SQL). Это последняя защита, если в коде будет ошибка.

```sql
ALTER TABLE "TripSeat"
  ADD CONSTRAINT seat_no_range CHECK ("seatNo" BETWEEN 1 AND 4),
  ADD CONSTRAINT seat_state CHECK (
    (status = 'free'  AND "requestId" IS NULL AND num_nonnulls("heldById", "heldByStaffId") = 0 AND "holdExpiresAt" IS NULL) OR
    (status = 'held'  AND "requestId" IS NULL AND num_nonnulls("heldById", "heldByStaffId") = 1 AND "holdExpiresAt" IS NOT NULL) OR
    (status = 'taken' AND "requestId" IS NOT NULL AND num_nonnulls("heldById", "heldByStaffId") = 0 AND "holdExpiresAt" IS NULL) OR
    (status = 'own'   AND "requestId" IS NULL AND num_nonnulls("heldById", "heldByStaffId") = 0 AND "holdExpiresAt" IS NULL)
  );

ALTER TABLE "Trip"
  ADD CONSTRAINT trip_window CHECK ("windowStart" <= "windowEnd"),
  ADD CONSTRAINT trip_driver CHECK (
    status IN ('gathering', 'full', 'cancelled') OR
    ("driverId" IS NOT NULL AND "vehicleId" IS NOT NULL AND "departsAt" IS NOT NULL AND "commissionRate" IS NOT NULL)
  );

ALTER TABLE "Request"
  ADD CONSTRAINT request_window CHECK ("windowStart" <= "windowEnd"),
  ADD CONSTRAINT request_seats CHECK ("seatsCount" BETWEEN 1 AND 4),
  ADD CONSTRAINT request_author CHECK ("userId" IS NOT NULL OR "createdByStaffId" IS NOT NULL);

ALTER TABLE "Review" ADD CONSTRAINT review_stars CHECK (stars BETWEEN 1 AND 5);
ALTER TABLE "CommissionRule" ADD CONSTRAINT commission_rate CHECK (rate BETWEEN 0 AND 10000);

-- не больше одного открытого вопроса одного вида на заявку (или на водителя) в поездке
CREATE UNIQUE INDEX question_one_open
  ON "Question" ("tripId", type, COALESCE("requestId", "userId"))
  WHERE status = 'open' AND "tripId" IS NOT NULL;

-- журнал денег только дополняется
CREATE FUNCTION ledger_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'LedgerEntry is append-only'; END $$;
CREATE TRIGGER ledger_no_change BEFORE UPDATE OR DELETE ON "LedgerEntry"
  FOR EACH ROW EXECUTE FUNCTION ledger_immutable();
```

## 5. Статусы

### Поездка

| Из | В | Что произошло |
|---|---|---|
| нет | `gathering` | Первая заявка или водитель выложил свою машину (тогда сразу `assigned`) |
| `gathering` | `full` | Заняты все 4 места и назначено точное время, водителя нет |
| `full` | `gathering` | Пассажир ушёл, `departsAt` остаётся (`TIME-11`) |
| `gathering`, `full` | `assigned` | Водитель взял |
| `assigned` | `confirmed` | Водитель ответил «Да», взял срочную поездку или выбрал «Еду с тремя» |
| `assigned`, `confirmed` | `gathering` или `full` | Водитель отменил или промолчал, группа осталась |
| `confirmed` | `boarding` | Водитель открыл посадку |
| `boarding` | `in_progress` | «Все в машине, едем» |
| `in_progress` | `completed` | «Завершить поездку» или автозавершение |
| `assigned`, `confirmed`, `boarding` | `completed` | Автозавершение: водитель не отметил посадку или выезд (`BOARD-11`) |
| любой до `in_progress` | `cancelled` | В поездке не осталось заявок (кроме машины водителя, `DRV-13`) или её отменил диспетчер |

После отмены водителем `departsAt` сохраняется: место, время и цена у пассажиров не меняются. `driverId`, `vehicleId`, `commissionRate`, `assignedAt` и `driverConfirmedAt` очищаются.

### Заявка

| Статус | Когда |
|---|---|
| `searching` | В поездке пока один этот пассажир, водителя нет |
| `grouped` | Есть попутчики, водителя нет |
| `driver_found` | Водитель взял поездку |
| `confirmed` | Пассажир подтвердил выезд |
| `onboard` | Водитель отметил «Сел в машину» |
| `completed` | Поездка завершена |
| `cancelled_by_passenger`, `cancelled_by_service` | Конечные |
| `no_show` | Не пришёл. Ответил «Да, я в машине»: снова `onboard`, а если поездка уже завершена, `completed` (`BOARD-4`) |

У каждой активной заявки всегда есть поездка (`tripId`), даже если пассажир пока один.

Переходы меняет только модуль `trips`, через одну функцию. Прямой `update` статуса в других модулях запрещён. Каждый переход пишет строку в `TripEvent`.

Код в `apps/api/src/modules/trips`:

- `statuses.ts`: разрешённые переходы. Другой переход: `TRIP_CHANGED`.
- `TripsService.change`: единственная функция, которая меняет статусы. Один вызов: `version` + 1 и одна строка `TripEvent`.
- `TripsService.settle`: после изменения людей или мест считает общее время, точное время и статусы. Вызывать в той же транзакции, после `lock`.

## 6. Место нельзя занять дважды

### Порядок блокировок

Всегда один и тот же, иначе база поймает взаимную блокировку:

Самой первой, до этого списка, идёт строка `IdempotencyKey`: её пишет `IdempotencyService.run`, а действие выполняется внутри той же транзакции.

1. `pg_advisory_xact_lock` на маршрут и день (только когда меняется **состав** поездок);
2. строка `User` (`FOR NO KEY UPDATE`), если человек выбирает или занимает место: его выбор (`SEAT-14`) и число заявок (`TIME-9`) считаем по очереди. У человека без аккаунта вместо строки `pg_advisory_xact_lock` на телефон (`CALL-3`);
3. строка `Staff` (`FOR NO KEY UPDATE`), если место выбирает сотрудник (`SEAT-14`);
4. строка `Driver` (`FOR UPDATE`), если участвует водитель;
5. строка `Trip` (`FOR UPDATE`);
6. строки `TripSeat` по возрастанию `seatNo` (`FOR UPDATE`);
7. строка `Question` (`FOR UPDATE`): ответ меняет поездку, а поездка закрывает вопросы.

Несколько поездок сразу: по возрастанию `id`, сначала все `Trip`, потом все `TripSeat`. Блокировки берём только функциями из `common/locks.ts`: неверный порядок они не пропускают.

### Удержание и закрепление

Код в `apps/api/src/modules/trips/seats.service.ts`. Место держит либо пользователь (`heldById`), либо диспетчер (`heldByStaffId`), но не оба. Код один: `Viewer` в `trip-view.ts` это номер человека или `{ staffId }`. Кого записывают, описывает `Booking` в `booking.ts`.

**Удержание.** Одна транзакция: блокируем строку человека, потом места всех машин, где он что-то держит, и новой. Хоть одно место занято: `SEAT_TAKEN` (все места заняты: `TRIP_FULL`), ничего не меняется, прежний выбор тоже. Иначе отпускаем прежний выбор и держим новый. В `TripSeat.price` пишем сегодняшнюю цену (`PRICE-7`). Строку `Trip` не блокируем и `version` не меняем.

**Закрепление.** `TripsService.lock` с человеком, затем проверяем, что **все** места ещё держит он. Кто-то занял: `SEAT_TAKEN`, время вышло: `HOLD_EXPIRED`. Потом заявка, места `taken` и `isLocked`, в конце `settle`.

### Водитель берёт группу

```sql
UPDATE "Trip"
   SET "driverId" = $2::uuid, "vehicleId" = $3::uuid, status = 'assigned',
       "assignedAt" = now(), "departsAt" = $4::timestamptz,
       "commissionRate" = $5, version = version + 1
 WHERE id = $1::uuid AND "driverId" IS NULL AND status IN ('gathering', 'full');
```

Это смысл, а в коде то же делают `DriverTripsService.accept` и `TripsService.change`: `MatchingService.lock` блокирует день, водителя и поездки дня, потом поездку читаем заново. У неё уже есть водитель: `GROUP_TAKEN`. Строка водителя заблокирована, поэтому две поездки сразу с двух телефонов он не возьмёт.

После взятия в той же транзакции: `settle` (заявки `driver_found`), `merge` (свободное место тем, кто ждёт) и строки уведомлений.

### Водитель берёт одного пассажира

Код в `DriverCarService.accept`, блокировки те же, что у группы, и ещё «Моя машина».

- Пассажир один в поездке: она сама становится машиной водителя (`isDriverCar`). Кто выбирает в ней место прямо сейчас, его не теряет.
- Есть попутчик: создаём новую поездку с тем же местом встречи (`MEET-2`), заявка переходит в неё через `MatchingService.move`. Попутчик остаётся в поиске.
- «Моя машина» уже есть и человек подходит: он переходит в неё, опустевшая поездка получает `cancelled`.

**Просроченное удержание считается свободным сразу**, по `Clock`. Фоновая задача только чистит строки и рассылает обновление экранов.

## 7. Деньги

- Цены маршрута копируются в `Request.priceBack` и `priceFront` при создании (`PRICE-2`). Когда человек получает место, `TripSeat.price` берётся из его заявки. У свободного места стоит текущая цена маршрута.
- Баланс = сумма `LedgerEntry.amount` водителя. Отдельного поля с балансом нет.
- Комиссия пишется отрицательной суммой, ключ `commission:{tripId}`: второй раз не спишется.
- Исправление только новой строкой `correction` с комментарием и сотрудником.

## 8. Начальные данные (`prisma/seed.ts`)

- Города: Худжанд, Душанбе.
- Маршруты: туда и обратно. Цены, доплата, расстояние и длительность из раздела 5 правил.
- Места встречи: «Рынок Панчшанбе, стоянка такси» и «Автовокзал», координаты центра города. Это **примеры**, настоящие точки вносятся в админке до запуска.
- Настройки: все ключи из таблицы в [02-business-rules.md](02-business-rules.md).
- Комиссия: одно правило `general`, ставка `0`.
- Сотрудник `admin` с паролем из `ADMIN_INITIAL_PASSWORD`. При первом входе пароль нужно сменить.
- Только для разработки: 10 водителей (8 одобрены, 1 на проверке, 1 заблокирован) и 20 пассажиров с вымышленными именами. При `NODE_ENV=production` их нет. Номера начинаются с `+992 00`: такого кода у операторов нет, SMS не уйдёт чужому человеку.

Повторный запуск добавляет только недостающее. Цены, настройки и пароль, изменённые в админке, не перезаписываются.
