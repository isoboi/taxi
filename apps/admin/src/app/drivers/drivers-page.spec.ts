import { decisionReasons, adminTexts } from '@taxi/i18n/admin';
import { type AdminDriver, DOCUMENT_TYPES, type DocumentType } from '@taxi/shared';
import { fakeServer, openAdmin, session, worker } from '../../testing/fake-server';
import { documentName } from './driver-texts';

const t = adminTexts.drivers;
const uuid = (n: number) => `00000000-0000-4000-9000-${String(n).padStart(12, '0')}`;
const DATED: DocumentType[] = ['passport', 'driver_license', 'taxi_license'];

type Document = NonNullable<AdminDriver['documents']>[number];
const documents = (status: Document['status'] = 'pending'): Document[] =>
  DOCUMENT_TYPES.map((type, i) => ({
    type,
    id: uuid(100 + i),
    status,
    number: type === 'passport' ? 'A1234567' : null,
    expiresAt: DATED.includes(type) ? '2099-05-01' : null,
    reason: null,
    hasValid: false,
    fileKey: `${uuid(200 + i)}`,
    sentAt: '2030-01-10T07:00:00.000Z',
  }));
const driver = (extra: Partial<AdminDriver> = {}): AdminDriver => ({
  id: uuid(1),
  name: 'Рустам',
  phone: '+992900000001',
  language: 'tg',
  status: 'pending',
  reason: null,
  vehicle: { plate: '1234AB02', model: 'Toyota Camry', color: 'белый' },
  rating: null,
  reviews: 0,
  tripsDone: 0,
  blockedUntil: null,
  closedBy: 'DRIVER_NOT_APPROVED',
  isWaiting: true,
  documents: documents(),
  ...extra,
});

beforeEach(() => {
  // в jsdom этого нет
  URL.createObjectURL = vi.fn(() => 'blob:photo');
  URL.revokeObjectURL = vi.fn();
});

async function open(one = driver(), role: 'moderator' | 'dispatcher' | 'admin' = 'moderator') {
  const { documents: files, ...card } = one;
  const server = fakeServer({
    'GET /auth/me': session(worker(role)),
    'GET /drivers': { items: [card], nextCursor: null },
    [`GET /drivers/${one.id}`]: one,
    ...Object.fromEntries((files ?? []).map((f) => [`GET /files/${f.fileKey}`, new Blob(['x'])])),
  });
  const page = await openAdmin(server, `/drivers/review?driver=${one.id}`);
  const openAll = async () => {
    for (const button of document.querySelectorAll<HTMLButtonElement>('.photo button[matButton]'))
      button.click();
    await page.settle();
  };
  const checkAll = async () => {
    for (const box of document.querySelectorAll<HTMLInputElement>('.decision input[type=checkbox]'))
      if (!box.checked) box.click();
    await page.settle();
  };
  const views = () => server.sent.filter(({ path }) => path.startsWith('/files/'));
  return { server, page, openAll, checkAll, views, decision: `POST /drivers/${one.id}/decision` };
}
const dialog = () => document.querySelector('mat-dialog-container') ?? document.body;

it('DOC-6: одобрить можно, только когда открыты все новые снимки и стоят галочки', async () => {
  const { server, page, openAll, checkAll, views, decision } = await open();
  expect(views()).toHaveLength(0);
  expect(page.text()).toContain(documentName('selfie'));
  await checkAll();
  expect(page.button(t.approve).disabled).toBe(true);
  await openAll();
  expect(views()).toHaveLength(6);
  expect(page.button(t.approve).disabled).toBe(false);

  server.answers[decision] = driver({ status: 'approved', isWaiting: false, closedBy: null });
  await page.click(t.approve);
  expect(server.sent.find(({ path }) => path.endsWith('/decision'))?.body).toEqual({
    decision: 'approve',
    documents: documents().map(({ id }) => id),
    plate: '1234AB02',
  });
  expect(page.text()).toContain(t.approved);
  expect(page.has(t.approve)).toBe(false);
});

it('DOC-2: у одобренного проверяют только новый документ', async () => {
  const files = documents('approved').map((one) =>
    one.type === 'taxi_license' ? { ...one, status: 'pending' as const, hasValid: true } : one,
  );
  const { page } = await open(driver({ status: 'approved', documents: files }));
  expect(document.querySelectorAll('.decision mat-checkbox')).toHaveLength(1);
  expect(page.text()).toContain(t.hasValid);
  await page.click(t.retake);
  expect(dialog().querySelectorAll('mat-checkbox')).toHaveLength(1);
});

it('новое фото: у каждого снимка своя причина, готовая на языке водителя', async () => {
  const { server, page, decision } = await open();
  await page.click(t.retake);
  const send = () => page.button(t.retakeSend, dialog());
  expect(send().disabled).toBe(true);
  const box = [...dialog().querySelectorAll('mat-checkbox')].find((one) =>
    one.textContent.includes(documentName('selfie')),
  );
  box?.querySelector('input')?.click();
  await page.settle();
  expect(send().disabled).toBe(true);
  expect(dialog().textContent).toContain(adminTexts.reason.language.tg);
  await page.click(decisionReasons.ru.retake.face, dialog());

  server.answers[decision] = driver({ status: 'needs_photo', isWaiting: false });
  await page.click(t.retakeSend, dialog());
  expect(server.sent.find(({ path }) => path.endsWith('/decision'))?.body).toMatchObject({
    decision: 'needs_photo',
    retake: [{ type: 'selfie', reason: decisionReasons.tg.retake.face }],
  });
  expect(page.text()).toContain(t.retakeDone);
});

it('отказ: ответ потерялся, повтор уходит с тем же ключом', async () => {
  const { server, page, decision } = await open();
  await page.click(t.reject);
  await page.type('reason', 'Чужие документы');
  server.answers[decision] = 'DOWN';
  await page.click(t.reject, dialog());
  expect(dialog().textContent).toContain(adminTexts.noConnection);
  server.answers[decision] = driver({
    status: 'rejected',
    isWaiting: false,
    reason: 'Чужие документы',
  });
  await page.click(t.reject, dialog());
  const keys = server.sent.filter(({ path }) => path.endsWith('/decision')).map(({ key }) => key);
  expect(keys).toHaveLength(2);
  expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
  expect(keys[1]).toBe(keys[0]);
  // модератор сам разрешить повторную подачу не может
  expect(page.has(t.reopen)).toBe(false);
});

it('анкета изменилась, пока смотрели: показана новая, галочки сняты', async () => {
  const { server, page, openAll, checkAll, decision } = await open();
  await openAll();
  await checkAll();
  server.answers[decision] = 'DOCUMENTS_CHANGED';
  const files = documents().map((one) =>
    one.type === 'selfie' ? { ...one, id: uuid(900), fileKey: uuid(901) } : one,
  );
  server.answers[`GET /drivers/${uuid(1)}`] = driver({ documents: files });
  await page.click(t.approve);
  expect(page.text()).toContain(t.changed);
  expect(page.button(t.approve).disabled).toBe(true);
  expect(document.querySelectorAll('.decision input:checked')).toHaveLength(0);
  expect(document.querySelectorAll('.photo img')).toHaveLength(5);
});

it('DOC-5: диспетчер не видит документы, но может разрешить подать снова', async () => {
  const rejected = driver({ status: 'rejected', isWaiting: false, documents: null });
  const { server, page } = await open(rejected, 'dispatcher');
  expect(document.querySelectorAll('.documents li')).toHaveLength(0);
  expect(page.has(t.approve)).toBe(false);
  server.answers[`POST /drivers/${uuid(1)}/reopen`] = driver({
    status: 'draft',
    isWaiting: false,
    documents: null,
  });
  await page.click(t.reopen);
  expect(page.text()).toContain(t.reopenDone);
  expect(page.has(t.reopen)).toBe(false);
});

it('ушли с анкеты: снимки удалены из памяти', async () => {
  const { page, openAll } = await open();
  await openAll();
  await page.go('/drivers/review');
  expect(URL.revokeObjectURL).toHaveBeenCalledTimes(6);
  expect(page.text()).toContain(t.choose);
});
